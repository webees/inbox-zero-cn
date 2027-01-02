#!/usr/bin/env node
// Markdown/MDX 文本块级增量汉化。
//
// 数据流：
//   上游基线文档（英文） + 当前本地文档（中文） + 最新上游文档（英文）
//   -> AST 文本块三方迁移
//   -> 命中缓存直接复用
//   -> 未命中的文本块写入 pending，交给模型按最小批次翻译
//   -> 校验结构后回填，并更新缓存
//
// 本脚本只改写 Markdown/MDX 解析器确认的 text 节点，不发送整文件、代码块、
// 已有译文或缓存。模型输出不完整时，已完成的块仍保留在缓存中。

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import {
  collectHtmlNodes,
  collectMarkdownBlocks,
  hasCjk,
  isDocumentationPath,
  loadMarkdownToolkit,
  markdownFrontmatter,
  markdownLinkTargets,
  markdownPunctuationRegressions,
  markdownStructure,
  normalizeMarkdownPunctuationFormat,
  normalizeText,
  parseMarkdown,
  replaceTextParts,
} from "./lib/markdown.mjs";

const RULE_VERSION = "docs-blocks-v2";
const CACHE_PATH = ".github/i18n-doc-cache.jsonl";
const PENDING_PATH = ".github/i18n-doc-pending.json";
const VALIDATION_PATH = ".github/i18n-validation.json";
const PROTECTED_PREFIXES = [
  ".github/",
  ".claude/",
  ".codex/",
  ".cursor/",
  ".next/",
  "node_modules/",
];

function hashJson(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function runGit(args, options = {}) {
  const result = spawnSync("git", args, {
    cwd: options.cwd ?? process.cwd(),
    encoding: options.encoding ?? "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} 失败：${(result.stderr || result.stdout || "").trim()}`,
    );
  }
  return result.stdout;
}

function gitShow(root, sha, filePath) {
  return runGit(["show", `${sha}:${filePath}`], { cwd: root });
}

function listDocumentPaths(root, sha) {
  const output = runGit(
    ["ls-tree", "-r", "-z", "--name-only", sha],
    { cwd: root },
  );
  return output
    .split("\0")
    .filter((item) => item && isManagedDocument(item))
    .sort();
}

function isManagedDocument(filePath) {
  if (!isDocumentationPath(filePath)) return false;
  if (PROTECTED_PREFIXES.some((prefix) => filePath.startsWith(prefix))) {
    return false;
  }
  if (
    filePath === "CLAUDE.md" ||
    filePath.endsWith("/CLAUDE.md") ||
    filePath === "AGENTS.md" ||
    filePath.endsWith("/AGENTS.md") ||
    /^CLA(?:\.md)?$/u.test(filePath)
  ) {
    return false;
  }
  return true;
}

function parseDiffEntries(root, base, upstream) {
  const output = runGit(
    [
      "diff",
      "--name-status",
      "-z",
      "-M",
      base,
      upstream,
      "--",
      "*.md",
      "*.mdx",
    ],
    { cwd: root },
  );
  const tokens = output.split("\0").filter(Boolean);
  const entries = [];
  for (let index = 0; index < tokens.length; ) {
    const status = tokens[index++];
    if (status.startsWith("R") || status.startsWith("C")) {
      const from = tokens[index++];
      const to = tokens[index++];
      if (isManagedDocument(from) || isManagedDocument(to)) {
        entries.push({ status: status[0], from, to });
      }
    } else {
      const filePath = tokens[index++];
      if (isManagedDocument(filePath)) {
        entries.push({ status: status[0], path: filePath });
      }
    }
  }
  return entries;
}

function readCache(root) {
  const fullPath = path.join(root, CACHE_PATH);
  if (!fs.existsSync(fullPath)) return new Map();
  const entries = new Map();
  for (const line of fs.readFileSync(fullPath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      throw new Error(`缓存包含非法 JSON：${path.relative(root, fullPath)}`);
    }
    if (
      record.ruleVersion !== RULE_VERSION ||
      typeof record.sourceHash !== "string" ||
      typeof record.contextHash !== "string" ||
      !Array.isArray(record.translationParts) ||
      !["translated", "unchanged"].includes(record.decision)
    ) {
      continue;
    }
    entries.set(cacheKey(record.sourceHash, record.contextHash), record);
  }
  return entries;
}

function cacheKey(sourceHash, contextHash) {
  return `${sourceHash}\0${contextHash}`;
}

function translationKey(record) {
  return `${record.decision}\0${JSON.stringify(record.translationParts)}`;
}

function upsertCache(cache, block, translationParts, decision) {
  const sourceParts = block.parts ?? block.sourceParts ?? [];
  const normalizedParts = translationParts;
  const record = {
    ruleVersion: RULE_VERSION,
    sourceHash: block.sourceHash,
    candidateHash:
      block.candidateHash ??
      hashJson({
        sourceHash: block.sourceHash,
        template: block.template ?? "",
      }),
    contextHash: block.contextHash,
    translationHash: hashJson({ decision, parts: normalizedParts }),
    sourcePartsLength: sourceParts.length,
    decision,
    translationParts: normalizedParts,
  };
  const key = cacheKey(block.sourceHash, block.contextHash);
  const existing = cache.get(key);
  if (existing && translationKey(existing) === translationKey(record)) {
    return false;
  }
  cache.set(key, record);
  return true;
}

function buildSourceCacheIndex(cache) {
  const bySource = new Map();
  for (const record of cache.values()) {
    const list = bySource.get(record.sourceHash);
    if (list) list.push(record);
    else bySource.set(record.sourceHash, [record]);
  }
  return bySource;
}

function deleteCacheEntry(cache, sourceIndex, record) {
  const key = cacheKey(record.sourceHash, record.contextHash);
  cache.delete(key);
  const records = sourceIndex.get(record.sourceHash);
  if (!records) return;
  const remaining = records.filter((item) => item !== record);
  if (remaining.length === 0) sourceIndex.delete(record.sourceHash);
  else sourceIndex.set(record.sourceHash, remaining);
}

function writeCache(root, cache) {
  const records = [...cache.values()].sort(
    (a, b) =>
      a.sourceHash.localeCompare(b.sourceHash) ||
      a.contextHash.localeCompare(b.contextHash),
  );
  const output =
    records.map((record) => JSON.stringify(record)).join("\n") +
    (records.length > 0 ? "\n" : "");
  const fullPath = path.join(root, CACHE_PATH);
  const existing = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, "utf8") : "";
  if (output === existing) return false;
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, output);
  return true;
}

function findReusableTranslation(cache, sourceIndex, block) {
  const exact =
    cache.get(cacheKey(block.sourceHash, block.contextHash)) ?? null;
  const variants = sourceIndex.get(block.sourceHash) ?? [];
  if (variants.length === 0) return null;
  const keys = new Set(variants.map(translationKey));
  if (
    keys.size === 1 &&
    variants[0].translationParts.length === block.parts.length
  ) {
    return variants[0];
  }
  if (exact && exact.translationParts.length === block.parts.length) {
    return exact;
  }
  return (
    variants.find(
      (record) =>
        record.contextHash === block.contextHash &&
        record.translationParts.length === block.parts.length,
    ) ?? null
  );
}

function containsSecret(value) {
  const candidates = [
    process.env.AI_API_KEY,
    process.env.GITHUB_TOKEN,
    process.env.GH_TOKEN,
    process.env.OPENAI_API_KEY,
  ].filter((item) => typeof item === "string" && item.length >= 12);
  if (candidates.some((secret) => value.includes(secret))) return true;
  return (
    /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/u.test(
      value,
    ) ||
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u.test(value)
  );
}

