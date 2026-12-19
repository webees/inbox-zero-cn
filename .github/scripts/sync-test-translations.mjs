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
const PHRASE_MATCHERS = new Set([
  "toContain",
  "toMatch",
  "toThrow",
  "toThrowError",
  "toHaveTextContent",
  "toHaveAccessibleName",
  "toHaveDescription",
  "toHaveErrorMessage",
]);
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
  const trackedCode = new Set(trackedPaths.filter(isCodeFile));
  const packageDirs = collectPackageDirs(trackedPaths);
  const fingerprints = new Map();
  const exactCandidates = new Map();
  const kindCandidates = new Map();
  const templateCandidates = [];
  const currentTextFiles = new Map();
  const dependencyCache = new Map();
  const fileTextCache = new Map();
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
    if (upstreamEntry?.type !== "blob") continue;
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
      addCurrentTextFiles(currentTextFiles, token.text, filePath);
      addCurrentTextFiles(
        currentTextFiles,
        normalizeWhitespace(mapText(token.text, token.kind)),
        filePath,
      );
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
        filePath,
        exactCandidates,
        kindCandidates,
      );
    }
    for (const template of collectTemplateTranslations(
      localSource,
      upstreamSource,
      ts,
    )) {
      templateCandidates.push({ ...template, filePath });
    }
  }

  const translationKeys = new Set([
    ...exactCandidates.keys(),
    ...templateCandidates.flatMap((item) => item.upstreamSegments),
  ]);
  const sortedTranslationKeys = [...translationKeys]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  const changedFiles = [];

  for (const filePath of testPaths) {
    const upstreamEntry = upstreamTree.get(filePath);
    if (upstreamEntry?.type !== "blob") continue;
    const localText = readLocal(filePath);
    const upstreamText = upstreamBlobs.get(upstreamEntry.sha);
    if (localText == null || upstreamText == null) continue;
    if (
      localText === upstreamText &&
      !sortedTranslationKeys.some((key) => localText.includes(key))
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
    const reachable = collectReachableFiles(
      filePath,
      ts,
      trackedCode,
      packageDirs,
      dependencyCache,
      fileTextCache,
    );
    const edits = [];
    for (let index = 0; index < localTokens.length; index += 1) {
      const local = localTokens[index];
      const upstream = upstreamTokens[index];
      const matcher = expectedMatcher(local.node, ts);
      const desired = matcher
        ? desiredText(
            upstream,
            local,
            matcher,
            reachable,
            exactCandidates,
            kindCandidates,
            templateCandidates,
            currentTextFiles,
          )
        : desiredFixtureText(
            upstream,
            local,
            reachable,
            exactCandidates,
            currentTextFiles,
          );
      if (desired === local.text) continue;
      const replacement = encodeToken(local, desired);
      if (!replacement || replacement === local.raw) continue;
      edits.push({ start: local.start, end: local.end, replacement });
    }
    edits.push(
      ...collectRegexEdits(
        localSource,
        upstreamSource,
        ts,
        reachable,
        exactCandidates,
        currentTextFiles,
      ),
    );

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

function addTranslation(
  localToken,
  upstreamToken,
  filePath,
  exactMap,
  kindMap,
) {
  if (!localToken || !upstreamToken || localToken.kind !== upstreamToken.kind) return;
  if (localToken.text === upstreamToken.text) return;
  const from = mapText(upstreamToken.text, upstreamToken.kind);
  const to = mapText(localToken.text, localToken.kind);
  if (!isSafeTranslationPair(from, to)) return;
  addCandidateCount(exactMap, from, to, filePath);
  addCandidateCount(kindMap, `${upstreamToken.kind}\0${from}`, to, filePath);
}

function addCandidateCount(map, from, to, filePath) {
  const outputs = map.get(from) ?? new Map();
  const files = outputs.get(to) ?? new Map();
  files.set(filePath, (files.get(filePath) ?? 0) + 1);
  outputs.set(to, files);
  map.set(from, outputs);
}

function addCurrentTextFiles(map, text, filePath) {
  if (!text) return;
  const files = map.get(text) ?? new Set();
  files.add(filePath);
  map.set(text, files);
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

function desiredText(
  upstream,
  local,
  matcher,
  reachable,
  exactCandidates,
  kindCandidates,
  templateCandidates,
  currentTextFiles,
) {
  const allowPhrase = isPhraseMatcher(matcher);
  const translated =
    lookupTranslationScoped(
      exactCandidates,
      kindCandidates,
      templateCandidates,
      upstream.text,
      upstream.kind,
      reachable,
      currentTextFiles,
      local.text,
      allowPhrase,
    );
  if (translated) return translated;
  if (
    HAN_RE.test(local.text) &&
    !HAN_RE.test(upstream.text) &&
    !isSourceTextInScope(currentTextFiles, local.text, reachable) &&
    !isSourceTextInScope(
      currentTextFiles,
      normalizeWhitespace(local.text),
      reachable,
    )
  ) {
    return upstream.text;
  }
  return local.text;
}

function desiredFixtureText(
  upstream,
  local,
  reachable,
  exactCandidates,
  currentTextFiles,
) {
  const translated = lookupTranslationScoped(
    exactCandidates,
    new Map(),
    [],
    upstream.text,
    upstream.kind,
    reachable,
    currentTextFiles,
    local.text,
    false,
  );
  if (translated) return translated;
  if (
    HAN_RE.test(local.text) &&
    !HAN_RE.test(upstream.text) &&
    !isSourceTextInScope(currentTextFiles, local.text, reachable) &&
    !isSourceTextInScope(
      currentTextFiles,
      normalizeWhitespace(local.text),
      reachable,
    )
  ) {
    return upstream.text;
  }
  return local.text;
}

function lookupTranslationScoped(
  exactCandidates,
  kindCandidates,
  templateCandidates,
  text,
  kind,
  reachable,
  currentTextFiles,
  localText,
  allowPhrase,
) {
  if (!LOCALIZED_TOKEN_KINDS.has(kind)) return null;
  const key = mapText(text, kind);
  const byKind = chooseBestScoped(
    kindCandidates.get(`${kind}\0${key}`),
    reachable,
    currentTextFiles,
    localText,
  );
  if (byKind) return byKind;
  const exact = chooseBestScoped(
    exactCandidates.get(key),
    reachable,
    currentTextFiles,
    localText,
  );
  if (exact) return exact;
  if (kind !== "jsx") {
    const normalized = chooseBestScoped(
      exactCandidates.get(normalizeWhitespace(key)),
      reachable,
      currentTextFiles,
      localText,
    );
    if (normalized) return normalized;
  }
  const templated = lookupTemplateScoped(templateCandidates, text, kind, reachable);
  if (templated) return templated;
  if (allowPhrase) {
    const phrase = lookupPhraseValueScoped(
      exactCandidates,
      text,
      kind,
      reachable,
      currentTextFiles,
    );
    if (phrase) return phrase;
  }
  return null;
}

function lookupPhraseValueScoped(
  exactCandidates,
  text,
  kind,
  reachable,
  currentTextFiles,
) {
  if (!LOCALIZED_TOKEN_KINDS.has(kind)) return null;
  const key = mapText(text, kind);
  if (key.length < 5 || !ENGLISH_WORD_RE.test(key) || key.includes("\n")) return null;
  const keyLower = key.toLowerCase();
  let best = null;
  let bestScore = -1;
  let bestCoverage = -1;
  let ambiguous = false;
  for (const [from, outputs] of exactCandidates) {
    if (from.length < 6) continue;
    const fullMatch = includesPhrase(from, key);
    const partialMatch =
      from.length >= 8 && includesPhrase(key, from);
    if (!fullMatch && !partialMatch) continue;
    const value = chooseBestScoped(
      outputs,
      reachable,
      currentTextFiles,
      null,
    );
    if (!value) continue;
    const score = scopedScore(outputs.get(value), reachable);
    if (score <= 0) continue;
    let candidate = value;
    let coverage = key.length;
    if (!fullMatch) {
      const fromLower = from.toLowerCase();
      const index = keyLower.indexOf(fromLower);
      if (index < 0) continue;
      candidate = `${key.slice(0, index)}${value}${key.slice(index + from.length)}`;
      coverage = from.length;
    }
    if (score > bestScore || (score === bestScore && coverage > bestCoverage)) {
      best = candidate;
      bestScore = score;
      bestCoverage = coverage;
      ambiguous = false;
    } else if (score === bestScore && coverage === bestCoverage && candidate !== best) {
      ambiguous = true;
    }
  }
  return ambiguous ? null : best;
}

function includesPhrase(haystack, needle) {
  if (!needle) return false;
  const escaped = escapeRegExp(needle);
  const boundary = new RegExp(
    `(?<!\\p{L})${escaped}(?!\\p{L})`,
    "iu",
  );
  return boundary.test(haystack);
}

function lookupTemplateScoped(templates, text, kind, reachable) {
  if (kind !== "string" && kind !== "templateLiteral") return null;
  let best = null;
  let bestScore = -1;
  let ambiguous = false;
  for (const template of templates) {
    const depth = reachable.get(template.filePath);
    if (depth === undefined) continue;
    const captures = matchTemplate(template.upstreamSegments, text);
    if (!captures) continue;
    let output = template.localSegments[0];
    for (let index = 0; index < captures.length; index += 1) {
      output += captures[index] + template.localSegments[index + 1];
    }
    if (output === text || !HAN_RE.test(output)) continue;
    const score = depthWeight(depth);
    if (score > bestScore) {
      best = output;
      bestScore = score;
      ambiguous = false;
    } else if (score === bestScore && output !== best) {
      ambiguous = true;
    }
  }
  if (ambiguous) return null;
  return best;
}

function matchTemplate(segments, text) {
  if (!segments.length || segments.every((part) => !part.trim())) return null;
  let pattern = "^";
  for (let index = 0; index < segments.length; index += 1) {
    pattern += escapeRegExp(segments[index]);
    if (index < segments.length - 1) pattern += "([\\s\\S]*?)";
  }
  pattern += "$";
  const match = new RegExp(pattern).exec(text);
  if (!match) return null;
  return match.slice(1);
}

function chooseBestScoped(
  outputs,
  reachable,
  currentTextFiles,
  localText,
) {
  if (!outputs) return null;
  let candidates = [];
  for (const [value, files] of outputs) {
    const score = scopedScore(files, reachable);
    if (score > 0) candidates.push([value, score]);
  }
  if (!candidates.length) return null;
  const inSource = candidates.filter(
    ([value]) =>
      isSourceTextInScope(currentTextFiles, value, reachable) ||
      isSourceTextInScope(
        currentTextFiles,
        normalizeWhitespace(value),
        reachable,
      ),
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
  for (const [value, score] of candidates) {
    if (score > bestCount) {
      best = value;
      bestCount = score;
      ambiguous = false;
    } else if (score === bestCount) {
      ambiguous = true;
    }
  }
  return ambiguous ? null : best;
}

function scopedScore(files, reachable) {
  let total = 0;
  for (const [filePath, count] of files) {
    const depth = reachable.get(filePath);
    if (depth === undefined) continue;
    total += count * depthWeight(depth);
  }
  return total;
}

function depthWeight(depth) {
  return Math.max(1, Math.floor(1_000_000 / (depth + 1)));
}

function isSourceTextInScope(currentTextFiles, text, reachable) {
  const files = currentTextFiles.get(text);
  if (!files) return false;
  for (const filePath of files) {
    if (reachable.has(filePath)) return true;
  }
  return false;
}

function expectedMatcher(node, ts) {
  let child = node;
  for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (!ts.isCallExpression(parent)) continue;
    const callee = callName(parent.expression, ts);
    if (!callee) continue;

    const argumentIndex = parent.arguments.indexOf(child);
    if (argumentIndex < 0) continue;

    const matcherStart = MATCHER_ARG_START.get(callee);
    if (matcherStart != null && argumentIndex >= matcherStart) return callee;
    if (TEXT_QUERY_RE.test(callee) && argumentIndex === 0) return "textQuery";
    if (ROLE_QUERY_RE.test(callee) && argumentIndex === 1) {
      return isNamedProperty(node, parent, ts, "name") ? "roleQuery" : null;
    }
  }
  return null;
}

function isPhraseMatcher(matcher) {
  return PHRASE_MATCHERS.has(matcher) || matcher === "textQuery" || matcher === "roleQuery";
}

function collectPackageDirs(trackedPaths) {
  const dirs = new Map();
  for (const filePath of trackedPaths) {
    if (!filePath.endsWith("package.json")) continue;
    const text = readLocal(filePath);
    if (!text) continue;
    try {
      const name = JSON.parse(text).name;
      if (typeof name === "string" && name) {
        dirs.set(name, path.posix.dirname(filePath));
      }
    } catch {
      // 非法 package.json 不参与模块解析。
    }
  }
  return dirs;
}

function collectReachableFiles(
  testPath,
  ts,
  trackedCode,
  packageDirs,
  dependencyCache,
  fileTextCache,
) {
  const reachable = new Map([[testPath, 0]]);
  const queue = [testPath];
  for (const filePath of queue) {
    const depth = reachable.get(filePath);
    if (depth >= 30) continue;
    let dependencies = dependencyCache.get(filePath);
    if (!dependencies) {
      let text = fileTextCache.get(filePath);
      if (text === undefined) {
        text = readLocal(filePath) ?? "";
        fileTextCache.set(filePath, text);
      }
      if (!text) {
        dependencies = [];
      } else {
        const source = parseSource(ts, filePath, text);
        dependencies = [];
        for (const specifier of collectImportSpecifiers(source, ts)) {
          const resolved = resolveImportSpecifier(
            specifier,
            filePath,
            trackedCode,
            packageDirs,
          );
          if (resolved) dependencies.push(resolved);
        }
      }
      dependencyCache.set(filePath, dependencies);
    }
    for (const dependency of dependencies) {
      if (reachable.has(dependency)) continue;
      reachable.set(dependency, depth + 1);
      queue.push(dependency);
    }
  }
  return reachable;
}

function collectImportSpecifiers(sourceFile, ts) {
  const specifiers = [];
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isImportTypeNode(node)) {
      specifiers.push(...collectLiteralTypeSpecifiers(node.argument, ts));
    } else if (
      ts.isCallExpression(node) &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0]) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          (node.expression.text === "require" || node.expression.text === "import")))
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...new Set(specifiers)];
}

