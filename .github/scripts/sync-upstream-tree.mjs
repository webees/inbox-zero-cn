#!/usr/bin/env node
// 用完整上游树收敛本地快照。
//
// 旧实现只应用 merge-base..upstream 的改动路径，导致上游早已修改、但不在本次
// 提交列表里的本地旧文件永久残留。这里以完整上游树为基准：
//   - 上游删除的非受保护路径彻底删除（包含历史临时文件）；
//   - 上游新增、本轮改动过、依赖/构建配置与二进制文件直接采用上游；
//   - 未改动的 JS/TS 文件通过 AST 结构指纹区分「合法汉化」与「源码漂移」；
//   - 未改动的文档/文案类文件保留合法中文，其余无中文差异按旧快照漂移回退。
//
// 用法：node .github/scripts/sync-upstream-tree.mjs <上游引用>

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const PROTECTED_PREFIXES = [
  ".github/workflows/",
  ".github/scripts/",
  ".github/codex/",
  ".github/i18n-metrics/",
];

const PROTECTED_FILES = new Set([
  ".github/i18n-ledger.jsonl",
  ".github/i18n-metrics.jsonl",
  "apps/web/scripts/migrate-localized-rule-label.ts",
]);

const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".ico",
  ".pdf",
  ".zip",
  ".gz",
  ".tgz",
  ".tar",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".wasm",
  ".mp3",
  ".mp4",
  ".mov",
  ".avi",
  ".so",
  ".dll",
  ".dylib",
  ".exe",
  ".bin",
  ".lockb",
]);

const UPSTREAM_OWNED_BASENAMES = new Set([
  ".babelrc",
  ".babelrc.json",
  ".npmrc",
  ".nvmrc",
  ".node-version",
  ".pnpmfile.cjs",
  ".prettierrc",
  ".prettierrc.json",
  ".tool-versions",
  "bun.lock",
  "bun.lockb",
  "netlify.toml",
  "package-lock.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "turbo.json",
  "turbo.jsonc",
  "vercel.json",
  "wrangler.toml",
  "yarn.lock",
]);

const UPSTREAM_OWNED_BASENAME_RE =
  /^(?:Dockerfile(?:\.[^/]+)?|docker-compose(?:\.[^/]+)?\.ya?ml|tsconfig(?:\.[^/]+)?\.json|(?:babel|electron-builder|electron\.vite|eslint|jest|next|playwright|postcss|prettier|prisma|rollup|vite|vitest|webpack)\.config\.[^/]+|\.eslintrc(?:\.[^/]+)?|\.prettierrc\.[^/]+)$/;

const UPSTREAM_OWNED_DIRECTORIES = new Set([
  "docker",
  "patches",
  "prisma",
  "scripts",
]);

const HAN_RE = /\p{Script=Han}/u;
const REGULAR_MODES = new Set(["100644", "100755"]);
const MAX_CAT_FILE_BUFFER = 512 * 1024 * 1024;

const upstreamArg = process.argv[2] ?? "FETCH_HEAD";
if (process.argv.length > 3) {
  fail("用法：node .github/scripts/sync-upstream-tree.mjs <上游引用>");
}

let root = process.cwd();
root = git(["rev-parse", "--show-toplevel"]).trim();
process.chdir(root);

const upstreamSha = git(["rev-parse", "--verify", `${upstreamArg}^{commit}`]).trim();
const headSha = git(["rev-parse", "HEAD"]).trim();
const dirty = git(["status", "--porcelain", "--untracked-files=no"]).trim();
if (dirty) {
  fail(`同步上游前工作树必须保持干净，避免把未提交改动或用户修改误覆盖。\n${dirty}`);
}

let baseSha;
try {
  baseSha = git(["merge-base", headSha, upstreamSha]).trim();
} catch (error) {
  fail(`找不到本地 HEAD 与上游 ${upstreamArg} 的共同祖先：${error.message}`);
}

const localTree = readTree(headSha);
const upstreamTree = readTree(upstreamSha);
const upstreamChanged = new Set(
  git(["diff", "--name-only", "--no-renames", "-z", baseSha, upstreamSha], {
    buffer: true,
  })
    .toString("utf8")
    .split("\0")
    .filter(Boolean),
);