function containsMachineText(value) {
  if (value.includes("@@I18N_KEEP_")) return true;
  if (/data:(?:image|application|audio|video)\/[^;\s]+;base64,/iu.test(value)) {
    return true;
  }
  if (
    /(?:^|[\s"'(])([A-Za-z0-9+/]{160,}={0,2})(?=$|[\s"')])/u.test(value)
  ) {
    return true;
  }
  return (
    /(?:^|\n)\s*\d{4}-\d{2}-\d{2}[T ][0-9:.+-]+(?:Z|[+-]\d{2}:?\d{2})?\s+(?:TRACE|DEBUG|INFO|WARN|ERROR|FATAL)\b/u.test(
      value,
    ) ||
    /(?:^|\n)\s+at\s+[^\n]+\([^)\n]+:\d+:\d+\)/u.test(value)
  );
}

const PROTECTED_TOKEN_RE =
  /(?:https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'*+,;=%]+(?<![.,;:!?])|mailto:[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+(?<![.,;:!?])|www\.[A-Za-z0-9\-._~:/?#[\]@!$&'*+,;=%]+(?<![.,;:!?])|(?:\$\{?[A-Z][A-Z0-9_]*\}?|%[A-Z_]+%)|\b--[a-z][a-z0-9-]*(?:=[^\s]+)?|\b(?:pnpm|npm|npx|node|git|docker|gh|curl|wget|kubectl|helm|make|bash|sh)\b|\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\b[a-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b|\b[a-z]+[A-Z][A-Za-z0-9]*\b|#[\w-]+|\b(?:@?[\w.-]+\/)+[\w.-]+\b|\b[\w-]+\.(?:tsx?|mjs|cjs|jsx?|json|ya?ml|mdx?|sh|env|sql|prisma|toml|lock)\b)/gu;

function protectedMarker(index) {
  return `@@I18N_KEEP_${index}@@`;
}

function maskProtectedText(value) {
  const tokens = [];
  let masked = value.replace(PROTECTED_TOKEN_RE, (token) => {
    const index = tokens.length;
    tokens.push(token);
    return protectedMarker(index);
  });
  if (/[a-z_]/u.test(masked)) {
    masked = masked.replace(/\b[A-Z][A-Z0-9]*\b/gu, (token) => {
      const index = tokens.length;
      tokens.push(token);
      return protectedMarker(index);
    });
  }
  return { masked, tokens };
}

function maskProtectedParts(parts) {
  const tokenLists = [];
  const maskedParts = parts.map((part) => {
    const masked = maskProtectedText(part);
    tokenLists.push(masked.tokens);
    return masked.masked;
  });
  return { maskedParts, tokenLists };
}

function preserveBoundaryWhitespace(sourcePart, value) {
  if (sourcePart.trim().length === 0) return sourcePart;
  const leadingWhitespace = sourcePart.match(/^\s*/u)?.[0] ?? "";
  const trailingWhitespace = sourcePart.match(/\s*$/u)?.[0] ?? "";
  return `${leadingWhitespace}${value.trim()}${trailingWhitespace}`;
}

function preservePartWhitespace(sourceParts, translatedParts) {
  if (sourceParts.length !== translatedParts.length) return null;
  if (!translatedParts.every((part) => typeof part === "string")) return null;
  return sourceParts.map((sourcePart, index) =>
    preserveBoundaryWhitespace(sourcePart, translatedParts[index]),
  );
}

function trimPartWhitespace(sourceParts, translatedParts) {
  if (sourceParts.length !== translatedParts.length) return null;
  if (!translatedParts.every((part) => typeof part === "string")) return null;
  return sourceParts.map((sourcePart, index) =>
    sourcePart.trim().length === 0 ? sourcePart : translatedParts[index].trim(),
  );
}

function alignPartWhitespace(sourceParts, translatedParts) {
  if (sourceParts.length !== translatedParts.length) return null;
  if (!translatedParts.every((part) => typeof part === "string")) return null;
  return sourceParts.map((sourcePart, index) => {
    if (sourcePart.trim().length === 0) return sourcePart;
    const translatedPart = translatedParts[index];
    const leading = /^\s/u.test(translatedPart)
      ? (sourcePart.match(/^\s*/u)?.[0] ?? "")
      : "";
    const trailing = /\s$/u.test(translatedPart)
      ? (sourcePart.match(/\s*$/u)?.[0] ?? "")
      : "";
    return `${leading}${translatedPart.trim()}${trailing}`;
  });
}

function translationPartVariants(sourceParts, translatedParts) {
  const trimmed = trimPartWhitespace(sourceParts, translatedParts);
  const preserved = preservePartWhitespace(sourceParts, translatedParts);
  if (!trimmed || !preserved) return [];
  return JSON.stringify(trimmed) === JSON.stringify(preserved)
    ? [trimmed]
    : [trimmed, preserved];
}

function restoreProtectedParts(sourceParts, translatedParts) {
  if (sourceParts.length !== translatedParts.length) return null;
  const restored = [];
  for (let index = 0; index < sourceParts.length; index += 1) {
    const { masked, tokens } = maskProtectedText(sourceParts[index]);
    const expectedMarkers = [...masked.matchAll(/@@I18N_KEEP_(\d+)@@/gu)].map(
      (match) => match[1],
    );
    const actualMarkers = [
      ...translatedParts[index].matchAll(/@@I18N_KEEP_(\d+)@@/gu),
    ].map((match) => match[1]);
    if (
      expectedMarkers.length !== actualMarkers.length ||
      expectedMarkers.some(
        (marker, markerIndex) => marker !== actualMarkers[markerIndex],
      )
    ) {
      return null;
    }
    let value = translatedParts[index];
    for (let markerIndex = 0; markerIndex < tokens.length; markerIndex += 1) {
      value = value.replace(
        protectedMarker(markerIndex),
        () => tokens[markerIndex],
      );
    }
    const sourceNumbers = sourceParts[index].match(/\d+(?:[.,]\d+)*/gu) ?? [];
    const actualNumbers = value.match(/\d+(?:[.,]\d+)*/gu) ?? [];
    const sortedSourceNumbers = [...sourceNumbers].sort();
    const sortedActualNumbers = [...actualNumbers].sort();
    if (
      sourceNumbers.length !== actualNumbers.length ||
      sortedSourceNumbers.some(
        (number, numberIndex) =>
          number !== sortedActualNumbers[numberIndex],
      )
    ) {
      return null;
    }
    restored.push(value);
  }
  return restored;
}

function hasUnmaskedEnglishProse(parts) {
  const { maskedParts } = maskProtectedParts(parts);
  return maskedParts.some((part) => {
    const value = part
      .replace(/@@I18N_KEEP_\d+@@/gu, " ")
      .replace(/[^A-Za-z]+/gu, " ");
    return /\b[a-z]{2,}\b/u.test(value);
  });
}

function partsEquivalent(a, b) {
  return (
    a.length === b.length &&
    a.every((part, index) => normalizeText(part) === normalizeText(b[index]))
  );
}

function bootstrapCacheFromWorkingTree(root, toolkit, base, localFiles, cache) {
  let changed = false;
  let structureMismatch = 0;
  let translatedBlocks = 0;
  for (const filePath of listDocumentPaths(root, base)) {
    if (!localFiles.has(filePath)) continue;
    const localSource = localFiles.get(filePath);
    const baseSource = gitShow(root, base, filePath);
    if (localSource === baseSource) continue;
    const baseParsed = collectMarkdownBlocks(toolkit, baseSource, filePath);
    let localParsed;
    try {
      localParsed = collectMarkdownBlocks(
        toolkit,
        normalizeMarkdownPunctuationFormat(toolkit, localSource, filePath),
        filePath,
      );
    } catch {
      structureMismatch += 1;
      continue;
    }
    if (markdownStructure(baseParsed.tree) !== markdownStructure(localParsed.tree)) {
      structureMismatch += 1;
    }
    const similar = (left, right) =>
      left.kind === right.kind &&
      left.structureHash === right.structureHash &&
      left.textNodes.length === right.textNodes.length;
    const cachePair = (sourceBlock, localBlock) => {
      if (
        sourceBlock.candidate &&
        localBlock.candidate &&
        !partsEquivalent(sourceBlock.parts, localBlock.parts)
      ) {
        const translated = localBlock.parts.join(" ");
        if (
          hasCjk(translated) &&
          !containsSecret(sourceBlock.parts.join("\n")) &&
          !containsMachineText(sourceBlock.parts.join("\n")) &&
          validateSingleTranslation(
            toolkit,
            baseSource,
            sourceBlock,
            localBlock.parts,
          ) &&
          upsertCache(cache, sourceBlock, localBlock.parts, "translated")
        ) {
          changed = true;
        }
        translatedBlocks += 1;
      }
    };

    if (baseParsed.blocks.length === localParsed.blocks.length) {
      for (let index = 0; index < baseParsed.blocks.length; index += 1) {
        const sourceBlock = baseParsed.blocks[index];
        const localBlock = localParsed.blocks[index];
        if (similar(sourceBlock, localBlock)) {
          cachePair(sourceBlock, localBlock);
        }
      }
    } else {
      let baseIndex = 0;
      let localIndex = 0;
      while (
        baseIndex < baseParsed.blocks.length &&
        localIndex < localParsed.blocks.length
      ) {
        const sourceBlock = baseParsed.blocks[baseIndex];
        const localBlock = localParsed.blocks[localIndex];
        if (similar(sourceBlock, localBlock)) {
          cachePair(sourceBlock, localBlock);
          baseIndex += 1;
          localIndex += 1;
          continue;
        }
        let found = false;
        for (
          let lookahead = localIndex + 1;
          lookahead < Math.min(localParsed.blocks.length, localIndex + 6);
          lookahead += 1
        ) {
          if (similar(sourceBlock, localParsed.blocks[lookahead])) {
            localIndex = lookahead;
            found = true;
            break;
          }
        }
        if (found) continue;
        for (
          let lookahead = baseIndex + 1;
          lookahead < Math.min(baseParsed.blocks.length, baseIndex + 6);
          lookahead += 1
        ) {
          if (similar(baseParsed.blocks[lookahead], localBlock)) {
            baseIndex = lookahead;
            found = true;
            break;
          }
        }
        if (!found) {
          baseIndex += 1;
          localIndex += 1;
        }
      }
    }
  }
  return {
    changed,
    structureMismatch,
    translatedBlocks,
  };
}

function markdownFilesInWorkingTree(root, paths = null) {
  const files = new Map();
  for (const filePath of listDocumentPaths(root, "HEAD")) {
    if (paths && !paths.has(filePath)) continue;
    const fullPath = path.join(root, filePath);
    if (!fs.existsSync(fullPath)) continue;
    files.set(filePath, fs.readFileSync(fullPath, "utf8"));
  }
  return files;
}

function validateSingleTranslation(toolkit, source, block, translatedParts) {
  if (translatedParts.length !== block.textNodes.length) return false;
  if (
    translatedParts.some(
      (part, index) =>
        /[\r\n]/u.test(part) && !/[\r\n]/u.test(block.parts[index]),
    )
  ) {
    return false;
  }
  if (containsSecret(translatedParts.join("\n"))) return false;
  if (containsMachineText(translatedParts.join("\n"))) return false;
  const candidate = normalizeMarkdownPunctuationFormat(
    toolkit,
    replaceTextParts(source, block.textNodes, translatedParts),
    block.filePath,
  );
  try {
    const beforeTree = parseMarkdown(toolkit, source, block.filePath);
    const afterTree = parseMarkdown(toolkit, candidate, block.filePath);
    return (
      markdownStructure(beforeTree) === markdownStructure(afterTree) &&
      JSON.stringify(markdownLinkTargets(beforeTree)) ===
        JSON.stringify(markdownLinkTargets(afterTree))
    );
  } catch {
    return false;
  }
}

function materializeDocument(
  toolkit,
  source,
  filePath,
  cache,
  sourceIndex,
  rejected,
  inheritedHtml = [],
) {
  const parsed = collectMarkdownBlocks(toolkit, source, filePath);
  const replacements = [];
  const unresolved = [];
  let eligibleBlocks = 0;
  let eligibleSourceChars = 0;
  let reusedBlocks = 0;
  for (const block of parsed.blocks) {
    if (!block.candidate) continue;
    if (hasCjk(block.parts.join(" "))) continue;
    if (
      containsSecret(block.parts.join("\n")) ||
      containsMachineText(block.parts.join("\n"))
    ) {
      rejected.push({
        id: block.id,
        sourceHash: block.sourceHash,
        path: filePath,
        error: containsSecret(block.parts.join("\n"))
          ? "secret_like_content"
          : "machine_content",
      });
      unresolved.push({ block, state: "needs_review" });
      continue;
    }
    eligibleBlocks += 1;
    eligibleSourceChars += block.parts.join("").length;
    const reused = findReusableTranslation(cache, sourceIndex, block);
    if (!reused) {
      unresolved.push({ block, state: "waiting_translation" });
      continue;
    }
    if (reused.decision === "unchanged") {
      if (
        partsEquivalent(block.parts, reused.translationParts) &&
        !hasUnmaskedEnglishProse(block.parts)
      ) {
        reusedBlocks += 1;
        continue;
      }
      deleteCacheEntry(cache, sourceIndex, reused);
      unresolved.push({ block, state: "waiting_translation" });
      continue;
    }
    const partVariants = translationPartVariants(
      block.parts,
      reused.translationParts,
    );
    const alignedParts = alignPartWhitespace(
      block.parts,
      reused.translationParts,
    );
    if (alignedParts) {
      partVariants.unshift(alignedParts);
    }
    const translatedParts =
      partVariants.find(
        (parts) =>
          hasCjk(parts.join(" ")) &&
          validateSingleTranslation(toolkit, source, block, parts),
      ) ?? null;
    if (
      !translatedParts
    ) {
      deleteCacheEntry(cache, sourceIndex, reused);
      rejected.push({
        id: block.id,
        sourceHash: block.sourceHash,
        path: filePath,
        error: "invalid_cached_translation",
      });
      unresolved.push({ block, state: "waiting_translation" });
      continue;
    }
    reused.translationParts = translatedParts;
    reusedBlocks += 1;
    replacements.push({
      textNodes: block.textNodes,
      translatedParts,
      block,
      cacheRecord: reused,
    });
  }

  const applyReplacementList = (items) => {
    const patches = [];
    for (const item of items) {
      for (let index = 0; index < item.textNodes.length; index += 1) {
        patches.push({
          start: item.textNodes[index].start,
          end: item.textNodes[index].end,
          value: item.translatedParts[index],
        });
      }
    }
    patches.push(...inheritedHtml);
    patches.sort((a, b) => b.start - a.start);
    let output = source;
    for (const patch of patches) {
      output =
        output.slice(0, patch.start) + patch.value + output.slice(patch.end);
    }
    return normalizeMarkdownPunctuationFormat(
      toolkit,
      output,
      filePath,
    ).replace(/\n+$/u, "\n");
  };

  let validReplacements = replacements;
  let output = applyReplacementList(validReplacements);
  const originalStructure = markdownStructure(parsed.tree);
  if (
    validReplacements.length > 0 &&
    markdownStructure(parseMarkdown(toolkit, output, filePath)) !==
      originalStructure
  ) {
    const individuallyValid = [];
    for (const replacement of validReplacements) {
      const candidate = applyReplacementList([replacement]);
      const valid =
        markdownStructure(parseMarkdown(toolkit, candidate, filePath)) ===
        originalStructure;
      if (valid) {
        individuallyValid.push(replacement);
      } else {
        deleteCacheEntry(cache, sourceIndex, replacement.cacheRecord);
        rejected.push({
          id: replacement.block.id,
          sourceHash: replacement.block.sourceHash,
          path: filePath,
          error: "combined_markdown_structure_changed",
        });
        unresolved.push({
          block: replacement.block,
          state: "waiting_translation",
        });
      }
    }
    validReplacements = individuallyValid;
    output = applyReplacementList(validReplacements);
    while (
      validReplacements.length > 0 &&
      markdownStructure(parseMarkdown(toolkit, output, filePath)) !==
        originalStructure
    ) {
      const dropped = validReplacements.at(-1);
      validReplacements = validReplacements.slice(0, -1);
      deleteCacheEntry(cache, sourceIndex, dropped.cacheRecord);
      rejected.push({
        id: dropped.block.id,
        sourceHash: dropped.block.sourceHash,
        path: filePath,
        error: "combined_markdown_structure_changed",
      });
      unresolved.push({
        block: dropped.block,
        state: "waiting_translation",
      });
      output = applyReplacementList(validReplacements);
    }
  }
  markdownStructure(parseMarkdown(toolkit, output, filePath));
  return {
    output,
    blocks: parsed.blocks,
    unresolved,
    eligibleBlocks,
    eligibleSourceChars,
    reusedBlocks,
  };
}

function inheritedHtmlForDocument(
  toolkit,
  root,
  base,
  upstream,
  basePath,
  targetPath,
  localSource,
) {
  let baseSource;
  try {
    baseSource = gitShow(root, base, basePath);
  } catch {
    return [];
  }
  const targetSource = gitShow(root, upstream, targetPath);
  const baseParsed = collectMarkdownBlocks(toolkit, baseSource, basePath);
  const localParsed = collectMarkdownBlocks(toolkit, localSource, targetPath);
  const targetParsed = collectMarkdownBlocks(toolkit, targetSource, targetPath);
  const baseHtml = collectHtmlNodes(baseParsed.tree);
  const localHtml = collectHtmlNodes(localParsed.tree);
  const targetHtml = collectHtmlNodes(targetParsed.tree);
  const localBySkeleton = new Map();
  for (const item of localHtml) {
    const key = JSON.stringify(item.skeleton);
    if (!localBySkeleton.has(key)) localBySkeleton.set(key, []);
    localBySkeleton.get(key).push(item);
  }
  const baseSequenceBySkeleton = new Map();
  const replacements = [];
  for (let index = 0; index < targetHtml.length && index < baseHtml.length; index += 1) {
    const baseItem = baseHtml[index];
    const targetItem = targetHtml[index];
    const key = JSON.stringify(baseItem.skeleton);
    const sequence = baseSequenceBySkeleton.get(key) ?? 0;
    baseSequenceBySkeleton.set(key, sequence + 1);
    if (
      key !== JSON.stringify(targetItem.skeleton) ||
      baseItem.value !== targetItem.value
    ) {
      continue;
    }
    const localItem = localBySkeleton.get(key)?.[sequence];
    if (localItem && localItem.value !== targetItem.value) {
      replacements.push({
        start: targetItem.start,
        end: targetItem.end,
        value: localItem.value,
      });
    }
  }
  return replacements;
}

function normalizeOccurrence(pathValue, index) {
  return `${pathValue}\0${index}`;
}

function buildPending(pendingById) {
  return [...pendingById.values()].sort(
    (a, b) =>
      (a.occurrences[0]?.path ?? "").localeCompare(
        b.occurrences[0]?.path ?? "",
      ) ||
      (a.occurrences[0]?.index ?? 0) - (b.occurrences[0]?.index ?? 0) ||
      a.id.localeCompare(b.id),
  );
}

function loadPending(root) {
  const fullPath = path.join(root, PENDING_PATH);
  if (!fs.existsSync(fullPath)) {
    return {
      ruleVersion: RULE_VERSION,
      upstreamSha: null,
      sourceMainSha: null,
      noProgressCalls: 0,
      blocks: [],
    };
  }
  const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8"));
  if (parsed.ruleVersion !== RULE_VERSION || !Array.isArray(parsed.blocks)) {
    return {
      ruleVersion: RULE_VERSION,
      upstreamSha: null,
      noProgressCalls: 0,
      blocks: [],
    };
  }
  return parsed;
}

function writePending(root, pending) {
  const fullPath = path.join(root, PENDING_PATH);
  const output = `${JSON.stringify(pending, null, 2)}\n`;
  const existing = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, "utf8") : "";
  if (output === existing) return false;
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, output);
  return true;
}

