#!/usr/bin/env node
// 只扫描 Markdown/MDX 中需要翻译的行，跳过代码块、frontmatter 与机器内容。
//
// 用法：
//   node .github/scripts/markdown-candidates.mjs [--lines] <路径>
//   node .github/scripts/markdown-candidates.mjs [--lines] --paths-from <文件列表>

import fs from "node:fs";
import path from "node:path";

const SKIP_DIRS = new Set([
  ".git",
  ".github",
  ".claude",
  ".codex",
  ".cursor",
  ".next",
  ".turbo",
  "build",
  "coverage",
  "dist",
  "node_modules",
]);
const DOC_EXTENSIONS = new Set([".md", ".mdx"]);
const EXCLUDED_DOCS = new Set(["AGENTS.md", "apps/web/AGENTS.md"]);
const PROTECTED_WORDS = new Set([
  "AI",
  "API",
  "CLI",
  "DNS",
  "Docker",
  "GitHub",
  "Gmail",
  "Google",
  "HTTP",
  "HTTPS",
  "JSON",
  "LLM",
  "LLMs",
  "MCP",
  "OAuth",
  "OpenAI",
  "Postgres",
  "Prisma",
  "SDK",
  "SQL",
  "SQLite",
  "SaaS",
  "Stripe",
  "TLS",
  "URL",
  "URLs",
  "UI",
  "URI",
  "XML",
  "YAML",
]);

const options = parseArgs(process.argv.slice(2));
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
for (const file of collectFiles(options)) {
  const candidates = findCandidateLines(file);
  if (options.lines) {
    for (const lineNumber of candidates) {
      process.stdout.write(`${file}:${lineNumber}\n`);
    }
  } else if (candidates.length > 0) {
    process.stdout.write(`${file}\n`);
  }
}

function parseArgs(argv) {
  const options = { lines: false, pathsFrom: "", target: "" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--lines") {
      options.lines = true;
    } else if (arg === "--paths-from") {
      options.pathsFrom = argv[index + 1] ?? "";
      index += 1;
      if (!options.pathsFrom) throw new Error("--paths-from 需要文件列表");
    } else if (!options.target) {
      options.target = arg;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  if (!options.pathsFrom && !options.target) {
    throw new Error("需要路径或 --paths-from");
  }
  return options;
}

function collectFiles({ pathsFrom, target }) {
  if (pathsFrom) {
    return unique(
      fs
        .readFileSync(pathsFrom, "utf8")
        .split(/\r?\n/)
        .map(normalizeRepoPath)
        .filter((file) => isDocumentFile(file) && fs.existsSync(file)),
    );
  }
  const normalized = normalizeRepoPath(target);
  if (fs.existsSync(normalized)) {
    const stat = fs.statSync(normalized);
    if (stat.isFile()) return isDocumentFile(normalized) ? [normalized] : [];
    if (stat.isDirectory()) return walk(normalized);
  }
  return [];
}

function walk(root) {
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const relative = normalizeRepoPath(path.join(root, entry.name));
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(relative.split("/")[0]) || entry.name === "node_modules") {
        continue;
      }
      files.push(...walk(relative));
    } else if (entry.isFile() && isDocumentFile(relative)) {
      files.push(relative);
    }
  }
  return files.sort();
}

