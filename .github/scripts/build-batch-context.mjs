#!/usr/bin/env node
// 把本批候选文件的「命中行 ± N 行」片段直接内联进 Codex 提示词。
// 这样模型不需要逐个文件调用读取工具，可以一次 apply_patch 提交，显著减少多轮上下文累积的 token。
//
// 用法：
//   node .github/scripts/build-batch-context.mjs \
//     --files <本批文件列表> --hits <候选命中行 path:line 列表> --out <输出文件> \
//     [--context 30] [--max-lines 180] [--max-chars 60000] [--max-hits 12]

import fs from "node:fs";

const DEFAULT_OPTIONS = {
  context: 30,
  maxHits: 12,
  maxLines: 180,
  maxChars: 60_000,
};

main();

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.files) throw new Error("缺少 --files");
  const files = readLines(options.files);
  const hitMap = readHitMap(options.hits);
  const rendered = [];
  const deferred = [];
  let usedChars = 0;
  let includedLines = 0;
  let truncatedFiles = 0;

  for (const file of files) {
    const lines = readFileLines(file);
    if (!lines) {
      rendered.push(`### ${file}\n（文件不存在或无法读取）`);
      continue;
    }
    const hits = (hitMap.get(file) ?? []).slice(0, options.maxHits);
    if (!hits.length) {
      const block = [
        `### ${file}（未提供命中行）`,
        "（片段未内联；如确需处理，请用 `rg -n` 只查一次后再 `sed` 读取命中行 ±15 行。）",
      ].join("\n");
      if (usedChars + block.length > options.maxChars) {
        deferred.push({ file, hits });
        continue;
      }
      rendered.push(block);
      usedChars += block.length;
      continue;
    }

    const { ranges, truncated: rangeTruncated } = buildRanges(
      hits,
      lines.length,
      options.context,
      options.maxLines,
    );
    const truncated = rangeTruncated || hits.length > options.maxHits;
    const parts = [`### ${file}（命中行：${hits.join(",")}）`];
    for (const range of ranges) {
      const body = lines.slice(range.start - 1, range.end).join("\n");
      parts.push(`行 ${range.start}–${range.end}：\n~~~~\n${body}\n~~~~`);
    }
    if (truncated) {
      parts.push(
        "（片段已截断；如需更多上下文，请对该文件用一次 `sed -n '<起>,<止>p' <文件>`。）",
      );
    }
    const block = parts.join("\n");
    if (usedChars + block.length > options.maxChars) {
      deferred.push({ file, hits });
      continue;
    }
    rendered.push(block);
    usedChars += block.length;
    includedLines += ranges.reduce((sum, item) => sum + (item.end - item.start + 1), 0);
    if (truncated) truncatedFiles += 1;
  }

  for (const { file, hits } of deferred) {
    const hitText = hits.length ? `命中行：${hits.join(",")}；` : "";
    rendered.push(
      `### ${file}\n（${hitText}片段超出本轮字符预算，未内联；请只用一次 \`sed -n '<起>,<止>p' ${file}\` 读取命中行前后约 15 行。）`,
    );
  }

  const output = `${rendered.join("\n\n")}\n`;
  if (options.out) {
    fs.writeFileSync(options.out, output);
  } else {
    process.stdout.write(output);
  }
  console.error(
    `batch-context: files=${files.length} inlined=${rendered.length - deferred.length} chars=${output.length} context_lines=${includedLines} truncated=${truncatedFiles} deferred=${deferred.length}`,
  );
}

function buildRanges(hits, totalLines, context, maxLines) {
  const windows = hits
    .map((line) => ({
      start: Math.max(1, line - context),
      end: Math.min(totalLines, line + context),
    }))
    .sort((a, b) => a.start - b.start);
  const merged = [];
  for (const window of windows) {
    const last = merged[merged.length - 1];
    if (last && window.start <= last.end + 1) {
      last.end = Math.max(last.end, window.end);
    } else {
      merged.push({ ...window });
    }
  }

  let budget = maxLines;
  const kept = [];
  let truncated = false;
  for (const window of merged) {
    if (budget <= 0) {
      truncated = true;
      break;
    }
    const length = window.end - window.start + 1;
    if (length <= budget) {
      kept.push(window);
      budget -= length;
    } else {
      kept.push({ start: window.start, end: window.start + budget - 1 });
      truncated = true;
      budget = 0;
    }
  }
  return { ranges: kept, truncated };
}

function readFileLines(file) {
  try {
    return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n");
  } catch {
    return null;
  }
}

function readHitMap(hitsFile) {
  const map = new Map();
  if (!hitsFile || !fs.existsSync(hitsFile)) return map;
  for (const raw of fs.readFileSync(hitsFile, "utf8").split("\n")) {
    const line = raw.trim().replace(/^\.\//, "");
    const match = /^(.*):(\d+)$/.exec(line);
    if (!match) continue;
    const file = match[1];
    const list = map.get(file) ?? new Set();
    list.add(Number(match[2]));
    map.set(file, list);
  }
  const sorted = new Map();
  for (const [file, set] of map) {
    sorted.set(file, [...set].sort((a, b) => a - b));
  }
  return sorted;
}

function readLines(file) {
  if (!fs.existsSync(file)) throw new Error(`找不到文件列表：${file}`);
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim().replace(/^\.\//, ""))
    .filter(Boolean);
}

function parseArgs(argv) {
  const options = { ...DEFAULT_OPTIONS, files: "", hits: "", out: "" };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[index + 1];
    switch (key) {
      case "--files":
        options.files = value;
        index += 1;
        break;
      case "--hits":
        options.hits = value;
        index += 1;
        break;
      case "--out":
        options.out = value;
        index += 1;
        break;
      case "--context":
        options.context = Number(value);
        index += 1;
        break;
      case "--max-hits":
        options.maxHits = Number(value);
        index += 1;
        break;
      case "--max-lines":
        options.maxLines = Number(value);
        index += 1;
        break;
      case "--max-chars":
        options.maxChars = Number(value);
        index += 1;
        break;
      default:
        throw new Error(`未知参数：${key}`);
    }
  }
  return options;
}
