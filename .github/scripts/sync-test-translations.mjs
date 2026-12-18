#!/usr/bin/env node
// 让测试断言与当前源码的中心译文保持一致。
//
// 上游同步可能把源码回退成英文，而之前写入测试的中文断言仍然残留；
// 汉化批次又可能把源码改成中文，但测试仍保留英文断言。这里对比当前工作树
// 与上游 AST，只在断言/UI 查询位置机械同步字符串，不修改测试结构和用例名称。
//
// 用法：
//   node .github/scripts/sync-test-translations.mjs --upstream FETCH_HEAD [--stage]

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  collectTranslatableTokens,
  getFingerprint,
  loadTypeScript,
  parseSource,
  scriptKindFor,
} from "./lib/i18n-ast.mjs";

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
const HAN_RE = /\p{Script=Han}/u;
const ENGLISH_WORD_RE = /[A-Za-z]/;
const SKIPPED_SOURCE_PREFIXES = [
  "apps/web/utils/ai/",
  "apps/web/__tests__/playwright/",
  "apps/web/scripts/playwright-",
];
const SKIPPED_TEST_PREFIXES = [
  "apps/web/__tests__/playwright/",
  "apps/web/__tests__/eval/",
  "apps/web/utils/ai/",
];
const SKIPPED_FILES = new Set([
  "apps/web/utils/rule/consts.ts",
  "apps/web/utils/categories.ts",
  "apps/web/utils/split-inbox/split-library.ts",
  "apps/web/utils/category-config.tsx",
]);
const MATCHER_ARG_START = new Map([
  ["toBe", 0],
  ["toEqual", 0],
  ["toStrictEqual", 0],
  ["toContain", 0],
  ["toContainEqual", 0],
  ["toMatch", 0],
  ["toMatchObject", 0],
  ["toThrow", 0],
  ["toThrowError", 0],
  ["toHaveTextContent", 0],
  ["toHaveAccessibleName", 0],
  ["toHaveDescription", 0],
  ["toHaveErrorMessage", 0],
  ["toHaveAttribute", 1],
  ["toHaveBeenCalledWith", 0],
  ["toHaveBeenLastCalledWith", 0],
  ["toHaveBeenNthCalledWith", 1],
]);
const TEXT_QUERY_RE =
  /^(?:get|getAll|query|queryAll|find|findAll)By(?:Text|LabelText|PlaceholderText|DisplayValue|Title|AltText)$/;
const ROLE_QUERY_RE = /^(?:get|getAll|query|queryAll|find|findAll)ByRole$/;
const LOCALIZED_TOKEN_KINDS = new Set([
  "string",
  "templateLiteral",
  "jsx",
  "templateHead",
  "templateMiddle",
  "templateTail",
]);

let options;
let root = "";

main();