function normalizeRepoPath(file) {
  return path.normalize(file.trim()).replaceAll("\\", "/").replace(/^\.\//, "");
}

function isDocumentFile(file) {
  if (!file || EXCLUDED_DOCS.has(file)) return false;
  if (file.startsWith(".github/") || file.startsWith("node_modules/")) {
    return false;
  }
  if (file.split("/").includes("node_modules")) return false;
  return DOC_EXTENSIONS.has(path.extname(file).toLowerCase());
}

function unique(values) {
  return [...new Set(values)].sort();
}

function findCandidateLines(file) {
  const input = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const lines = input.split("\n");
  const candidates = [];
  let fence = null;
  let frontmatter = false;
  let rawBlock = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (index === 0 && /^(?:---|\+\+\+)\s*$/.test(line)) {
      frontmatter = true;
      continue;
    }
    if (frontmatter) {
      if (/^(?:---|\.\.\.|\+\+\+)\s*$/.test(line)) frontmatter = false;
      continue;
    }

    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fence) {
        fence = { char: marker[0], length: marker.length };
      } else if (
        marker[0] === fence.char &&
        marker.length >= fence.length &&
        !fenceMatch[2].trim()
      ) {
        fence = null;
      }
      continue;
    }
    if (fence) continue;

    const rawOpen = /^\s*<(pre|code|script|style)(?:\s|>)/i.exec(line);
    if (rawOpen) {
      const tag = rawOpen[1].toLowerCase();
      rawBlock = { tag, closed: new RegExp(`</${tag}>`, "i").test(line) };
      continue;
    }
    if (rawBlock) {
      if (new RegExp(`</${rawBlock.tag}>`, "i").test(line)) rawBlock = null;
      continue;
    }

    if (isProtectedLine(line)) continue;
    const visible = visibleMarkdownText(line);
    if (!visible || /\p{Script=Han}/u.test(visible)) continue;
    if (needsTranslation(visible, line)) candidates.push(index + 1);
  }
  return candidates;
}

function isProtectedLine(line) {
  if (/^(?: {4}|\t)/.test(line)) return true;
  if (/^\s*(?:import|export)\s/.test(line)) return true;
  if (/^\s*(?:<\/?[A-Z][\w.]*(?:\s[^>]*)?\/?>\s*$)/.test(line)) return true;
  if (/^\s*\{\/\*/.test(line)) return true;
  if (/^\s*\[[^\]]+\]:\s*\S+/.test(line)) return true;
  if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return true;
  if (/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line)) return true;
  return false;
}

function visibleMarkdownText(line) {
  let text = line.replace(/^\s*>\s?/, "");
  text = text.replace(/^\s*#{1,6}\s+/, "");
  text = text.replace(/^\s*[-*+]\s+(?:\[[ xX]\]\s+)?/, "");
  text = text.replace(/^\s*\d+[.)]\s+/, "");
  text = text.replace(/^\s*\|/, "").replace(/\|\s*$/, "");
  text = text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/<((?:mailto|https?):[^>]+)>/gi, " ");
  text = text.replace(/<[^>]+>/g, " ");
  text = text.replace(/\{[^{}]*\}/g, " ");
  text = stripInlineCode(text);
  text = text.replace(/\bhttps?:\/\/\S+/gi, " ");
  text = text.replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, " ");
  text = text.replace(/[*_~`]/g, "");
  return text.replace(/\s+/g, " ").trim();
}

function stripInlineCode(line) {
  let output = "";
  let cursor = 0;
  while (cursor < line.length) {
    if (line[cursor] === "\\" && cursor + 1 < line.length) {
      output += line.slice(cursor, cursor + 2);
      cursor += 2;
      continue;
    }
    if (line[cursor] !== "`") {
      output += line[cursor];
      cursor += 1;
      continue;
    }
    let end = cursor;
    while (line[end] === "`") end += 1;
    const marker = line.slice(cursor, end);
    const close = line.indexOf(marker, end);
    if (close === -1) {
      output += marker;
      cursor = end;
      continue;
    }
    output += " ";
    cursor = close + marker.length;
  }
  return output;
}

function needsTranslation(text, originalLine) {
  const cleaned = text.replace(/https?:\/\/\S+/g, " ");
  const words = cleaned.match(/[A-Za-z][A-Za-z'’-]*/g) ?? [];
  const meaningful = words.filter(
    (word) => word.length >= 3 && !PROTECTED_WORDS.has(word),
  );
  if (meaningful.length >= 2) return true;
  if (meaningful.length === 0) return false;

  const heading = /^\s*#{1,6}\s+/.test(originalLine);
  return (
    heading &&
    meaningful[0].length >= 4 &&
    /^[A-Z][a-z]/.test(meaningful[0])
  );
}
