#!/usr/bin/env node
// 用完整上游树收敛本地快照。
//
// 旧实现只应用 merge-base..upstream 的改动路径，导致上游早已修改、但不在本次
// 提交列表里的本地旧文件永久残留。这里以完整上游树为基准：
//   - 上游删除的非受保护路径彻底删除（包含历史临时文件）；
//   - 上游新增、依赖/构建配置与二进制文件直接采用上游；
//   - 上游改动的 JS/TS 通过三方 AST 差分保留未变化区域的中文译文；
//   - 未改动的 JS/TS 文件通过 AST 结构指纹区分「合法汉化」与「源码漂移」；
//   - 未改动的文档/文案类文件保留合法中文，其余无中文差异按旧快照漂移回退。
//
// 用法：node .github/scripts/sync-upstream-tree.mjs <上游引用>

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  getFingerprint,
  loadTypeScript,
  migrateTranslatableSource,
  parseSource,
  scriptKindFor,
} from "./lib/i18n-ast.mjs";

const PROTECTED_PREFIXES = [
  ".github/workflows/",
  ".github/scripts/",
  ".github/codex/",
  ".github/i18n-metrics/",
];

const PROTECTED_FILES = new Set([
  ".github/i18n-ledger.jsonl",
  ".github/i18n-metrics.jsonl",
  ".github/i18n-pending.txt",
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

const baseTree = readTree(baseSha);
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
const migratedWrites = [];
const localizableCandidates = [];
let keptTranslations = 0;
let migratedFiles = 0;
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

  if (upstreamChanged.has(filePath)) {
    const base = baseTree.get(filePath);
    if (isCodePath(filePath) && base && isRegularBlob(base)) {
      localizableCandidates.push({
        path: filePath,
        base,
        local,
        upstream,
        code: true,
        upstreamChanged: true,
      });
    } else {
      upstreamWrites.push({
        path: filePath,
        local,
        upstream,
        reason: "上游本轮改动",
      });
    }
    continue;
  }

  localizableCandidates.push({
    path: filePath,
    base: null,
    local,
    upstream,
    code: isCodePath(filePath),
    upstreamChanged: false,
  });
}

const blobs = readBlobs(
  localizableCandidates.flatMap(({ base, local, upstream }) => [
    base?.sha,
    local.sha,
    upstream.sha,
  ]),
);

if (localizableCandidates.length > 0) {
  let ts;
  const fingerprints = new Map();

  for (const candidate of localizableCandidates) {
    const { path: filePath, base, local, upstream, code, upstreamChanged } = candidate;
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

    ts ??= loadTypeScript(root);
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

    if (upstreamChanged) {
      const baseText = base ? blobs.get(base.sha) : undefined;
      if (baseText === undefined) {
        upstreamWrites.push({
          path: filePath,
          local,
          upstream,
          reason: "上游本轮改动且缺少祖先版本",
        });
        restoredDrift += 1;
        continue;
      }

      try {
        const migrated = migrateTranslatableSource(ts, filePath, {
          base: baseText,
          local: localText,
          upstream: upstreamText,
        });
        const migratedPrint = getFingerprint(
          fingerprints,
          ts,
          filePath,
          migrated.source,
          kind,
        );
        const parsed = parseSource(ts, filePath, migrated.source);
        if (
          migrated.migrated > 0 &&
          migratedPrint === upstreamPrint &&
          parsed.parseDiagnostics.length === 0
        ) {
          migratedWrites.push({
            path: filePath,
            text: migrated.source,
            mode: upstream.mode,
          });
          migratedFiles += 1;
          continue;
        }
      } catch {
        // 新上游版本可能包含当前 TypeScript 解析器不支持的新语法；安全回退上游。
      }

      upstreamWrites.push({
        path: filePath,
        local,
        upstream,
        reason: "上游本轮改动且没有可迁移译文",
      });
      restoredDrift += 1;
      continue;
    }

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
migratedWrites.sort((a, b) => a.path.localeCompare(b.path));
for (const entry of migratedWrites) writeMigratedEntry(entry);

const summary = [
  `完整上游树已收敛：删除 ${deletions.length}，写入上游 ${upstreamWrites.length}，三方迁移译文 ${migratedFiles}`,
  `（其中结构/内容漂移回退 ${restoredDrift}，构建配置回退 ${restoredConfig}），保留未改动译文 ${keptTranslations}`,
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

function writeMigratedEntry({ path: filePath, text, mode }) {
  const target = absolutePath(filePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  fs.chmodSync(target, mode === "100755" ? 0o755 : 0o644);
  git(["add", "--", filePath]);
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