function main() {
  options = parseArgs(process.argv.slice(2));
  root = path.resolve(options.root || git(["rev-parse", "--show-toplevel"]).trim());

  const upstreamSha = git(["rev-parse", "--verify", `${options.upstream}^{commit}`]).trim();
  const ts = loadTypeScript(root);
  const upstreamTree = readTree(upstreamSha);
  const changedPaths = new Set(
    splitNull(
      git(["diff", "--name-only", "--no-renames", "-z", upstreamSha, "--"], {
        buffer: true,
      }),
    ),
  );
  const trackedPaths = splitNull(git(["ls-files", "-z"], { buffer: true }));
  const fingerprints = new Map();
  const translations = new Map();
  const translationsByKind = new Map();
  const currentSourceText = new Set();
  const stats = {
    sourceFiles: 0,
    sourceDrifted: 0,
    testFiles: 0,
    testDrifted: 0,
    changedFiles: 0,
    replacements: 0,
  };

  const sourcePaths = [...changedPaths]
    .filter(
      (filePath) =>
        isCodeFile(filePath) && !isTestFile(filePath) && !isSkippedSource(filePath),
    )
    .sort();
  const testPaths = trackedPaths
    .filter(
      (filePath) => isCodeFile(filePath) && isTestFile(filePath) && !isSkippedTest(filePath),
    )
    .sort();

  const upstreamBlobs = readBlobs([
    ...sourcePaths.map((filePath) => upstreamTree.get(filePath)?.sha),
    ...testPaths.map((filePath) => upstreamTree.get(filePath)?.sha),
  ]);

  for (const filePath of sourcePaths) {
    const upstreamEntry = upstreamTree.get(filePath);
    if (!upstreamEntry || upstreamEntry.type !== "blob") continue;
    const localText = readLocal(filePath);
    const upstreamText = upstreamBlobs.get(upstreamEntry.sha);
    if (localText == null || upstreamText == null || localText === upstreamText) continue;

    const kind = scriptKindFor(filePath, ts);
    const localSource = parseSource(ts, filePath, localText);
    const upstreamSource = parseSource(ts, filePath, upstreamText);
    const localTokens = collectTranslatableTokens(localSource, ts);
    const upstreamTokens = collectTranslatableTokens(upstreamSource, ts);
    for (const token of localTokens) {
      if (!HAN_RE.test(token.text)) continue;
      currentSourceText.add(token.text);
      currentSourceText.add(normalizeWhitespace(token.text));
    }

    stats.sourceFiles += 1;
    const localPrint = getFingerprint(fingerprints, ts, filePath, localText, kind);
    const upstreamPrint = getFingerprint(fingerprints, ts, filePath, upstreamText, kind);
    if (localPrint !== upstreamPrint || !sameTokenShape(localTokens, upstreamTokens)) {
      stats.sourceDrifted += 1;
      continue;
    }

    for (let index = 0; index < localTokens.length; index += 1) {
      addTranslation(
        localTokens[index],
        upstreamTokens[index],
        translations,
        translationsByKind,
      );
    }
  }

  const translationKeys = [...translations.keys()].sort((a, b) => b.length - a.length);
  const changedFiles = [];

  for (const filePath of testPaths) {
    const upstreamEntry = upstreamTree.get(filePath);
    if (!upstreamEntry || upstreamEntry.type !== "blob") continue;
    const localText = readLocal(filePath);
    const upstreamText = upstreamBlobs.get(upstreamEntry.sha);
    if (localText == null || upstreamText == null) continue;
    if (
      localText === upstreamText &&
      !translationKeys.some((key) => localText.includes(key))
    ) {
      continue;
    }

    const kind = scriptKindFor(filePath, ts);
    const localPrint = getFingerprint(fingerprints, ts, filePath, localText, kind);
    const upstreamPrint = getFingerprint(fingerprints, ts, filePath, upstreamText, kind);
    if (localPrint !== upstreamPrint) {
      stats.testDrifted += 1;
      continue;
    }

    const localSource = parseSource(ts, filePath, localText);
    const upstreamSource = parseSource(ts, filePath, upstreamText);
    const localTokens = collectTranslatableTokens(localSource, ts);
    const upstreamTokens = collectTranslatableTokens(upstreamSource, ts);
    if (!sameTokenShape(localTokens, upstreamTokens)) {
      stats.testDrifted += 1;
      continue;
    }

    stats.testFiles += 1;
    const edits = [];
    for (let index = 0; index < localTokens.length; index += 1) {
      const local = localTokens[index];
      const upstream = upstreamTokens[index];
      if (!isExpectedTextToken(local.node, ts)) continue;
      const desired = desiredText(
        upstream,
        local,
        translations,
        translationsByKind,
        currentSourceText,
      );
      if (desired === local.text) continue;
      const replacement = encodeToken(local, desired);
      if (!replacement || replacement === local.raw) continue;
      edits.push({ start: local.start, end: local.end, replacement });
    }

    if (!edits.length) continue;
    const updatedText = applyEdits(localText, edits);
    if (updatedText === localText) continue;
    stats.changedFiles += 1;
    stats.replacements += edits.length;
    changedFiles.push(filePath);
    if (!options.check) {
      fs.writeFileSync(path.join(root, filePath), updatedText);
    }
  }

  if (options.stage && !options.check) {
    for (const filePath of changedFiles) git(["add", "--", filePath]);
  }

  const mode = options.check ? "待同步" : "已同步";
  console.log(
    `${mode}测试译文：${stats.changedFiles} 个文件 / ${stats.replacements} 处断言；` +
      `检查源码 ${stats.sourceFiles} 个（漂移跳过 ${stats.sourceDrifted} 个）、` +
      `测试 ${stats.testFiles} 个（结构不同跳过 ${stats.testDrifted} 个）。`,
  );
}

