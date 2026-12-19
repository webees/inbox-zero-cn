#!/usr/bin/env node
// 从 Vitest / GitHub Actions 日志中提取真正失败的测试文件及其错误摘要。
//
// 用法：
//   node extract-failing-tests.mjs extract --root "$PWD" --out tests.txt \
//     --details-out details.json --log unit.log --log integration.log
//   node extract-failing-tests.mjs batch --details details.json \
//     --files batch-files.txt --max-chars 12000

import fs from "node:fs";
import path from "node:path";

const ANSI_ESCAPE = String.fromCharCode(0x1b);
const ANSI_RE = new RegExp(`${ANSI_ESCAPE}\\[[0-?]*[ -/]*[@-~]`, "g");
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\S+\s+/;
const TEST_FILE_RE = /\.test\.(?:[cm]?[jt]sx?)$/;
const REPO_PREFIX_RE = /^(?:apps|packages|scripts|\.github)\//;
const PACKAGE_LABEL_RE = /^((?:apps|packages)\/[^\s]+)\s+test:\s*/;
const MAX_SNIPPETS_PER_FILE = 6;
const MAX_SNIPPET_CHARS = 1800;
const NOISE_LINE_RES = [
  /^\s*(?:stderr|stdout)\s*\|/,
  /\b(?:DBus|dbus-daemon|GLib-GIO|Gtk-WARNING|libEGL|libGLES|MESA|Vulkan)\b/i,
  /\b(?:X11|Wayland|Xvfb|Chromium|GPU process|DevTools listening)\b/i,
  /not wrapped in act\(|ReactDOMTestUtils\.act|Warning: .*deprecated/i,
  /^\s*at .*node_modules\/(?:@testing-library|jsdom|happy-dom|react-dom|react)\//,
];

function isNoiseLine(line) {
  return NOISE_LINE_RES.some((pattern) => pattern.test(line));
}

function parseArgs(argv) {
  const parsed = {
    mode: "extract",
    logs: [],
    details: "",
    files: "",
    out: "",
    detailsOut: "",
    root: process.cwd(),
    maxChars: 12_000,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--") && parsed.mode === "extract" && i === 0) {
      parsed.mode = arg;
      continue;
    }
    const readValue = () => {
      const value = argv[i + 1];
      if (!value) throw new Error(`缺少参数值：${arg}`);
      i += 1;
      return value;
    };
    switch (arg) {
      case "--log":
        parsed.logs.push(readValue());
        break;
      case "--details":
        parsed.details = readValue();
        break;
      case "--files":
        parsed.files = readValue();
        break;
      case "--out":
        parsed.out = readValue();
        break;
      case "--details-out":
        parsed.detailsOut = readValue();
        break;
      case "--root":
        parsed.root = readValue();
        break;
      case "--max-chars":
        parsed.maxChars = Number(readValue());
        break;
      default:
        if (parsed.mode === "extract" && !arg.startsWith("--")) {
          parsed.logs.push(arg);
          break;
        }
        throw new Error(`未知参数：${arg}`);
    }
  }
  return parsed;
}

function cleanLine(line) {
  return line
    .replace(ANSI_RE, "")
    .replace(/^\uFEFF/, "")
    .replace(TIMESTAMP_RE, "")
    .replace(/\r$/, "");
}

function decodeAnnotation(value) {
  const prepared = value
    .replace(/%0D/gi, "\n")
    .replace(/%0A/gi, "\n")
    .replace(/%25/g, "%");
  try {
    return decodeURIComponent(prepared);
  } catch {
    return prepared;
  }
}

function splitPackageLabel(line) {
  const trimmed = line.trimStart();
  const match = trimmed.match(PACKAGE_LABEL_RE);
  if (!match) return { pkg: "", rest: trimmed };
  return { pkg: match[1], rest: trimmed.slice(match[0].length).trimStart() };
}

const packageRootCache = new Map();

