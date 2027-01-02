#!/usr/bin/env node
// 根据固定的 base..target 上游提交分类变更，供工作流选择最小验证范围。

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import process from "node:process";

function git(args) {
  const result = spawnSync("git", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || "git failed").trim());
  }
  return result.stdout;
}

function isDocument(filePath) {
  return /\.(?:md|mdx)$/iu.test(filePath);
}

function isAutomation(filePath) {
  return filePath.startsWith(".github/");
}

export function classifyPaths(paths) {
  const documents = [];
  const code = [];
  const automation = [];
  for (const filePath of paths) {
    if (!filePath) continue;
    if (isDocument(filePath)) documents.push(filePath);
    else if (isAutomation(filePath)) automation.push(filePath);
    else code.push(filePath);
  }
  return {
    documents,
    code,
    automation,
    docsChanged: documents.length > 0,
    codeChanged: code.length > 0,
    automationChanged: automation.length > 0,
    mixed: documents.length > 0 && code.length > 0,
    kind:
      documents.length > 0 && code.length === 0
        ? "docs-only"
        : code.length > 0 && documents.length === 0
          ? "code-only"
          : code.length > 0 && documents.length > 0
            ? "mixed"
            : automation.length > 0
              ? "automation-only"
              : "none",
  };
}

function main() {
  const [base, target] = process.argv.slice(2);
  if (!base || !target) {
    throw new Error("用法：change-scope.mjs <base-sha> <target-sha>");
  }
  const output = git(["diff", "--name-only", "-z", base, target]);
  const classification = classifyPaths(output.split("\0").filter(Boolean));
  const digest = createHash("sha256")
    .update(JSON.stringify(classification))
    .digest("hex");
  process.stdout.write(
    `${JSON.stringify({
      base,
      target,
      ...classification,
      paths: classification.documents.length + classification.code.length,
      fingerprint: digest,
    })}\n`,
  );
}

if (process.argv[1]?.endsWith("change-scope.mjs")) {
  main();
}