const deletions = [];
const upstreamWrites = [];
const localizableCandidates = [];
let keptTranslations = 0;
let restoredDrift = 0;
let restoredConfig = 0;
const allPaths = new Set([...localTree.keys(), ...upstreamTree.keys()]);

for (const filePath of [...allPaths].sort()) {
  if (isProtectedPath(filePath)) continue;

  const local = localTree.get(filePath);
  const upstream = upstreamTree.get(filePath);

  if (!upstream) {
    if (local) deletions.push(filePath);
    continue;
  }

  if (!local) {
    upstreamWrites.push({
      path: filePath,
      local: null,
      upstream,
      reason: "上游新增",
    });
    continue;
  }

  if (
    local.mode === upstream.mode &&
    local.type === upstream.type &&
    local.sha === upstream.sha
  ) {
    continue;
  }

  if (upstreamChanged.has(filePath)) {
    upstreamWrites.push({
      path: filePath,
      local,
      upstream,
      reason: "上游本轮改动",
    });
    continue;
  }

  if (
    local.mode !== upstream.mode ||
    local.type !== upstream.type ||
    !isRegularBlob(local) ||
    !isRegularBlob(upstream)
  ) {
    upstreamWrites.push({
      path: filePath,
      local,
      upstream,
      reason: "类型或权限收敛",
    });
    continue;
  }

  if (isUpstreamOwnedPath(filePath)) {
    upstreamWrites.push({
      path: filePath,
      local,
      upstream,
      reason: "构建/依赖配置采用上游",
    });
    restoredConfig += 1;
    continue;
  }

  if (isBinaryPath(filePath)) {
    upstreamWrites.push({
      path: filePath,
      local,
      upstream,
      reason: "二进制文件采用上游",
    });
    restoredDrift += 1;
    continue;
  }

  localizableCandidates.push({
    path: filePath,
    local,
    upstream,
    code: isCodePath(filePath),
  });
}

const blobs = readBlobs(
  localizableCandidates.flatMap(({ local, upstream }) => [
    local.sha,
    upstream.sha,
  ]),
);

if (localizableCandidates.length > 0) {
  let ts;
  const fingerprints = new Map();

  for (const candidate of localizableCandidates) {
    const { path: filePath, local, upstream, code } = candidate;
    const localText = blobs.get(local.sha);
    const upstreamText = blobs.get(upstream.sha);

    if (localText === undefined || upstreamText === undefined) {
      throw new Error(`无法读取文件内容：${filePath}`);
    }

    // 没有任何中文的本地差异不是汉化，而是旧快照漂移或格式残留。
    if (!HAN_RE.test(localText)) {
      upstreamWrites.push({
        path: filePath,
        local,
        upstream,
        reason: code ? "代码结构漂移" : "非汉化内容漂移",
      });
      restoredDrift += 1;
      continue;
    }

    if (!code) {
      keptTranslations += 1;
      continue;
    }

    ts ??= loadTypeScript();
    const kind = scriptKindFor(filePath, ts);
    const localPrint = getFingerprint(
      fingerprints,
      ts,
      filePath,
      localText,
      kind,
    );
    const upstreamPrint = getFingerprint(
      fingerprints,
      ts,
      filePath,
      upstreamText,
      kind,
    );

    if (localPrint === upstreamPrint) {
      keptTranslations += 1;
    } else {
      upstreamWrites.push({
        path: filePath,
        local,
        upstream,
        reason: "代码结构漂移",
      });
      restoredDrift += 1;
    }
  }
}

// 先删除上游已不存在的路径，再写入上游版本，避免文件与目录互相冲突。
deletions.sort(comparePathDepthDesc);
for (const filePath of deletions) removeTrackedPath(filePath);

upstreamWrites.sort((a, b) => a.path.localeCompare(b.path));
for (const entry of upstreamWrites) writeUpstreamEntry(entry);

