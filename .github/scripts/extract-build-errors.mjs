#!/usr/bin/env node
// 提取构建日志中的错误上下文，并按大小拆成可直接交给修复代理的小批次。
//
// 用法：
//   node extract-build-errors.mjs --log build.log --out-dir batches \
//     --batch-size 4 --max-blocks 20

import fs from "node:fs";
import path from "node:path";

const ANSI_ESCAPE = String.fromCharCode(0x1b);
const ANSI_RE = new RegExp(`${ANSI_ESCAPE}\\[[0-?]*[ -/]*[@-~]`, "g");
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\S+\s+/;
const ERROR_RE = /(?:\bType error\b|\bBuild error occurred\b|\bFailed to compile\b|\bModule not found\b|\bCannot find module\b|\bCannot find name\b|\bCan't resolve\b|\bExport .* not found\b|\bSyntaxError\b|\bTypeError\b|\bTS\d{4}\b|\bERR_PNPM\b|\bELIFECYCLE\b|\bCommand failed\b|\bCompilation failed\b|\bFound [1-9]\d* errors?\b|\d+:\d+\s+(?:error|warning)\s|\b(?:lint|format|assist)\/[a-z0-9-]+\b|[×✖✗]|\b(?:error|Error):\s)/i;

function parseArgs(argv) {
  const parsed = {
    log: "",
    outDir: "",
    batchSize: 4,
    maxBlocks: 20,
    maxBlockChars: 5000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const readValue = () => {
      const value = argv[i + 1];
      if (!value) throw new Error(`缺少参数值：${arg}`);
      i += 1;
      return value;
    };
    switch (arg) {
      case "--log":
        parsed.log = readValue();
        break;
      case "--out-dir":
        parsed.outDir = readValue();
        break;
      case "--batch-size":
        parsed.batchSize = Math.max(1, Number(readValue()));
        break;
      case "--max-blocks":
        parsed.maxBlocks = Math.max(1, Number(readValue()));
        break;
      case "--max-block-chars":
        parsed.maxBlockChars = Math.max(1000, Number(readValue()));
        break;
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }
  if (!parsed.log || !parsed.outDir) throw new Error("需要 --log 与 --out-dir");
  return parsed;
}

function cleanLine(line) {
  return line
    .replace(ANSI_RE, "")
    .replace(/^\uFEFF/, "")
    .replace(TIMESTAMP_RE, "")
    .replace(/\r$/, "");
}

function clipLine(line) {
  return line.length > 500 ? `${line.slice(0, 500)}…` : line;
}

function uniqueBlocks(lines, options) {
  const matches = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (ERROR_RE.test(lines[index])) matches.push(index);
  }
  if (!matches.length) {
    const tail = lines.filter((line) => line.trim()).slice(-80);
    return tail.length ? [{ text: `构建日志末尾：\n${tail.map(clipLine).join("\n")}`, title: "构建日志末尾" }] : [];
  }

  const blocks = [];
  const seen = new Set();
  let groupStart = matches[0];
  let groupEnd = matches[0];
  const flush = () => {
    const start = Math.max(0, groupStart - 4);
    const end = Math.min(lines.length, groupEnd + 18);
    const text = lines
      .slice(start, end)
      .map(clipLine)
      .join("\n")
      .trim();
    if (text && !seen.has(text)) {
      seen.add(text);
      blocks.push({
        text: text.length > options.maxBlockChars ? `${text.slice(0, options.maxBlockChars)}…` : text,
        title: lines[groupStart].trim(),
      });
    }
  };

  for (const match of matches.slice(1)) {
    if (match <= groupEnd + 12) {
      groupEnd = match;
    } else {
      flush();
      groupStart = match;
      groupEnd = match;
    }
  }
  flush();

  const lastBlock = blocks[blocks.length - 1];
  const tail = lines.filter((line) => line.trim()).slice(-40).join("\n").trim();
  if (tail && !lastBlock?.text.includes(tail.split("\n").at(-1))) {
    const tailText = `构建日志末尾：\n${tail.split("\n").map(clipLine).join("\n")}`;
    const clipped = tailText.length > options.maxBlockChars ? `${tailText.slice(0, options.maxBlockChars)}…` : tailText;
    if (!seen.has(clipped)) blocks.push({ text: clipped, title: "构建日志末尾" });
  }
  return blocks.slice(0, options.maxBlocks);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(options.log)) throw new Error(`构建日志不存在：${options.log}`);
  const lines = fs
    .readFileSync(options.log, "utf8")
    .split("\n")
    .map(cleanLine);
  const blocks = uniqueBlocks(lines, options);
  if (!blocks.length) throw new Error("构建日志为空，无法提取错误上下文");

  fs.rmSync(options.outDir, { recursive: true, force: true });
  fs.mkdirSync(options.outDir, { recursive: true });

  let batchNumber = 0;
  let batch = [];
  let batchChars = 0;
  const flush = () => {
    if (!batch.length) return;
    batchNumber += 1;
    const name = `batch-${String(batchNumber).padStart(4, "0")}.txt`;
    fs.writeFileSync(path.join(options.outDir, name), `${batch.join("\n\n")}\n`);
    batch = [];
    batchChars = 0;
  };

  for (const block of blocks) {
    const text = `### ${block.title}\n${block.text}`;
    if (batch.length >= options.batchSize || (batch.length && batchChars + text.length > 14_000)) {
      flush();
    }
    batch.push(text);
    batchChars += text.length;
  }
  flush();
  console.log(`已提取 ${blocks.length} 个构建错误片段，拆为 ${batchNumber} 批。`);
}

main();