function listPackageRoots(root) {
  if (packageRootCache.has(root)) return packageRootCache.get(root);
  const roots = ["apps/web", "apps/desktop"];
  for (const parent of ["apps", "packages", "packages/plugins"]) {
    let entries = [];
    try {
      entries = fs.readdirSync(path.join(root, parent), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const relative = `${parent}/${entry.name}`;
      if (fs.existsSync(path.join(root, relative, "package.json"))) roots.push(relative);
    }
  }
  for (const entry of roots) {
    try {
      const nested = fs.readdirSync(path.join(root, entry), { withFileTypes: true });
      for (const child of nested) {
        if (!child.isDirectory()) continue;
        const relative = `${entry}/${child.name}`;
        if (fs.existsSync(path.join(root, relative, "package.json"))) roots.push(relative);
      }
    } catch {
      // Some top-level entries are app directories rather than package roots.
    }
  }
  const unique = [...new Set(roots)];
  packageRootCache.set(root, unique);
  return unique;
}

function resolveTestPath(rawPath, root, pkg) {
  let file = decodeAnnotation(rawPath.trim()).replaceAll("\\", "/");
  if (file.startsWith("file://")) file = file.slice("file://".length);
  if (file.startsWith("/")) {
    const rootAbs = path.resolve(root).replaceAll("\\", "/");
    const normalized = path.posix.normalize(file);
    if (normalized.startsWith(`${rootAbs}/`)) {
      file = normalized.slice(rootAbs.length + 1);
    } else {
      const marker = normalized.match(/\/(apps|packages|scripts|\.github)\/.+$/);
      if (!marker) return null;
      file = marker[0].slice(1);
    }
  } else {
    file = file.replace(/^\.\//, "");
    if (!REPO_PREFIX_RE.test(file)) {
      if (pkg) {
        file = `${pkg}/${file}`;
      } else {
        const candidates = listPackageRoots(root)
          .map((candidateRoot) => `${candidateRoot}/${file}`)
          .filter((candidate) => {
            try {
              return fs.statSync(path.join(root, candidate)).isFile();
            } catch {
              return false;
            }
          });
        if (!candidates.length) return null;
        file = candidates[0];
      }
    }
  }
  file = path.posix.normalize(file);
  if (file.startsWith("../") || !TEST_FILE_RE.test(file)) return null;
  if (file.startsWith("apps/web/__tests__/playwright/")) return null;
  try {
    if (!fs.statSync(path.join(root, file)).isFile()) return null;
  } catch {
    return null;
  }
  return file;
}

function parseFailureLine(line) {
  const { pkg, rest } = splitPackageLabel(line);
  const match = rest.match(/^\s*(?:❯\s*)?FAIL\s+([^\s]+?\.test\.[cm]?[jt]sx?)(?:\s|$)/i);
  if (!match) return null;
  return { pkg, fileToken: match[1] };
}

function parseErrorAnnotation(line) {
  const { pkg, rest } = splitPackageLabel(line);
  const start = rest.indexOf("::error");
  if (start < 0) return null;
  const annotation = rest.slice(start + "::error".length).trimStart();
  const fileMatch = annotation.match(/(?:^|\s)file=([^,]+)/);
  if (!fileMatch) return null;
  return { pkg, fileToken: fileMatch[1], annotation };
}

function parseStackLine(line) {
  const { pkg, rest } = splitPackageLabel(line);
  if (!/^\s*(?:❯|at\s+)/.test(rest)) return null;
  const match = rest.match(
    /(?:^|\s)(\(?[^\s]+?\.test\.[cm]?[jt]sx?)(?=:\d+(?::\d+)?(?:\s|$))/,
  );
  if (!match) return null;
  return {
    pkg,
    fileToken: match[1].replace(/^\(+/, "").replace(/\)+$/, ""),
  };
}

function annotationSummary(annotation) {
  const delimiter = annotation.indexOf("::");
  if (delimiter < 0) return annotation;
  return annotation.slice(delimiter + 2).trim();
}

function truncate(value, maxLength) {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength)}…`;
}

function addSnippet(details, file, snippet) {
  const entry = details[file] ?? { snippets: [], fingerprints: new Set() };
  const normalized = truncate(snippet.trim(), MAX_SNIPPET_CHARS);
  const fingerprint = normalized
    .replace(/:\d+(?::\d+)?/g, ":N")
    .replace(/\s+/g, " ");
  if (normalized && !entry.fingerprints.has(fingerprint)) {
    entry.fingerprints.add(fingerprint);
    entry.snippets.push(normalized);
    if (entry.snippets.length > MAX_SNIPPETS_PER_FILE) {
      entry.snippets = entry.snippets.slice(0, MAX_SNIPPETS_PER_FILE);
    }
  }
  details[file] = entry;
}

function extractLogs(options) {
  const root = path.resolve(options.root);
  const details = Object.create(null);
  const failingFiles = new Set();

  for (const logPath of options.logs) {
    if (!fs.existsSync(logPath)) continue;
    const lines = fs.readFileSync(logPath, "utf8").split("\n").map(cleanLine);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!line.trim()) continue;

      const failure = parseFailureLine(line);
      if (failure) {
        const file = resolveTestPath(failure.fileToken, root, failure.pkg);
        if (file) {
          failingFiles.add(file);
          const excerpt = [truncate(line.trim(), 500)];
          for (let offset = 1; offset < 16 && index + offset < lines.length; offset += 1) {
            const next = lines[index + offset];
            if (/^\s*(?:FAIL\b|⎯|Test Files\b|Tests\s+\d|Start at\b|Duration\b)/.test(next)) break;
            if (!next.trim() && offset > 3) break;
            if (isNoiseLine(next)) continue;
            excerpt.push(truncate(next, 400));
          }
          if (excerpt.length > 1) addSnippet(details, file, excerpt.join("\n"));
        }
        continue;
      }

      const annotation = parseErrorAnnotation(line);
      if (annotation) {
        const file = resolveTestPath(annotation.fileToken, root, annotation.pkg);
        if (file) {
          failingFiles.add(file);
          const summary = annotationSummary(annotation.annotation);
          addSnippet(details, file, summary || line);
        }
        continue;
      }

      const stack = parseStackLine(line);
      if (stack) {
        const file = resolveTestPath(stack.fileToken, root, stack.pkg);
        if (file) {
          failingFiles.add(file);
          const start = Math.max(0, index - 18);
          const excerpt = [];
          for (let offset = start; offset <= index; offset += 1) {
            const excerptLine = lines[offset];
            if (
              offset > start &&
              /^\s*(?:FAIL\b|Test Files\b|Tests\s+\d|Start at\b|Duration\b)/.test(
                excerptLine,
              )
            ) {
              excerpt.length = 0;
            }
            if (isNoiseLine(excerptLine)) continue;
            excerpt.push(truncate(excerptLine, 500));
          }
          if (excerpt.length) addSnippet(details, file, excerpt.join("\n"));
        }
      }
    }
  }

  const cleaned = {};
  for (const [key, entry] of Object.entries(details)) {
    const { fingerprints: _fingerprints, ...rest } = entry;
    cleaned[key] = rest;
  }
  return { files: [...failingFiles].sort(), details: cleaned };
}

function writeExtraction(options) {
  if (!options.out || !options.detailsOut) {
    throw new Error("extract 模式需要 --out 与 --details-out");
  }
  const result = extractLogs(options);
  fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
  fs.mkdirSync(path.dirname(path.resolve(options.detailsOut)), { recursive: true });
  fs.writeFileSync(options.out, result.files.length ? `${result.files.join("\n")}\n` : "");
  fs.writeFileSync(options.detailsOut, `${JSON.stringify(result.details, null, 2)}\n`);
  console.log(`已提取 ${result.files.length} 个失败测试文件。`);
}

function writeBatch(options) {
  if (!options.details || !options.files) {
    throw new Error("batch 模式需要 --details 与 --files");
  }
  const detailsPath = path.resolve(options.details);
  const details = fs.existsSync(detailsPath)
    ? JSON.parse(fs.readFileSync(detailsPath, "utf8"))
    : {};
  const files = fs
    .readFileSync(path.resolve(options.files), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!files.length) throw new Error("失败测试批次为空");

  const sections = [];
  const header = [
    "以下失败测试文件属于本批，只允许修改列表中明确列出的文件：",
    ...files.map((file) => `- ${file}`),
    "",
    "失败摘要（只作为定位线索，请以当前仓库源码与实际测试为准）：",
  ].join("\n");
  sections.push(header);

  const omissionNotice = "\n（因提示词长度限制，部分次要上下文已省略；每次至少保留每个文件的首条摘要。）\n";
  const budget = Math.max(2000, options.maxChars) - omissionNotice.length;
  let remaining = budget - header.length;
  let omitted = false;
  const pending = files.filter((file) => (details[file]?.snippets ?? []).length > 0);
  let pendingIndex = 0;
  for (const file of files) {
    const snippets = details[file]?.snippets ?? [];
    if (!snippets.length) {
      const block = `\n--- ${file} ---\n（日志中没有该文件的错误摘要，请直接读取当前测试与对应源码。）\n`;
      if (block.length <= remaining) {
        sections.push(block);
        remaining -= block.length;
      } else {
        omitted = true;
      }
      continue;
    }
    // 先按剩余文件和剩余预算给每个文件均分，避免前几个文件吃光上下文。
    const filesLeft = Math.max(1, pending.length - pendingIndex);
    pendingIndex += 1;
    const fileBudget = Math.floor(remaining / filesLeft);
    let used = 0;
    for (const [index, snippet] of snippets.entries()) {
      const label = `\n--- ${file} ---\n`;
      const overhead = (index === 0 ? label.length : 0) + 2;
      const available = fileBudget - used - overhead;
      if (available < 160 || remaining < overhead + 160) {
        omitted = true;
        break;
      }
      const body = truncate(snippet, Math.min(available, MAX_SNIPPET_CHARS));
      const prefix = index === 0 ? label : "";
      const block = `${prefix}${body}\n`;
      if (block.length > remaining) {
        omitted = true;
        break;
      }
      sections.push(block);
      used += block.length;
      remaining -= block.length;
      if (index < snippets.length - 1 && used >= fileBudget) {
        omitted = true;
        break;
      }
    }
  }
  if (omitted) sections.push(omissionNotice);
  process.stdout.write(sections.join(""));
}

const parsed = parseArgs(process.argv.slice(2));
if (parsed.mode === "extract") writeExtraction(parsed);
else if (parsed.mode === "batch") writeBatch(parsed);
else {
  throw new Error(`未知模式：${parsed.mode}`);
}