const summary = [
  `完整上游树已收敛：删除 ${deletions.length}，写入上游 ${upstreamWrites.length}`,
  `（其中结构/内容漂移回退 ${restoredDrift}，构建配置回退 ${restoredConfig}），保留本地译文 ${keptTranslations}`,
];
console.log(summary.join(""));

function fail(message) {
  console.error(`::error title=上游同步失败::${message}`);
  process.exit(1);
}

function git(args, options = {}) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: options.buffer ? undefined : "utf8",
    input: options.input,
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });

  if (result.error) throw result.error;
  if (result.status !== 0 && !options.allowFailure) {
    const stderr = Buffer.isBuffer(result.stderr)
      ? result.stderr.toString("utf8")
      : result.stderr;
    throw new Error(`git ${args.join(" ")} 失败：\n${stderr ?? ""}`);
  }

  return options.buffer ? result.stdout : (result.stdout ?? "");
}

function readTree(ref) {
  const output = git(["ls-tree", "-r", "-z", "--full-tree", ref], { buffer: true });
  const entries = new Map();

  for (const raw of output.toString("utf8").split("\0")) {
    if (!raw) continue;
    const tab = raw.indexOf("\t");
    if (tab < 0) throw new Error(`无法解析 git ls-tree 输出：${raw}`);
    const [mode, type, sha] = raw.slice(0, tab).split(" ");
    const entryPath = raw.slice(tab + 1);
    entries.set(entryPath, { mode, type, sha });
  }

  return entries;
}

function readBlobs(shas) {
  const unique = [...new Set(shas)].filter(Boolean);
  if (unique.length === 0) return new Map();

  const result = new Map();
  const batchSize = 256;

  for (let start = 0; start < unique.length; start += batchSize) {
    const batch = unique.slice(start, start + batchSize);
    const output = git(["cat-file", "--batch"], {
      buffer: true,
      input: `${batch.join("\n")}\n`,
      maxBuffer: MAX_CAT_FILE_BUFFER,
    });
    let offset = 0;

    for (const expectedSha of batch) {
      const newline = output.indexOf(0x0a, offset);
      if (newline < 0) throw new Error("git cat-file --batch 输出提前结束");
      const header = output.subarray(offset, newline).toString("utf8");
      const [sha, type, sizeText] = header.split(" ");
      if (type !== "blob") throw new Error(`对象 ${expectedSha} 不是 blob：${header}`);
      const size = Number(sizeText);
      if (!Number.isSafeInteger(size) || size < 0) {
        throw new Error(`对象 ${expectedSha} 的大小无效：${header}`);
      }
      const contentStart = newline + 1;
      const contentEnd = contentStart + size;
      if (contentEnd > output.length) {
        throw new Error(`对象 ${expectedSha} 的 cat-file 内容不完整`);
      }
      result.set(sha, output.subarray(contentStart, contentEnd).toString("utf8"));
      offset = contentEnd + 1;
    }
  }

  return result;
}

function loadTypeScript() {
  // 工作流会把预装的 TypeScript 目录通过这个变量传给同步器。
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: 仅由 .github/workflows/localize-zh.yml 传入
  const configured = process.env.I18N_TYPESCRIPT_PATH?.trim();

  if (configured) {
    try {
      const requireFromRoot = createRequire(path.join(root, "package.json"));
      return requireFromRoot(path.resolve(root, configured));
    } catch (error) {
      throw new Error(
        `无法加载 I18N_TYPESCRIPT_PATH=${configured} 指向的 TypeScript：${error.message}`,
      );
    }
  }

  const searchBases = [path.join(root, "apps/web"), root];
  for (const base of searchBases) {
    try {
      const requireFromBase = createRequire(path.join(base, "package.json"));
      return requireFromBase("typescript");
    } catch {
      // 继续查找下一个本地依赖位置。
    }
  }

  throw new Error(
    "找不到 TypeScript。请先安装依赖，或通过 I18N_TYPESCRIPT_PATH 指向 typescript 模块目录。",
  );
}

function scriptKindFor(filePath, ts) {
  switch (path.extname(filePath).toLowerCase()) {
    case ".ts":
    case ".mts":
    case ".cts":
      return ts.ScriptKind.TS;
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    default:
      return ts.ScriptKind.JS;
  }
}