function parseArgs(argv) {
  const parsed = {
    upstream: "FETCH_HEAD",
    root: "",
    check: false,
    stage: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const readValue = () => {
      const value = argv[index + 1];
      if (!value) throw new Error(`缺少参数值：${arg}`);
      index += 1;
      return value;
    };
    switch (arg) {
      case "--upstream":
        parsed.upstream = readValue();
        break;
      case "--root":
        parsed.root = readValue();
        break;
      case "--check":
      case "--dry-run":
        parsed.check = true;
        break;
      case "--stage":
        parsed.stage = true;
        break;
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }
  return parsed;
}

function git(args, gitOptions = {}) {
  const result = spawnSync("git", args, {
    cwd: root || process.cwd(),
    encoding: gitOptions.buffer ? undefined : "utf8",
    input: gitOptions.input,
    maxBuffer: gitOptions.maxBuffer ?? 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const stderr = Buffer.isBuffer(result.stderr)
      ? result.stderr.toString("utf8")
      : result.stderr;
    throw new Error(`git ${args.join(" ")} 失败：\n${stderr ?? ""}`);
  }
  return gitOptions.buffer ? result.stdout : (result.stdout ?? "");
}

function readTree(ref) {
  const output = git(["ls-tree", "-r", "-z", "--full-tree", ref], { buffer: true });
  const entries = new Map();
  for (const raw of splitNull(output)) {
    const tab = raw.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, sha] = raw.slice(0, tab).split(" ");
    entries.set(raw.slice(tab + 1), { mode, type, sha });
  }
  return entries;
}

function readBlobs(shas) {
  const unique = [...new Set(shas.filter(Boolean))];
  if (!unique.length) return new Map();

  const result = new Map();
  const batchSize = 256;
  for (let start = 0; start < unique.length; start += batchSize) {
    const batch = unique.slice(start, start + batchSize);
    const output = git(["cat-file", "--batch"], {
      buffer: true,
      input: `${batch.join("\n")}\n`,
      maxBuffer: 256 * 1024 * 1024,
    });
    let offset = 0;
    for (const expectedSha of batch) {
      const newline = output.indexOf(0x0a, offset);
      if (newline < 0) throw new Error("git cat-file --batch 输出提前结束");
      const header = output.subarray(offset, newline).toString("utf8");
      const [, type, sizeText] = header.split(" ");
      if (type !== "blob") throw new Error(`对象 ${expectedSha} 不是 blob：${header}`);
      const size = Number(sizeText);
      if (!Number.isSafeInteger(size) || size < 0) {
        throw new Error(`对象 ${expectedSha} 的大小无效：${header}`);
      }
      const contentStart = newline + 1;
      const contentEnd = contentStart + size;
      if (contentEnd > output.length) throw new Error(`对象 ${expectedSha} 内容不完整`);
      result.set(expectedSha, output.subarray(contentStart, contentEnd).toString("utf8"));
      offset = contentEnd + 1;
    }
  }
  return result;
}

function readLocal(filePath) {
  try {
    return fs.readFileSync(path.join(root, filePath), "utf8");
  } catch {
    return null;
  }
}

function splitNull(buffer) {
  return buffer.toString("utf8").split("\0").filter(Boolean);
}

function isCodeFile(filePath) {
  return CODE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function isTestFile(filePath) {
  if (filePath.includes("/__snapshots__/") || filePath.includes("/fixtures/")) return false;
  if (filePath.includes("/__fixtures__/")) return false;
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(filePath) ||
    /(?:^|\/)__tests__\/.+\.(?:[cm]?[jt]sx?)$/.test(filePath)
  );
}

function isSkippedTest(filePath) {
  return SKIPPED_TEST_PREFIXES.some((prefix) => filePath.startsWith(prefix));
}

function isSkippedSource(filePath) {
  if (SKIPPED_FILES.has(filePath)) return true;
  return SKIPPED_SOURCE_PREFIXES.some((prefix) => filePath.startsWith(prefix));
}

function sameTokenShape(first, second) {
  return (
    first.length === second.length &&
    first.every((token, index) => token.kind === second[index]?.kind)
  );
}

function addTranslation(localToken, upstreamToken, exactMap, kindMap) {
  if (!localToken || !upstreamToken || localToken.kind !== upstreamToken.kind) return;
  if (localToken.text === upstreamToken.text) return;
  const from = mapText(upstreamToken.text, upstreamToken.kind);
  const to = mapText(localToken.text, localToken.kind);
  if (!isSafeTranslationPair(from, to)) return;
  addCount(exactMap, from, to);
  addCount(kindMap, `${upstreamToken.kind}\0${from}`, to);
}

function addCount(map, from, to) {
  const counts = map.get(from) ?? new Map();
  counts.set(to, (counts.get(to) ?? 0) + 1);
  map.set(from, counts);
}

function mapText(text, kind) {
  return kind === "jsx" ? normalizeWhitespace(text) : text;
}

function normalizeWhitespace(text) {
  return text.trim().replace(/\s+/g, " ");
}

function isSafeTranslationPair(from, to) {
  if (!from || !to || from === to) return false;
  if (!HAN_RE.test(to) || HAN_RE.test(from)) return false;
  if (!ENGLISH_WORD_RE.test(from)) return false;
  if (from.length < 2 || to.length > 2000) return false;
  if (/^(?:https?:|mailto:|data:|\/|#)/i.test(from.trim())) return false;
  if (/^[A-Z0-9_.:-]+$/.test(from.trim())) return false;
  return true;
}

function desiredText(upstream, local, exactMap, kindMap, sourceValues) {
  const translated = lookupTranslation(
    exactMap,
    kindMap,
    upstream.text,
    upstream.kind,
    sourceValues,
    local.text,
  );
  if (translated && translated !== local.text) return translated;
  if (
    !translated &&
    HAN_RE.test(local.text) &&
    !HAN_RE.test(upstream.text) &&
    !sourceValues.has(local.text) &&
    !sourceValues.has(normalizeWhitespace(local.text))
  ) {
    return upstream.text;
  }
  return local.text;
}

function lookupTranslation(exactMap, kindMap, text, kind, sourceValues, localText) {
  if (!LOCALIZED_TOKEN_KINDS.has(kind)) return null;
  const key = mapText(text, kind);
  const byKind = chooseBest(
    kindMap.get(`${kind}\0${key}`),
    sourceValues,
    localText,
  );
  if (byKind) return byKind;
  const exact = chooseBest(exactMap.get(key), sourceValues, localText);
  if (exact) return exact;
  if (kind !== "jsx") {
    const normalized = chooseBest(
      exactMap.get(normalizeWhitespace(key)),
      sourceValues,
      localText,
    );
    if (normalized) return normalized;
  }
  return null;
}

function chooseBest(counts, sourceValues, localText) {
  if (!counts) return null;
  let candidates = [...counts.entries()];
  const inSource = candidates.filter(
    ([value]) =>
      sourceValues.has(value) || sourceValues.has(normalizeWhitespace(value)),
  );
  if (inSource.length > 0) {
    const keepLocal = localText
      ? inSource.find(
          ([value]) =>
            normalizeWhitespace(value) === normalizeWhitespace(localText),
        )
      : null;
    if (keepLocal) return localText;
    candidates = inSource;
  }
  let best = null;
  let bestCount = 0;
  let ambiguous = false;
  for (const [value, count] of candidates) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
      ambiguous = false;
    } else if (count === bestCount) {
      ambiguous = true;
    }
  }
  return ambiguous ? null : best;
}

function isExpectedTextToken(node, ts) {
  let child = node;
  for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (!ts.isCallExpression(parent)) continue;
    const callee = callName(parent.expression, ts);
    if (!callee) continue;

    const argumentIndex = parent.arguments.indexOf(child);
    if (argumentIndex < 0) continue;

    const matcherStart = MATCHER_ARG_START.get(callee);
    if (matcherStart != null && argumentIndex >= matcherStart) return true;
    if (TEXT_QUERY_RE.test(callee) && argumentIndex === 0) return true;
    if (ROLE_QUERY_RE.test(callee) && argumentIndex === 1) {
      return isNamedProperty(node, parent, ts, "name");
    }
  }
  return false;
}