function mergePendingState(root, upstreamSha, sourceMainSha, entries) {
  const previous = loadPending(root);
  const previousById = new Map(
    previous.blocks.map((block) => [block.id, block]),
  );
  const grouped = new Map();
  for (const entry of entries) {
    const block = entry.block;
    const existing = grouped.get(block.id);
    const needsReview = entry.state === "needs_review";
    const occurrence = {
      path: entry.path,
      index: block.index,
      sourceHash: block.sourceHash,
      contextHash: block.contextHash,
    };
    if (existing) {
      if (needsReview) existing.sourceParts = [];
      if (
        !existing.occurrences.some(
          (item) =>
            normalizeOccurrence(item.path, item.index) ===
            normalizeOccurrence(occurrence.path, occurrence.index),
        )
      ) {
        existing.occurrences.push(occurrence);
      }
      if (entry.state === "needs_review") existing.state = "needs_review";
      if (entry.error) existing.lastError = entry.error;
      continue;
    }
    const old = previousById.get(block.id);
    const state =
      entry.state === "needs_review" || old?.state === "needs_review"
        ? "needs_review"
        : old?.state === "waiting_retry"
          ? "waiting_retry"
          : "waiting_translation";
    grouped.set(block.id, {
      id: block.id,
      sourceHash: block.sourceHash,
      candidateHash: block.candidateHash ?? null,
      contextHash: block.contextHash,
      kind: block.kind,
      context: block.context ?? null,
      sourceParts: state === "needs_review" ? [] : block.parts,
      occurrences: [occurrence],
      attempts:
        old && old.sourceHash === block.sourceHash ? old.attempts ?? 0 : 0,
      state,
      lastError: entry.error ?? old?.lastError ?? null,
    });
  }
  return {
    ruleVersion: RULE_VERSION,
    upstreamSha,
    sourceMainSha,
    noProgressCalls:
      previous.upstreamSha === upstreamSha
        ? previous.noProgressCalls ?? 0
        : 0,
    blocks: buildPending(grouped),
  };
}