function getFingerprint(cache, ts, filePath, source, kind) {
  const cacheKey = `${kind}:${source.length}:${source}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const hash = createHash("sha256");
  visitNode(sourceFile, null, sourceFile, ts, hash);
  const fingerprint = hash.digest("hex");
  cache.set(cacheKey, fingerprint);
  return fingerprint;
}

function visitNode(node, parent, sourceFile, ts, hash) {
  if (isTrivia(node.kind, ts) || node.kind === ts.SyntaxKind.EndOfFileToken) {
    return;
  }

  const isToken = node.kind >= ts.SyntaxKind.FirstToken && node.kind <= ts.SyntaxKind.LastToken;
  if (isToken) {
    updateToken(node, parent, sourceFile, ts, hash);
    return;
  }

  const open = `N${node.kind}[`;
  hash.update(open);
  for (const child of node.getChildren(sourceFile)) {
    visitNode(child, node, sourceFile, ts, hash);
  }
  hash.update("]");
}

function updateToken(node, parent, sourceFile, ts, hash) {
  const kind = node.kind;

  if (kind === ts.SyntaxKind.JsxText) {
    const text = tokenText(node, sourceFile);
    if (text.trim()) {
      hash.update("JX|");
    }
    return;
  }

  if (
    kind === ts.SyntaxKind.StringLiteral ||
    kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral
  ) {
    const text = node.text ?? tokenText(node, sourceFile);
    const behavior = stringBehavior(node, parent, ts);
    if (behavior === "preserve") {
      const token = `S${kind}:${JSON.stringify(text)}|`;
      hash.update(token);
    } else {
      hash.update(`S${kind}|`);
    }
    return;
  }

  if (
    kind === ts.SyntaxKind.TemplateHead ||
    kind === ts.SyntaxKind.TemplateMiddle ||
    kind === ts.SyntaxKind.TemplateTail
  ) {
    const text = node.text ?? tokenText(node, sourceFile);
    if (isTemplateTypePart(parent, ts)) {
      const token = `T${kind}:${JSON.stringify(text)}|`;
      hash.update(token);
    } else {
      hash.update(`T${kind}|`);
    }
    return;
  }

  if (kind === ts.SyntaxKind.RegularExpressionLiteral) {
    hash.update(`RX${JSON.stringify(tokenText(node, sourceFile))}|`);
    return;
  }

  if (
    kind === ts.SyntaxKind.NumericLiteral ||
    kind === ts.SyntaxKind.BigIntLiteral
  ) {
    const token = `L${tokenText(node, sourceFile)}|`;
    hash.update(token);
    return;
  }

  if (
    kind === ts.SyntaxKind.Identifier ||
    kind === ts.SyntaxKind.PrivateIdentifier
  ) {
    const text = tokenText(node, sourceFile);
    const token = `I${text.length}:${text}|`;
    hash.update(token);
    return;
  }

  const token = `T${kind}:${tokenText(node, sourceFile)}|`;
  hash.update(token);
}

function tokenText(node, sourceFile) {
  return sourceFile.text.slice(node.getStart(sourceFile), node.getEnd());
}

function isTrivia(kind, ts) {
  return (
    kind === ts.SyntaxKind.WhitespaceTrivia ||
    kind === ts.SyntaxKind.NewLineTrivia ||
    kind === ts.SyntaxKind.SingleLineCommentTrivia ||
    kind === ts.SyntaxKind.MultiLineCommentTrivia ||
    kind === ts.SyntaxKind.ConflictMarkerTrivia
  );
}

function stringBehavior(node, parent, ts) {
  if (!parent) return "ignore";

  if (
    (ts.isImportDeclaration(parent) && parent.moduleSpecifier === node) ||
    (ts.isExportDeclaration(parent) && parent.moduleSpecifier === node) ||
    (ts.isExternalModuleReference(parent) && parent.expression === node) ||
    (ts.isLiteralTypeNode(parent) && parent.literal === node) ||
    (ts.isExpressionStatement(parent) && parent.expression === node) ||
    (ts.isImportSpecifier(parent) &&
      (parent.propertyName === node || parent.name === node)) ||
    (ts.isExportSpecifier(parent) &&
      (parent.propertyName === node || parent.name === node)) ||
    (ts.isImportAttribute(parent) && parent.value === node) ||
    (ts.isEnumMember(parent) && parent.initializer === node) ||
    (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) ||
    (ts.isComputedPropertyName(parent) && parent.expression === node) ||
    (ts.isCaseClause(parent) && parent.expression === node) ||
    (ts.isBinaryExpression(parent) &&
      isEqualityOperator(parent.operatorToken.kind, ts) &&
      (parent.left === node || parent.right === node))
  ) {
    return "preserve";
  }

  if (
    ts.isCallExpression(parent) &&
    parent.arguments[0] === node &&
    (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(parent.expression) && parent.expression.text === "require"))
  ) {
    return "preserve";
  }

  if (isPropertyNameToken(node, parent, ts)) return "preserve";
  return "ignore";
}

function isEqualityOperator(kind, ts) {
  return (
    kind === ts.SyntaxKind.EqualsEqualsToken ||
    kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
  );
}

function isPropertyNameToken(node, parent, ts) {
  if (!parent) return false;

  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;

  if (
    parent.name === node &&
    (ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent))
  ) {
    return true;
  }

  return false;
}

function isTemplateTypePart(parent, ts) {
  if (!parent) return false;
  return (
    ts.isTemplateLiteralTypeNode?.(parent) || ts.isTemplateLiteralTypeSpan?.(parent)
  );
}

function isProtectedPath(filePath) {
  if (PROTECTED_FILES.has(filePath)) return true;
  return PROTECTED_PREFIXES.some((prefix) => filePath.startsWith(prefix));
}

function isRegularBlob(entry) {
  return entry.type === "blob" && REGULAR_MODES.has(entry.mode);
}

function isCodePath(filePath) {
  return CODE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function isBinaryPath(filePath) {
  return BINARY_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function isUpstreamOwnedPath(filePath) {
  const base = path.posix.basename(filePath);
  if (UPSTREAM_OWNED_BASENAMES.has(base) || UPSTREAM_OWNED_BASENAME_RE.test(base)) {
    return true;
  }

  const directories = filePath.split("/").slice(0, -1);
  return directories.some((segment) => UPSTREAM_OWNED_DIRECTORIES.has(segment));
}

function writeUpstreamEntry({ path: filePath, local, upstream }) {
  const target = absolutePath(filePath);
  const needsClear =
    local &&
    (local.mode !== upstream.mode ||
      local.type !== upstream.type ||
      !isRegularBlob(local) ||
      !isRegularBlob(upstream));

  if (needsClear) clearPath(filePath);

  if (upstream.mode === "160000") {
    clearPath(filePath);
    git(["update-index", "--add", "--cacheinfo", `160000,${upstream.sha},${filePath}`]);
    fs.mkdirSync(target, { recursive: true });
    return;
  }

  git([
    "--literal-pathspecs",
    "restore",
    `--source=${upstreamSha}`,
    "--staged",
    "--worktree",
    "--",
    filePath,
  ]);
}

function removeTrackedPath(filePath) {
  clearPath(filePath);
  pruneEmptyParents(filePath);
}

function clearPath(filePath) {
  git(["--literal-pathspecs", "update-index", "--force-remove", "--", filePath], {
    allowFailure: true,
  });
  fs.rmSync(absolutePath(filePath), { recursive: true, force: true });
}

function pruneEmptyParents(filePath) {
  let current = path.dirname(absolutePath(filePath));
  while (current !== root && current.startsWith(`${root}${path.sep}`)) {
    try {
      fs.rmdirSync(current);
    } catch {
      break;
    }
    current = path.dirname(current);
  }
}

function absolutePath(filePath) {
  const resolved = path.resolve(root, filePath);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`拒绝写入仓库外路径：${filePath}`);
  }
  return resolved;
}

function comparePathDepthDesc(a, b) {
  return b.split("/").length - a.split("/").length || b.localeCompare(a);
}