function collectLiteralTypeSpecifiers(node, ts) {
  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
    return [node.literal.text];
  }
  return [];
}

function resolveImportSpecifier(specifier, fromFile, trackedCode, packageDirs) {
  const candidates = [];
  if (specifier.startsWith(".")) {
    candidates.push(
      path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier)),
    );
  } else if (specifier.startsWith("@/")) {
    const rest = specifier.slice(2);
    if (fromFile.startsWith("apps/web/")) candidates.push(`apps/web/${rest}`);
    candidates.push(`apps/web/${rest}`, `apps/desktop/${rest}`, `apps/desktop/src/${rest}`);
  } else {
    for (const [name, dir] of packageDirs) {
      if (specifier === name) {
        candidates.push(dir);
      } else if (specifier.startsWith(`${name}/`)) {
        candidates.push(path.posix.join(dir, specifier.slice(name.length + 1)));
      }
    }
  }
  for (const base of candidates) {
    const resolved = resolveFileCandidate(base, trackedCode);
    if (resolved) return resolved;
  }
  return null;
}

function resolveFileCandidate(base, trackedCode) {
  const extension = path.posix.extname(base);
  if (CODE_EXTENSIONS.has(extension) && trackedCode.has(base)) return base;
  const variants = [];
  if (extension && !CODE_EXTENSIONS.has(extension)) {
    for (const ext of CODE_EXTENSIONS) variants.push(`${base}${ext}`);
  } else if (!extension) {
    for (const ext of CODE_EXTENSIONS) variants.push(`${base}${ext}`);
  } else if (extension === ".js" || extension === ".jsx" || extension === ".mjs" || extension === ".cjs") {
    const stem = base.slice(0, -extension.length);
    for (const ext of CODE_EXTENSIONS) variants.push(`${stem}${ext}`);
  }
  for (const ext of CODE_EXTENSIONS) variants.push(`${base}/index${ext}`);
  return variants.find((candidate) => trackedCode.has(candidate)) ?? null;
}