function callName(expression, ts) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return null;
}

function isNamedProperty(node, call, ts, propertyName) {
  for (let current = node.parent; current && current !== call; current = current.parent) {
    if (
      ts.isPropertyAssignment(current) &&
      ts.isIdentifier(current.name) &&
      current.name.text === propertyName &&
      current.initializer.pos <= node.pos &&
      node.end <= current.initializer.end
    ) {
      return true;
    }
  }
  return false;
}

function encodeToken(token, desired) {
  switch (token.kind) {
    case "string":
      return JSON.stringify(desired);
    case "templateLiteral":
      return `\`${escapeTemplate(desired)}\``;
    case "jsx":
      return encodeJsxText(token.raw, desired);
    case "templateHead":
      return `${token.raw.slice(0, 1)}${escapeTemplate(desired)}${token.raw.slice(-2)}`;
    case "templateMiddle":
      return `${token.raw.slice(0, 1)}${escapeTemplate(desired)}${token.raw.slice(-2)}`;
    case "templateTail":
      return `${token.raw.slice(0, 1)}${escapeTemplate(desired)}${token.raw.slice(-1)}`;
    default:
      return null;
  }
}

function encodeJsxText(raw, desired) {
  const leading = raw.match(/^\s*/)?.[0] ?? "";
  const trailing = raw.match(/\s*$/)?.[0] ?? "";
  return `${leading}${escapeJsxText(desired)}${trailing}`;
}

function escapeJsxText(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("{", "&#123;")
    .replaceAll("}", "&#125;");
}

function escapeTemplate(text) {
  return text.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${");
}

function applyEdits(source, edits) {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let result = source;
  for (const edit of sorted) {
    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  }
  return result;
}