async function commandMerge(root, base, upstream, sourceMain) {
  const cacheBefore = readCache(root);
  const pendingBefore = loadPending(root);
  const diffs = parseDiffEntries(root, base, upstream);
  if (
    cacheBefore.size > 0 &&
    diffs.length === 0 &&
    pendingBefore.upstreamSha === upstream
  ) {
    const pendingFiles = new Set(
      pendingBefore.blocks.flatMap((block) =>
        block.occurrences.map((item) => item.path),
      ),
    ).size;
    console.log(
      JSON.stringify({
        cacheEntries: cacheBefore.size,
        bootstrapTranslatedBlocks: 0,
        bootstrapStructureMismatch: 0,
        eligibleBlocks: 0,
        eligibleSourceChars: 0,
        reusedBlocks: 0,
        cacheHitRate: null,
        changedFiles: 0,
        pendingBlocks: pendingBefore.blocks.length,
        pendingFiles,
        cacheChanged: false,
        pendingChanged: false,
        rejected: 0,
      }),
    );
    return;
  }
  const toolkit = await loadMarkdownToolkit(root);
  const cache = cacheBefore;
  const targetPaths = listDocumentPaths(root, upstream);
  const targetSet = new Set(targetPaths);
  const changedPaths = new Set();
  const readPaths = new Set();
  for (const entry of diffs) {
    if (entry.path) changedPaths.add(entry.path);
    if (entry.to) {
      changedPaths.add(entry.to);
      readPaths.add(entry.to);
    }
    if (entry.from) readPaths.add(entry.from);
  }
  for (const block of pendingBefore.blocks ?? []) {
    for (const occurrence of block.occurrences ?? []) {
      if (occurrence.path) {
        changedPaths.add(occurrence.path);
        readPaths.add(occurrence.path);
      }
    }
  }
  const fullBootstrap = cache.size === 0;
  const localFiles = fullBootstrap
    ? markdownFilesInWorkingTree(root)
    : markdownFilesInWorkingTree(root, readPaths);
  const bootstrap = fullBootstrap
    ? bootstrapCacheFromWorkingTree(root, toolkit, base, localFiles, cache)
    : { structureMismatch: 0, translatedBlocks: 0 };
  const sourceIndex = buildSourceCacheIndex(cache);
  const oldPathByNew = new Map();
  for (const entry of diffs) {
    if (entry.status === "R" || entry.status === "C") {
      oldPathByNew.set(entry.to, entry.from);
    }
  }
  const localSourceByTarget = new Map();
  const processPaths = fullBootstrap
    ? targetPaths
    : targetPaths.filter((targetPath) => changedPaths.has(targetPath));
  for (const targetPath of processPaths) {
    const oldPath = oldPathByNew.get(targetPath) ?? targetPath;
    const targetFullPath = path.join(root, targetPath);
    const oldFullPath = path.join(root, oldPath);
    if (fs.existsSync(targetFullPath)) {
      localSourceByTarget.set(targetPath, {
        path: targetPath,
        source: fs.readFileSync(targetFullPath, "utf8"),
      });
    } else if (fs.existsSync(oldFullPath)) {
      localSourceByTarget.set(targetPath, {
        path: oldPath,
        source: fs.readFileSync(oldFullPath, "utf8"),
      });
    }
  }

  // Remove translated copies that no longer have an upstream counterpart.
  for (const existingPath of listDocumentPaths(root, "HEAD")) {
    if (!targetSet.has(existingPath)) {
      fs.rmSync(path.join(root, existingPath), { force: true });
    }
  }

  const rejected = [];
  const unresolved = [];
  let changedFiles = 0;
  let eligibleBlocks = 0;
  let eligibleSourceChars = 0;
  let reusedBlocks = 0;
  for (const targetPath of processPaths) {
    const source = gitShow(root, upstream, targetPath);
    const fullPath = path.join(root, targetPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    const oldPath = oldPathByNew.get(targetPath) ?? targetPath;
    const local = localSourceByTarget.get(targetPath);
    const inheritedHtml = local
      ? inheritedHtmlForDocument(
          toolkit,
          root,
          base,
          upstream,
          oldPath,
          targetPath,
          local.source,
        )
      : [];
    const materialized = materializeDocument(
      toolkit,
      source,
      targetPath,
      cache,
      sourceIndex,
      rejected,
      inheritedHtml,
    );
    eligibleBlocks += materialized.eligibleBlocks;
    eligibleSourceChars += materialized.eligibleSourceChars;
    reusedBlocks += materialized.reusedBlocks;
    for (const item of materialized.unresolved) {
      unresolved.push({
        path: targetPath,
        ...item,
      });
    }
    const existing = fs.existsSync(fullPath)
      ? fs.readFileSync(fullPath, "utf8")
      : null;
    if (existing !== materialized.output) {
      fs.writeFileSync(fullPath, materialized.output);
      changedFiles += 1;
    }
  }
  const cacheChanged = writeCache(root, cache);
  const pending = mergePendingState(root, upstream, sourceMain, unresolved);
  const pendingChanged = writePending(root, pending);
  console.log(
    JSON.stringify({
      cacheEntries: cache.size,
      bootstrapTranslatedBlocks: bootstrap.translatedBlocks,
      bootstrapStructureMismatch: bootstrap.structureMismatch,
      eligibleBlocks,
      eligibleSourceChars,
      reusedBlocks,
      cacheHitRate:
        eligibleBlocks > 0 ? reusedBlocks / eligibleBlocks : null,
      changedFiles,
      pendingBlocks: pending.blocks.length,
      pendingFiles: new Set(
        pending.blocks.flatMap((block) =>
          block.occurrences.map((item) => item.path),
        ),
      ).size,
      cacheChanged,
      pendingChanged,
      rejected: rejected.length,
    }),
  );
}

function pendingBlocksFromPrepare(root, maxFiles, maxChars) {
  const pending = loadPending(root);
  const eligible = pending.blocks
    .map((block, index) => ({ block, index }))
    .filter(({ block }) => block.state !== "needs_review")
    .sort((left, right) => {
      const attempts =
        (left.block.attempts ?? 0) - (right.block.attempts ?? 0);
      return attempts || left.index - right.index;
    })
    .map(({ block }) => block);
  const selectedFiles = new Set();
  const selectedBlocks = [];
  let chars = 0;
  let fallbackBlock = null;
  for (const block of eligible) {
    const blockPaths = [...new Set(block.occurrences.map((item) => item.path))];
    const newFiles = blockPaths.filter((item) => !selectedFiles.has(item));
    if (
      selectedFiles.size + newFiles.length > maxFiles
    ) {
      fallbackBlock ??= block;
      continue;
    }
    const context = promptContext(block);
    const blockChars =
      JSON.stringify({
        id: block.id.slice(0, 16),
        kind: block.kind,
        ...(context ? { context } : {}),
        sourceParts: maskProtectedParts(block.sourceParts).maskedParts,
      }).length + 1;
    if (chars + blockChars > maxChars) {
      fallbackBlock ??= block;
      continue;
    }
    for (const item of newFiles) selectedFiles.add(item);
    selectedBlocks.push(block);
    chars += blockChars;
    if (selectedFiles.size >= maxFiles || chars >= maxChars) break;
  }
  if (selectedBlocks.length === 0 && fallbackBlock) {
    selectedBlocks.push(fallbackBlock);
  }
  return { pending, selectedBlocks };
}

function promptContext(block) {
  const value = normalizeText(block.context ?? "");
  return value ? value.slice(0, 240) : null;
}

function commandPrepare(root, options) {
  const { pending, selectedBlocks } = pendingBlocksFromPrepare(
    root,
    options.maxFiles,
    options.maxChars,
  );
  const sourceIndex = buildSourceCacheIndex(readCache(root));
  const repeatedSourceBlocks = selectedBlocks.filter((block) =>
    sourceIndex.has(block.sourceHash),
  ).length;
  const usedPromptIds = new Set();
  const numberedBlocks = selectedBlocks.map((block) => {
    let promptId = block.id.slice(0, 16);
    let suffix = 0;
    while (usedPromptIds.has(promptId)) {
      suffix += 1;
      promptId = `${block.id.slice(0, 16)}${suffix.toString(36)}`;
    }
    usedPromptIds.add(promptId);
    return { block, promptId };
  });
  const payload = {
    ruleVersion: RULE_VERSION,
    upstreamSha: pending.upstreamSha,
    blocks: numberedBlocks.map(({ block, promptId }) => ({
      id: block.id,
      ...(options.promptOut ? { promptId } : {}),
      sourceHash: block.sourceHash,
      contextHash: block.contextHash,
      kind: block.kind,
      context: promptContext(block),
      sourceParts: maskProtectedParts(block.sourceParts).maskedParts,
    })),
  };
  fs.writeFileSync(options.out, `${JSON.stringify(payload, null, 2)}\n`);
  let promptChars = 0;
  if (options.promptOut) {
    const promptPayload = {
      blocks: numberedBlocks.map(({ block, promptId }) => ({
        id: promptId,
        kind: block.kind,
        ...(promptContext(block) ? { context: promptContext(block) } : {}),
        sourceParts: maskProtectedParts(block.sourceParts).maskedParts,
      })),
    };
    const serialized = `${JSON.stringify(promptPayload)}\n`;
    fs.writeFileSync(options.promptOut, serialized);
    promptChars = serialized.length;
  }
  console.log(
    JSON.stringify({
      selectedBlocks: selectedBlocks.length,
      selectedFiles: new Set(
        selectedBlocks.flatMap((block) =>
          block.occurrences.map((item) => item.path),
        ),
      ).size,
      pendingBlocks: pending.blocks.length,
      repeatedSourceBlocks,
      duplicateSourceBlocks:
        selectedBlocks.length -
        new Set(selectedBlocks.map((block) => block.sourceHash)).size,
      chars:
        promptChars ||
        selectedBlocks.reduce(
          (total, block) =>
            total +
            JSON.stringify(maskProtectedParts(block.sourceParts).maskedParts)
              .length +
            block.id.length +
            (promptContext(block)?.length ?? 0) +
            176,
          0,
        ),
    }),
  );
}

function validateResponseShape(response) {
  if (!response || !Array.isArray(response.translations)) {
    throw new Error("模型输出缺少 translations 数组");
  }
  return response.translations;
}

async function commandApply(root, responsePath, batchPath, upstream, base) {
  const toolkit = await loadMarkdownToolkit(root);
  const pending = loadPending(root);
  const response = JSON.parse(fs.readFileSync(responsePath, "utf8"));
  const translations = validateResponseShape(response);
  if (!batchPath || !fs.existsSync(batchPath)) {
    throw new Error("应用响应前必须提供当前批次文件");
  }
  const batchBlocks = JSON.parse(fs.readFileSync(batchPath, "utf8")).blocks ?? [];
  const pendingById = new Map(pending.blocks.map((block) => [block.id, block]));
  const requested = new Map();
  for (const batchBlock of batchBlocks) {
    const block = pendingById.get(batchBlock.id);
    if (
      block &&
      block.sourceHash === batchBlock.sourceHash &&
      block.contextHash === batchBlock.contextHash
    ) {
      requested.set(batchBlock.promptId ?? batchBlock.id, block);
    }
  }
  const cache = readCache(root);
  const sources = new Map();
  const parsedByPath = new Map();
  const getSource = (filePath) => {
    if (!sources.has(filePath)) {
      const source = gitShow(root, upstream, filePath);
      sources.set(filePath, source);
      parsedByPath.set(
        filePath,
        collectMarkdownBlocks(toolkit, source, filePath),
      );
    }
    return sources.get(filePath);
  };

  let accepted = 0;
  let rejected = 0;
  const validatedBlockIds = new Set();
  const errors = new Map();
  const seenIds = new Set();
  for (const item of translations) {
    if (!item || typeof item.id !== "string" || seenIds.has(item.id)) {
      rejected += 1;
      continue;
    }
    seenIds.add(item.id);
    const block = requested.get(item.id);
    if (!block) {
      rejected += 1;
      continue;
    }
    let decision = item.decision;
    let parts = item.parts;
    if (typeof parts === "string" && block.sourceParts.length === 1) {
      parts = [parts];
    }
    if (
      decision == null &&
      Array.isArray(parts) &&
      parts.every((part) => typeof part === "string") &&
      parts.length === block.sourceParts.length
    ) {
      decision = partsEquivalent(
        parts,
        maskProtectedParts(block.sourceParts).maskedParts,
      )
        ? "unchanged"
        : "translated";
    }
    if (
      !["translated", "unchanged"].includes(decision) ||
      !Array.isArray(parts) ||
      parts.some((part) => typeof part !== "string") ||
      parts.length !== block.sourceParts.length
    ) {
      errors.set(block.id, "invalid_response_shape");
      rejected += 1;
      continue;
    }
    const { maskedParts } = maskProtectedParts(block.sourceParts);
    if (
      decision === "unchanged" &&
      (!partsEquivalent(parts, maskedParts) ||
        hasUnmaskedEnglishProse(block.sourceParts))
    ) {
      errors.set(block.id, "untranslated_english_prose");
      rejected += 1;
      continue;
    }
    const restoredParts =
      decision === "translated"
        ? restoreProtectedParts(block.sourceParts, parts)
        : block.sourceParts;
    if (!restoredParts) {
      errors.set(block.id, "protected_tokens_changed");
      rejected += 1;
      continue;
    }
    const candidates =
      decision === "translated"
        ? translationPartVariants(block.sourceParts, restoredParts)
        : [block.sourceParts];
    let acceptedParts = null;
    let rejection = null;
    for (const candidateParts of candidates) {
      let candidateRejection = null;
      if (decision === "translated") {
        if (!hasCjk(candidateParts.join(" "))) {
          candidateRejection = "translation_missing_chinese";
          rejection = candidateRejection;
          continue;
        }
        if (
          candidateParts.some(
            (part, partIndex) =>
              /[\r\n]/u.test(part) &&
              !/[\r\n]/u.test(block.sourceParts[partIndex]),
          )
        ) {
          candidateRejection = "translation_added_line_break";
          rejection = candidateRejection;
          continue;
        }
      }
      if (containsSecret(candidateParts.join("\n"))) {
        candidateRejection = "secret_like_output";
        rejection = candidateRejection;
        continue;
      }
      if (containsMachineText(candidateParts.join("\n"))) {
        candidateRejection = "machine_text_in_output";
        rejection = candidateRejection;
        continue;
      }
      for (const occurrence of block.occurrences) {
        const source = getSource(occurrence.path);
        const parsed = parsedByPath.get(occurrence.path);
        const sourceBlock = parsed.blocks[occurrence.index];
        if (
          !sourceBlock ||
          sourceBlock.sourceHash !== block.sourceHash ||
          sourceBlock.contextHash !== block.contextHash ||
          sourceBlock.textNodes.length !== block.sourceParts.length
        ) {
          candidateRejection = "stale_pending_occurrence";
          break;
        }
        if (
          decision === "translated" &&
          !validateSingleTranslation(
            toolkit,
            source,
            { ...sourceBlock, filePath: occurrence.path },
            candidateParts,
          )
        ) {
          candidateRejection = "markdown_structure_changed";
          break;
        }
      }
      if (!candidateRejection) {
        acceptedParts = candidateParts;
        break;
      }
      rejection = candidateRejection;
    }
    if (!acceptedParts) {
      errors.set(block.id, rejection ?? "invalid_translation");
      rejected += 1;
      continue;
    }
    upsertCache(cache, block, acceptedParts, decision);
    validatedBlockIds.add(block.id);
  }

  for (const [promptId, block] of requested) {
    if (!seenIds.has(promptId)) {
      errors.set(block.id, "missing_response");
      rejected += 1;
    }
  }

  writeCache(root, cache);

  const currentPending = loadPending(root);
  for (const block of currentPending.blocks) {
    if (errors.has(block.id)) {
      block.attempts = (block.attempts ?? 0) + 1;
      block.state = block.attempts >= 2 ? "needs_review" : "waiting_retry";
      block.lastError = errors.get(block.id);
    }
  }
  writePending(root, currentPending);
  const sourceIndex = buildSourceCacheIndex(cache);

  // Rebuild documents from the target source and the updated cache. This makes
  // applying a response idempotent and keeps partial failures resumable.
  const diffs = parseDiffEntries(root, base, upstream);
  const affectedPaths = new Set(
    currentPending.blocks.flatMap((block) =>
      block.occurrences.map((occurrence) => occurrence.path),
    ),
  );
  for (const entry of diffs) {
    if (entry.path) affectedPaths.add(entry.path);
    if (entry.to) affectedPaths.add(entry.to);
  }
  const oldPathByNew = new Map(
    diffs
      .filter((entry) => entry.status === "R" || entry.status === "C")
      .map((entry) => [entry.to, entry.from]),
  );
  const unresolvedEntries = [];
  for (const filePath of listDocumentPaths(root, upstream)) {
    if (!affectedPaths.has(filePath)) continue;
    const source = getSource(filePath);
    const rejectedItems = [];
    const fullPath = path.join(root, filePath);
    const oldPath = oldPathByNew.get(filePath) ?? filePath;
    const oldFullPath = path.join(root, oldPath);
    const currentLocal = fs.existsSync(fullPath)
      ? fs.readFileSync(fullPath, "utf8")
      : fs.existsSync(oldFullPath)
        ? fs.readFileSync(oldFullPath, "utf8")
        : null;
    const inheritedHtml = currentLocal
      ? inheritedHtmlForDocument(
          toolkit,
          root,
          base,
          upstream,
          oldPath,
          filePath,
          currentLocal,
        )
      : [];
    const materialized = materializeDocument(
      toolkit,
      source,
      filePath,
      cache,
      sourceIndex,
      rejectedItems,
      inheritedHtml,
    );
    for (const item of materialized.unresolved) {
      unresolvedEntries.push({ path: filePath, ...item });
    }
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    const existing = fs.existsSync(fullPath)
      ? fs.readFileSync(fullPath, "utf8")
      : null;
    if (existing !== materialized.output) {
      fs.writeFileSync(fullPath, materialized.output);
    }
  }
  const recomputedPending = mergePendingState(
    root,
    currentPending.upstreamSha,
    currentPending.sourceMainSha,
    unresolvedEntries,
  );
  const remainingIds = new Set(
    recomputedPending.blocks.map((block) => block.id),
  );
  accepted = [...validatedBlockIds].filter((id) => !remainingIds.has(id)).length;
  for (const block of recomputedPending.blocks) {
    if (validatedBlockIds.has(block.id) && !block.lastError) {
      block.attempts = (block.attempts ?? 0) + 1;
      block.state =
        block.attempts >= 2
          ? "needs_review"
          : "waiting_retry";
      block.lastError = "cache_rejected_after_validation";
    }
  }
  if (accepted > 0) {
    recomputedPending.noProgressCalls = 0;
  } else {
    recomputedPending.noProgressCalls =
      (recomputedPending.noProgressCalls ?? 0) + 1;
  }
  writePending(root, recomputedPending);

  const rejectionsByReason = {};
  for (const reason of errors.values()) {
    rejectionsByReason[reason] = (rejectionsByReason[reason] ?? 0) + 1;
  }
  console.log(
    JSON.stringify({
      accepted,
      validated: validatedBlockIds.size,
      rejected,
      rejectionsByReason,
      remainingPending: loadPending(root).blocks.length,
      noProgressCalls: loadPending(root).noProgressCalls,
    }),
  );
}

function commandFailure(root, batchPath, reason) {
  const pending = loadPending(root);
  const batch = batchPath
    ? JSON.parse(fs.readFileSync(batchPath, "utf8")).blocks ?? []
    : [];
  const byId = new Map(pending.blocks.map((block) => [block.id, block]));
  for (const item of batch) {
    const block = byId.get(item.id);
    if (!block) continue;
    block.attempts = (block.attempts ?? 0) + 1;
    block.state =
      block.attempts >= 2 ? "needs_review" : "waiting_retry";
    block.lastError = reason;
  }
  pending.noProgressCalls = (pending.noProgressCalls ?? 0) + 1;
  writePending(root, pending);
  console.log(
    JSON.stringify({
      attempted: batch.length,
      remainingPending: pending.blocks.length,
      noProgressCalls: pending.noProgressCalls,
    }),
  );
}

function commandRebind(root, sourceMain, upstream) {
  if (!sourceMain) {
    throw new Error("缺少 --source-main");
  }
  const pending = loadPending(root);
  pending.sourceMainSha = sourceMain;
  if (upstream) pending.upstreamSha = upstream;
  writePending(root, pending);
  console.log(
    JSON.stringify({
      sourceMainSha: pending.sourceMainSha,
      upstreamSha: pending.upstreamSha,
      pendingBlocks: pending.blocks.length,
    }),
  );
}

async function commandValidate(root, upstream, allowPending = false) {
  const toolkit = await loadMarkdownToolkit(root);
  const pending = loadPending(root);
  const cache = readCache(root);
  const pendingOccurrences = new Set(
    pending.blocks.flatMap((block) =>
      block.occurrences.map((occurrence) =>
        normalizeOccurrence(occurrence.path, occurrence.index),
      ),
    ),
  );
  const failures = [];
  for (const filePath of listDocumentPaths(root, upstream)) {
    const upstreamSource = gitShow(root, upstream, filePath);
    const fullPath = path.join(root, filePath);
    if (!fs.existsSync(fullPath)) {
      failures.push({ path: filePath, error: "missing_document" });
      continue;
    }
    const localSource = fs.readFileSync(fullPath, "utf8");
    if (
      markdownFrontmatter(upstreamSource) !== markdownFrontmatter(localSource)
    ) {
      failures.push({ path: filePath, error: "frontmatter_changed" });
    }
    const upstreamTree = parseMarkdown(toolkit, upstreamSource, filePath);
    let localTree;
    try {
      localTree = parseMarkdown(toolkit, localSource, filePath);
    } catch (error) {
      failures.push({
        path: filePath,
        error: `markdown_parse_failed:${error.message}`,
      });
      continue;
    }
    if (markdownStructure(upstreamTree) !== markdownStructure(localTree)) {
      failures.push({ path: filePath, error: "markdown_structure_changed" });
    }
    if (
      JSON.stringify(markdownLinkTargets(upstreamTree)) !==
      JSON.stringify(markdownLinkTargets(localTree))
    ) {
      failures.push({ path: filePath, error: "markdown_links_changed" });
    }
    if (markdownPunctuationRegressions(localTree)) {
      failures.push({ path: filePath, error: "bold_punctuation_regression" });
    }
    if (markdownStructure(upstreamTree) === markdownStructure(localTree)) {
      const upstreamBlocks = collectMarkdownBlocks(
        toolkit,
        upstreamSource,
        filePath,
      );
      const localBlocks = collectMarkdownBlocks(toolkit, localSource, filePath);
      for (const sourceBlock of upstreamBlocks.blocks) {
        if (!sourceBlock.candidate) continue;
        const localBlock = localBlocks.blocks[sourceBlock.index];
        if (
          !localBlock ||
          localBlock.structureHash !== sourceBlock.structureHash
        ) {
          failures.push({
            path: filePath,
            error: `block_structure_changed:${sourceBlock.index}`,
          });
          continue;
        }
        if (hasCjk(localBlock.parts.join(" "))) continue;
        if (
          partsEquivalent(sourceBlock.parts, localBlock.parts) &&
          !hasUnmaskedEnglishProse(sourceBlock.parts)
        ) {
          continue;
        }
        const unchanged =
          cache.get(cacheKey(sourceBlock.sourceHash, sourceBlock.contextHash)) ??
          null;
        if (
          unchanged?.decision === "unchanged" &&
          partsEquivalent(sourceBlock.parts, unchanged.translationParts) &&
          !hasUnmaskedEnglishProse(sourceBlock.parts)
        ) {
          continue;
        }
        if (
          allowPending &&
          pendingOccurrences.has(
            normalizeOccurrence(filePath, sourceBlock.index),
          )
        ) {
          continue;
        }
        failures.push({
          path: filePath,
          error: `untranslated_english_block:${sourceBlock.index}`,
        });
      }
    }
  }
  if (pending.blocks.length > 0 && !allowPending) {
    failures.push({
      path: PENDING_PATH,
      error: `pending_blocks:${pending.blocks.length}`,
    });
  }
  if ((pending.noProgressCalls ?? 0) >= 2 && !allowPending) {
    failures.push({
      path: PENDING_PATH,
      error: `no_progress_calls:${pending.noProgressCalls}`,
    });
  }
  console.log(
    JSON.stringify({
      validatedDocuments: listDocumentPaths(root, upstream).length,
      failures: failures.length,
      pendingBlocks: pending.blocks.length,
      noProgressCalls: pending.noProgressCalls ?? 0,
    }),
  );
  if (failures.length > 0) {
    console.error(JSON.stringify({ failures: failures.slice(0, 30) }));
    process.exitCode = 1;
  }
}

function commandStatus(root) {
  const pending = loadPending(root);
  const cache = readCache(root);
  const needsReview = pending.blocks.filter(
    (block) => block.state === "needs_review",
  ).length;
  console.log(
    JSON.stringify(
      {
        ruleVersion: RULE_VERSION,
        upstreamSha: pending.upstreamSha,
        pendingBlocks: pending.blocks.length,
        pendingFiles: new Set(
          pending.blocks.flatMap((block) =>
            block.occurrences.map((item) => item.path),
          ),
        ).size,
        needsReview,
        actionableBlocks: pending.blocks.length - needsReview,
        blocked: pending.blocks.length > 0 && needsReview === pending.blocks.length,
        noProgressCalls: pending.noProgressCalls ?? 0,
        cacheEntries: cache.size,
        cacheChars: [...cache.values()].reduce(
          (total, record) =>
            total +
            record.translationParts.reduce(
              (sum, part) => sum + part.length,
              0,
            ),
          0,
        ),
      },
      null,
      2,
    ),
  );
}

function validationFingerprint(root, target) {
  const targetTree = runGit(["rev-parse", `${target}^{tree}`], {
    cwd: root,
  }).trim();
  const treeEntries = runGit(["ls-tree", "-r", "-z", target], { cwd: root });
  const codeEntries = [];
  for (const record of treeEntries.split("\0")) {
    if (!record) continue;
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, objectId] = record.slice(0, tab).split(" ");
    const filePath = record.slice(tab + 1);
    if (filePath.startsWith(".github/") || filePath.startsWith("docs/")) {
      continue;
    }
    if (/\.(?:md|mdx)$/iu.test(filePath)) continue;
    codeEntries.push(`${mode} ${type} ${objectId} ${filePath}`);
  }
  codeEntries.sort();
  const codeFingerprint = createHash("sha256")
    .update(codeEntries.join("\n"))
    .digest("hex");
  const validationScript = fs.readFileSync(
    path.join(root, ".github/scripts/ci-validation.sh"),
  );
  const validationKey = createHash("sha256")
    .update(RULE_VERSION)
    .update("\0")
    .update(codeFingerprint)
    .update("\0")
    .update(validationScript)
    .digest("hex");
  return { targetTree, codeFingerprint, validationKey };
}