function collectTemplateTranslations(localSource, upstreamSource, ts) {
  const local = collectTemplateExpressions(localSource, ts);
  const upstream = collectTemplateExpressions(upstreamSource, ts);
  if (local.length !== upstream.length) return [];
  const result = [];
  for (let index = 0; index < local.length; index += 1) {
    const localSegments = local[index];
    const upstreamSegments = upstream[index];
    if (localSegments.length !== upstreamSegments.length) continue;
    if (
      localSegments.every((segment, part) => segment === upstreamSegments[part]) ||
      !localSegments.some((segment) => HAN_RE.test(segment))
    ) {
      continue;
    }
    if (upstreamSegments.every((segment) => !segment.trim())) continue;
    result.push({ upstreamSegments, localSegments });
  }
  return result;
}

function collectTemplateExpressions(sourceFile, ts) {
  const result = [];
  const visit = (node) => {
    if (ts.isTemplateExpression(node)) {
      result.push([
        node.head.text,
        ...node.templateSpans.map((span) => span.literal.text),
      ]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return result;
}

function collectRegexEdits(
  localSource,
  upstreamSource,
  ts,
  reachable,
  exactCandidates,
  currentTextFiles,
) {
  const localRegexes = collectRegexNodes(localSource, ts);
  const upstreamRegexes = collectRegexNodes(upstreamSource, ts);
  if (localRegexes.length !== upstreamRegexes.length) return [];
  const edits = [];
  for (let index = 0; index < localRegexes.length; index += 1) {
    const localNode = localRegexes[index];
    const matcher = expectedMatcher(localNode, ts);
    if (!matcher || !isPhraseMatcher(matcher)) continue;
    const localPattern = parseRegexLiteral(localNode.text);
    const upstreamPattern = parseRegexLiteral(upstreamRegexes[index].text);
    if (!localPattern || !upstreamPattern) continue;
    if (HAN_RE.test(localPattern.body)) {
      const sourceHasPattern = [...currentTextFiles.keys()].some(
        (value) => value.includes(localPattern.body),
      );
      if (!sourceHasPattern) {
        edits.push({
          start: localNode.getStart(localSource),
          end: localNode.getEnd(),
          replacement: upstreamRegexes[index].text,
        });
      }
      continue;
    }
    if (!/^[\p{L}\p{N} .,!?':_-]+$/u.test(localPattern.body)) continue;
    const translated = lookupPhraseValueScoped(
      exactCandidates,
      localPattern.body,
      "string",
      reachable,
      currentTextFiles,
    );
    if (!translated) continue;
    const flags = localPattern.flags;
    edits.push({
      start: localNode.getStart(localSource),
      end: localNode.getEnd(),
      replacement: `/${escapeRegExp(translated).replace(/\//g, "\\/")}/${flags}`,
    });
  }
  return edits;
}

function collectRegexNodes(sourceFile, ts) {
  const result = [];
  const visit = (node) => {
    if (ts.isRegularExpressionLiteral(node)) result.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return result;
}

function parseRegexLiteral(raw) {
  const end = raw.lastIndexOf("/");
  if (!raw.startsWith("/") || end <= 0) return null;
  return { body: raw.slice(1, end), flags: raw.slice(end + 1) };
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
