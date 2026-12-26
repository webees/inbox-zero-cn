#!/usr/bin/env node
// 计算真实影响 GHCR 生产镜像的内容指纹。
//
// 与旧实现相比：
//   - 排除 README、Markdown/MDX、测试 fixture、翻译缓存与 .github；
//   - 不把 apps/desktop 源码或未发布的应用源码算入 Web/Worker 镜像；
//   - 包含 Dockerfile、Prisma、工作区清单、锁文件与实际参与构建的脚本。

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import process from "node:process";

const ROOT_FILES = new Set([
  ".dockerignore",
  ".npmrc",
  "clone-marketing.sh",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "scripts/pnpm-install-without-desktop.sh",
  "tsconfig.json",
  "turbo.json",
]);

const INCLUDED_APP_PREFIXES = [
  "apps/web/",
  "apps/worker/",
  "apps/unsubscribe-worker/",
];

function git(args) {
  const result = spawnSync("git", args, {
    encoding: null,
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      Buffer.from(result.stderr || result.stdout || "git failed")
        .toString("utf8")
        .trim(),
    );
  }
  return result.stdout;
}

function isDocumentOrTest(filePath) {
  const lower = filePath.toLowerCase();
  return (
    /\.(?:md|mdx)$/u.test(lower) ||
    /(?:^|\/)(?:__tests__|test-results|playwright-report|coverage)(?:\/|$)/u.test(
      lower,
    ) ||
    /\.(?:test|spec|stories)\.[^.]+$/u.test(lower)
  );
}

export function isDockerInput(filePath) {
  if (isDocumentOrTest(filePath)) return false;
  if (ROOT_FILES.has(filePath)) return true;
  if (filePath.startsWith("docker/")) return true;
  if (filePath.startsWith("patches/")) return true;
  if (filePath.startsWith("prisma/")) return true;
  if (filePath.startsWith("packages/")) return true;
  if (filePath.startsWith("scripts/")) return true;
  if (filePath.startsWith("apps/")) {
    if (INCLUDED_APP_PREFIXES.some((prefix) => filePath.startsWith(prefix))) {
      return true;
    }
    return filePath.endsWith("/package.json");
  }
  return false;
}

export function fingerprintFromTreeEntries(buffer) {
  const entries = [];
  let cursor = 0;
  while (cursor < buffer.length) {
    const zero = buffer.indexOf(0, cursor);
    const end = zero === -1 ? buffer.length : zero;
    const record = buffer.subarray(cursor, end);
    const tab = record.indexOf(9);
    if (tab >= 0) {
      const meta = record.subarray(0, tab).toString("ascii").split(" ");
      const filePath = record.subarray(tab + 1).toString("utf8");
      const objectId = meta[2];
      if (meta[1] === "blob" && objectId && isDockerInput(filePath)) {
        entries.push(`${objectId} ${filePath}`);
      }
    }
    cursor = zero === -1 ? buffer.length : zero + 1;
  }
  entries.sort();
  return createHash("sha256")
    .update(entries.join("\n"))
    .digest("hex");
}

function main() {
  const revision = process.argv[2] ?? "HEAD";
  const tree = git(["ls-tree", "-r", "-z", revision]);
  const hash = fingerprintFromTreeEntries(tree);
  const resolved = git(["rev-parse", revision]).toString("ascii").trim();
  process.stdout.write(`${hash} ${resolved}\n`);
}

if (process.argv[1]?.endsWith("docker-input-hash.mjs")) {
  try {
    main();
  } catch (error) {
    console.error(`Docker 输入指纹计算失败：${error.message}`);
    process.exitCode = 1;
  }
}