function loadValidationStamp(root) {
  const fullPath = path.join(root, VALIDATION_PATH);
  if (!fs.existsSync(fullPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(fullPath, "utf8"));
  } catch {
    return null;
  }
}

function commandValidationKey(root, target) {
  if (!target) throw new Error("缺少 --target");
  const { targetTree, codeFingerprint, validationKey } = validationFingerprint(
    root,
    target,
  );
  const existing = loadValidationStamp(root);
  console.log(
    JSON.stringify({
      targetTree,
      codeFingerprint,
      validationKey,
      required: existing?.validationKey !== validationKey,
    }),
  );
}

function commandMarkValidation(root, target) {
  if (!target) throw new Error("缺少 --target");
  const { targetTree, codeFingerprint, validationKey } = validationFingerprint(
    root,
    target,
  );
  const record = {
    ruleVersion: RULE_VERSION,
    target,
    targetTree,
    codeFingerprint,
    validationKey,
  };
  const fullPath = path.join(root, VALIDATION_PATH);
  const output = `${JSON.stringify(record, null, 2)}\n`;
  if (!fs.existsSync(fullPath) || fs.readFileSync(fullPath, "utf8") !== output) {
    fs.writeFileSync(fullPath, output);
  }
  console.log(JSON.stringify(record));
}

