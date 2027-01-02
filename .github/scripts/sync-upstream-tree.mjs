#!/usr/bin/env node
// 将仓库快照收敛到固定的上游提交。
//
// 上游拥有全部业务代码、依赖、配置和所有未定制的 GitHub Actions 工作流；
// Markdown/MDX 留给 i18n-docs.mjs 做 AST 文本块级三方迁移；
// 仅本仓库自己的自动化脚本、工作流、提示词和翻译缓存保留在快照中。
//
// 对四个基于上游修改过的工作流记录上游 blob 基线。上游一旦改动这些文件，
// 本脚本立即失败并报告需要适配的工作流，禁止继续使用过期版本发布。
//
// 用法：node .github/scripts/sync-upstream-tree.mjs <上游引用> [--fix-gitlinks]

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const WORKFLOW_UPSTREAM_BASES = new Map([
  [".github/workflows/test.yml", "a1f2b7fbe0748fbf4cdb7594d51980776d227cfb"],
  [
    ".github/workflows/build-check.yml",
    "baed13ffca45b29d681b7f86f621017ce2e484c2",
  ],
  [
    ".github/workflows/playwright.yml",
    "95fb896e4c185d49fb0f3a28aa72330169cf9453",
  ],
  [
    ".github/workflows/desktop-release.yml",
    "678acd93e59ac1d94dc9c45a4c6294296bfe322b",
  ],
]);

const CUSTOM_WORKFLOWS = new Set([
  ".github/workflows/localize-zh.yml",
  ".github/workflows/publish-ghcr.yml",
  ".github/workflows/cleanup-actions-history.yml",
  ".github/workflows/upstream-watch.yml",
  ...WORKFLOW_UPSTREAM_BASES.keys(),
]);

const PROTECTED_PREFIXES = [
  ".github/scripts/",
  ".github/codex/",
  ".github/i18n-metrics/",
];

const PROTECTED_FILES = new Set([
  ".github/i18n-doc-cache.jsonl",
  ".github/i18n-doc-pending.json",
  ".github/i18n-validation.json",
  ".github/i18n-doc-metrics.jsonl",
  ".github/i18n-metrics.jsonl",
  ...CUSTOM_WORKFLOWS,
]);

function fail(message) {
  console.error(message);
  process.exit(1);
}