function commandVerifyValidation(root, revision) {
  const stamp = loadValidationStamp(root);
  if (!stamp) {
    throw new Error("缺少已验证代码快照记录 .github/i18n-validation.json");
  }
  const expected = validationFingerprint(root, revision);
  if (
    stamp.ruleVersion !== RULE_VERSION ||
    stamp.codeFingerprint !== expected.codeFingerprint ||
    stamp.validationKey !== expected.validationKey
  ) {
    throw new Error("当前构建快照未通过同一配置的完整验证");
  }
  console.log(
    JSON.stringify({
      verified: true,
      revision,
      codeFingerprint: expected.codeFingerprint,
      validationKey: expected.validationKey,
    }),
  );
}

function parseOptions(argv) {
  const [command, ...rest] = argv;
  const options = {
    root: process.cwd(),
    maxFiles: 8,
    maxChars: 60_000,
  };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2).replace(/-([a-z])/gu, (_, char) =>
      char.toUpperCase(),
    );
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) {
      options[key] = true;
      continue;
    }
    options[key] = value;
    index += 1;
  }
  return { command, options };
}

async function main() {
  const { command, options } = parseOptions(process.argv.slice(2));
  const root = path.resolve(options.root);
  switch (command) {
    case "merge":
      await commandMerge(
        root,
        options.base,
        options.upstream,
        options.sourceMain ?? null,
      );
      break;
    case "prepare":
      commandPrepare(root, {
        out: path.resolve(options.out),
        ...(options.promptOut
          ? { promptOut: path.resolve(options.promptOut) }
          : {}),
        maxFiles: Number(options.maxFiles),
        maxChars: Number(options.maxChars),
      });
      break;
    case "rebind":
      commandRebind(root, options.sourceMain, options.upstream);
      break;
    case "apply":
      await commandApply(
        root,
        path.resolve(options.response),
        options.batch ? path.resolve(options.batch) : null,
        options.upstream,
        options.base,
      );
      break;
    case "failure":
      commandFailure(
        root,
        options.batch ? path.resolve(options.batch) : null,
        String(options.reason ?? "model_call_failed"),
      );
      break;
    case "validate":
      await commandValidate(
        root,
        options.upstream,
        options.allowPending === true,
      );
      break;
    case "status":
      commandStatus(root);
      break;
    case "validation-key":
      commandValidationKey(root, options.target);
      break;
    case "mark-validation":
      commandMarkValidation(root, options.target);
      break;
    case "verify-validation":
      commandVerifyValidation(root, options.revision ?? "HEAD");
      break;
    default:
      throw new Error(
        "用法：i18n-docs.mjs merge|prepare|apply|failure|validate|status|validation-key|mark-validation|verify-validation",
      );
  }
}

main().catch((error) => {
  console.error(
    JSON.stringify({
      error: String(error?.message ?? error).replace(
        /sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/gu,
        "[REDACTED]",
      ),
    }),
  );
  process.exitCode = 1;
});