function git(args, options = {}) {
  const result = spawnSync("git", args, {
    cwd: process.cwd(),
    encoding: options.encoding ?? "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !options.allowFailure) {
    const stderr = Buffer.isBuffer(result.stderr)
      ? result.stderr.toString("utf8")
      : result.stderr;
    throw new Error(`git ${args.join(" ")} 失败：${stderr ?? ""}`);
  }
  return result;
}

function treeEntries(ref) {
  const output = git(["ls-tree", "-r", "-z", ref], { encoding: "buffer" })
    .stdout.toString("utf8");
  const entries = new Map();
  for (const row of output.split("\0")) {
    if (!row) continue;
    const tab = row.indexOf("\t");
    if (tab < 0) throw new Error(`无法解析 git ls-tree 输出：${row}`);
    const [mode, type, sha] = row.slice(0, tab).split(" ");
    const filePath = row.slice(tab + 1);
    entries.set(filePath, { mode, type, sha });
  }
  return entries;
}

function readBlobs(shas) {
  const unique = [...new Set(shas.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const input = `${unique.join("\n")}\n`;
  const result = spawnSync("git", ["cat-file", "--batch"], {
    cwd: process.cwd(),
    input,
    maxBuffer: 512 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `git cat-file --batch 失败：${Buffer.from(result.stderr ?? "").toString("utf8")}`,
    );
  }
  const buffer = result.stdout;
  const blobs = new Map();
  let offset = 0;
  for (const sha of unique) {
    const newline = buffer.indexOf(10, offset);
    if (newline < 0) throw new Error(`无法读取对象头：${sha}`);
    const header = buffer.subarray(offset, newline).toString("utf8");
    const [, type, sizeText] = header.split(" ");
    if (type !== "blob") throw new Error(`对象不是 blob：${header}`);
    const size = Number(sizeText);
    const start = newline + 1;
    const end = start + size;
    blobs.set(sha, Buffer.from(buffer.subarray(start, end)));
    offset = end + 1;
  }
  return blobs;
}

function isProtectedPath(filePath) {
  if (PROTECTED_FILES.has(filePath)) return true;
  return PROTECTED_PREFIXES.some((prefix) => filePath.startsWith(prefix));
}

function isDocumentPath(filePath) {
  return /\.(?:md|mdx)$/iu.test(filePath);
}

function safePath(filePath) {
  const root = path.resolve(process.cwd());
  const resolved = path.resolve(root, filePath);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`拒绝写入仓库外路径：${filePath}`);
  }
  return { resolved, root };
}

function lstat(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

function pruneEmptyParents(resolved, root) {
  let parent = path.dirname(resolved);
  while (parent !== root && parent.startsWith(`${root}${path.sep}`)) {
    try {
      if (fs.readdirSync(parent).length > 0) break;
      fs.rmdirSync(parent);
    } catch {
      break;
    }
    parent = path.dirname(parent);
  }
}

function updateGitlinkIndex(filePath, sha) {
  const current = git(["ls-files", "--stage", "--", filePath]).stdout.toString(
    "utf8",
  );
  const match = current.trim().match(/^160000 ([0-9a-f]+) 0\t/u);
  if (match?.[1] === sha) return false;
  git(["update-index", "--add", "--cacheinfo", "160000", sha, filePath]);
  return true;
}

function removeTrackedPath(filePath, entry) {
  const { resolved, root } = safePath(filePath);
  const stat = lstat(resolved);
  if (!stat) return false;
  if (entry.mode === "160000") {
    if (stat.isDirectory()) {
      if (fs.readdirSync(resolved).length > 0) {
        throw new Error(
          `上游已删除子模块 ${filePath}，但本地目录非空；已停止以避免数据损失`,
        );
      }
      fs.rmdirSync(resolved);
      pruneEmptyParents(resolved, root);
    }
    git(["update-index", "--force-remove", "--", filePath]);
    return true;
  }
  if (stat.isDirectory()) {
    if (fs.readdirSync(resolved).length > 0) {
      throw new Error(`上游已删除 ${filePath}，但本地目录非空；已停止以避免数据损失`);
    }
    fs.rmdirSync(resolved);
  } else {
    fs.unlinkSync(resolved);
  }
  pruneEmptyParents(resolved, root);
  return true;
}

function applyEntry(filePath, entry, buffer, trackedInHead) {
  const { resolved } = safePath(filePath);
  if (entry.mode === "160000") {
    return { written: updateGitlinkIndex(filePath, entry.sha), mode: "gitlink" };
  }
  let stat = lstat(resolved);
  if (stat && !trackedInHead) {
    const isSymlink = stat.isSymbolicLink();
    const same =
      entry.mode === "120000"
        ? isSymlink && fs.readlinkSync(resolved) === buffer.toString("utf8")
        : stat.isFile() &&
          buffer.equals(fs.readFileSync(resolved)) &&
          (entry.mode === "100755") === ((stat.mode & 0o111) !== 0);
    if (!same) {
      throw new Error(`拒绝覆盖未跟踪的本地文件：${filePath}`);
    }
    return { written: false, mode: "untracked-same" };
  }

  if (entry.mode === "120000") {
    const target = buffer.toString("utf8");
    if (stat?.isSymbolicLink() && fs.readlinkSync(resolved) === target) {
      return { written: false, mode: "symlink" };
    }
    if (stat) {
      if (stat.isDirectory()) {
        if (fs.readdirSync(resolved).length > 0) {
          throw new Error(`无法用符号链接替换非空目录：${filePath}`);
        }
        fs.rmdirSync(resolved);
      } else {
        fs.unlinkSync(resolved);
      }
    }
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.symlinkSync(target, resolved);
    return { written: true, mode: "symlink" };
  }

  if (entry.mode !== "100644" && entry.mode !== "100755") {
    throw new Error(`不支持的上游文件类型：${entry.mode} ${filePath}`);
  }
  const executable = entry.mode === "100755";
  if (stat?.isDirectory()) {
    if (fs.readdirSync(resolved).length > 0) {
      throw new Error(`无法用文件替换非空目录：${filePath}`);
    }
    fs.rmdirSync(resolved);
    stat = null;
  }
  if (stat?.isSymbolicLink()) {
    fs.unlinkSync(resolved);
    stat = null;
  }
  const sameContent =
    stat?.isFile() &&
    buffer.equals(fs.readFileSync(resolved)) &&
    executable === ((stat.mode & 0o111) !== 0);
  if (sameContent) return { written: false, mode: "file" };
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, buffer);
  fs.chmodSync(resolved, executable ? 0o755 : 0o644);
  return { written: true, mode: "file" };
}

const args = process.argv.slice(2);
if (args.length < 1 || args.length > 2) {
  fail(
    "用法：node .github/scripts/sync-upstream-tree.mjs <上游引用> [--fix-gitlinks]",
  );
}

const upstreamRef = args[0];
const upstreamSha = git(["rev-parse", "--verify", `${upstreamRef}^{commit}`])
  .stdout.toString("utf8")
  .trim();
const localTree = treeEntries("HEAD");
const upstreamTree = treeEntries(upstreamSha);

if (args[1] === "--fix-gitlinks") {
  let updated = 0;
  for (const [filePath, entry] of upstreamTree) {
    if (entry.mode === "160000" && updateGitlinkIndex(filePath, entry.sha)) {
      updated += 1;
    }
  }
  console.log(JSON.stringify({ upstream: upstreamSha, gitlinksUpdated: updated }));
  process.exit(0);
}
if (args[1]) fail(`未知参数：${args[1]}`);

const drift = [];
for (const [filePath, expectedBase] of WORKFLOW_UPSTREAM_BASES) {
  const upstreamEntry = upstreamTree.get(filePath);
  const localEntry = localTree.get(filePath);
  if (!upstreamEntry && !localEntry) continue;
  if (!upstreamEntry || upstreamEntry.sha !== expectedBase) {
    drift.push({
      path: filePath,
      expectedBase,
      upstream: upstreamEntry?.sha ?? "missing",
    });
  }
}
if (drift.length > 0) {
  fail(
    [
      "上游工作流已变化，必须重新适配本地定制版本后才能同步：",
      ...drift.map(
        (item) =>
          `- ${item.path}: expected=${item.expectedBase} upstream=${item.upstream}`,
      ),
    ].join("\n"),
  );
}

const blobs = readBlobs(
  [...upstreamTree.values()]
    .filter((entry) => entry.type === "blob")
    .map((entry) => entry.sha),
);
let deleted = 0;
let written = 0;
let kept = 0;
let skippedDocs = 0;

for (const filePath of [...localTree.keys()].sort()) {
  if (upstreamTree.has(filePath) || isProtectedPath(filePath)) continue;
  if (removeTrackedPath(filePath, localTree.get(filePath))) deleted += 1;
}

for (const [filePath, entry] of [...upstreamTree.entries()].sort(
  ([left], [right]) => left.localeCompare(right),
)) {
  if (isProtectedPath(filePath)) {
    if (fs.existsSync(safePath(filePath).resolved)) kept += 1;
    continue;
  }
  if (isDocumentPath(filePath)) {
    skippedDocs += 1;
    continue;
  }
  if (entry.mode === "160000") {
    if (updateGitlinkIndex(filePath, entry.sha)) written += 1;
    else kept += 1;
    continue;
  }
  if (entry.type !== "blob") {
    throw new Error(`不支持同步非 blob 对象：${filePath} (${entry.mode})`);
  }
  const content = blobs.get(entry.sha);
  if (content === undefined) throw new Error(`缺少上游 blob：${filePath}`);
  const result = applyEntry(
    filePath,
    entry,
    content,
    localTree.has(filePath),
  );
  if (result.written) written += 1;
  else kept += 1;
}

console.log(
  JSON.stringify({
    upstream: upstreamSha,
    deleted,
    written,
    kept,
    skippedDocs,
    customizedWorkflows: [...WORKFLOW_UPSTREAM_BASES.keys()],
  }),
);
