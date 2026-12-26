import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DOCUMENT_EXTENSIONS = new Set([".md", ".mdx"]);
const BLOCK_CONTAINERS = new Set(["heading", "paragraph", "tableCell"]);

export function isDocumentationPath(filePath) {
  return DOCUMENT_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function resolveFrom(require, packageName) {
  return require.resolve(packageName);
}

async function importPackage(require, packageName) {
  const resolved = resolveFrom(require, packageName);
  return import(pathToFileURL(resolved).href);
}

async function loadRepositoryModules(rootDir) {
  // The repository already depends on these parsers through apps/web. Reusing
  // those locked versions avoids adding or updating any dependency.
  const webRequire = createRequire(path.join(rootDir, "apps/web/package.json"));
  const gfmPath = webRequire.resolve("remark-gfm");
  const gfmRequire = createRequire(gfmPath);
  const loaderPath = webRequire.resolve("@mdx-js/loader");
  const loaderRequire = createRequire(loaderPath);
  const mdxPath = loaderRequire.resolve("@mdx-js/mdx");
  const mdxRequire = createRequire(mdxPath);
  const [{ unified }, remarkParse, remarkStringify, remarkGfm, remarkMdx] =
    await Promise.all([
      importPackage(gfmRequire, "unified"),
      importPackage(gfmRequire, "remark-parse"),
      importPackage(gfmRequire, "remark-stringify"),
      importPackage(webRequire, "remark-gfm"),
      importPackage(mdxRequire, "remark-mdx"),
    ]);
  return {
    unified,
    remarkParse: remarkParse.default,
    remarkStringify: remarkStringify.default,
    remarkGfm: remarkGfm.default,
    remarkMdx: remarkMdx.default,
  };
}

async function loadDirectModules(moduleRoot) {
  const require = createRequire(path.join(moduleRoot, "package.json"));
  const [{ unified }, remarkParse, remarkStringify, remarkGfm, remarkMdx] =
    await Promise.all([
      importPackage(require, "unified"),
      importPackage(require, "remark-parse"),
      importPackage(require, "remark-stringify"),
      importPackage(require, "remark-gfm"),
      importPackage(require, "remark-mdx"),
    ]);
  return {
    unified,
    remarkParse: remarkParse.default,
    remarkStringify: remarkStringify.default,
    remarkGfm: remarkGfm.default,
    remarkMdx: remarkMdx.default,
  };
}

export async function loadMarkdownToolkit(rootDir) {
  const moduleRoot = process.env.I18N_REMARK_MODULES;
  if (!moduleRoot) return loadRepositoryModules(rootDir);
  if (fs.existsSync(path.join(moduleRoot, "apps/web/package.json"))) {
    return loadRepositoryModules(moduleRoot);
  }
  return loadDirectModules(moduleRoot);
}

function frontmatterEnd(source) {
  if (!source.startsWith("---\n") && !source.startsWith("---\r\n")) return -1;
  const newline = source.startsWith("---\r\n") ? "\r\n" : "\n";
  const close = `${newline}---${newline}`;
  const closeAt = source.indexOf(close, 3 + newline.length);
  return closeAt < 0 ? -1 : closeAt + close.length;
}

export function markdownFrontmatter(source) {
  const end = frontmatterEnd(source);
  return end < 0 ? "" : source.slice(0, end);
}

function maskFrontmatter(source) {
  const end = frontmatterEnd(source);
  if (end < 0) return source;
  const head = source.slice(0, end);
  const maskedHead = head.replace(/[^\r\n]/g, " ");
  return maskedHead + source.slice(end);
}

export function parseMarkdown(toolkit, source, filePath) {
  const masked = maskFrontmatter(source);
  let processor = toolkit.unified().use(toolkit.remarkParse).use(toolkit.remarkGfm);
  if (path.extname(filePath).toLowerCase() === ".mdx") {
    processor = processor.use(toolkit.remarkMdx);
  }
  return processor.parse(masked);
}

function hashJson(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function stableData(value) {
  if (Array.isArray(value)) return value.map(stableData);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "position" && key !== "data")
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, stableData(item)]),
  );
}

export function normalizeText(value) {
  return value.normalize("NFC").replace(/\s+/gu, " ").trim();
}

const CJK_PUNCTUATION = "：:，。；！？、）】》〉」』";

function brokenStrongEdits(raw, baseOffset) {
  const edits = [];
  for (const delimiter of ["**", "__"]) {
    let cursor = 0;
    while (cursor < raw.length) {
      const open = raw.indexOf(delimiter, cursor);
      if (open < 0) break;
      if (open > 0 && raw[open - 1] === "\\") {
        cursor = open + delimiter.length;
        continue;
      }
      const close = raw.indexOf(delimiter, open + delimiter.length);
      if (close < 0) break;
      const inner = raw.slice(open + delimiter.length, close);
      const last = inner.slice(-1);
      if (
        inner.length > 0 &&
        !inner.includes("\n") &&
        CJK_PUNCTUATION.includes(last) &&
        /\p{Script=Han}/u.test(inner)
      ) {
        edits.push({
          start: baseOffset + open,
          end: baseOffset + close + delimiter.length,
          value: `${delimiter}${inner.slice(0, -1)}${delimiter}${last}`,
        });
      }
      cursor = close + delimiter.length;
    }
  }
  return edits;
}

export function normalizeMarkdownPunctuationFormat(toolkit, source, filePath) {
  const text = String(source ?? "");
  const tree = parseMarkdown(toolkit, text, filePath);
  const edits = [];

  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (node.type !== "text") {
      for (const child of node.children ?? []) visit(child);
      return;
    }
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    if (!Number.isInteger(start) || !Number.isInteger(end) || !node.value) return;
    edits.push(...brokenStrongEdits(node.value, start));
  }

  visit(tree);
  let output = text;
  for (const item of edits.sort((a, b) => b.start - a.start)) {
    output =
      output.slice(0, item.start) + item.value + output.slice(item.end);
  }
  return output;
}

function canonicalNode(node) {
  if (!node || typeof node !== "object") return null;
  if (node.type === "text") return ["text"];
  const fields = Object.fromEntries(
    Object.entries(node)
      .filter(
        ([key]) =>
          !["children", "position", "type", "value"].includes(key),
      )
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => [key, stableData(value)]),
  );
  const result = [node.type, fields];
  if (node.type === "html") {
    // 原始 HTML 的正文允许翻译，标签、属性、链接和顺序必须保持完全一致。
    result.push(htmlTagSkeleton(node.value));
  } else if (node.value != null) {
    result.push(node.value ?? "");
  }
  if (Array.isArray(node.children)) {
    result.push(node.children.map(canonicalNode));
  }
  return result;
}

export function markdownStructure(tree) {
  return hashJson(canonicalNode(tree));
}

export function markdownPunctuationRegressions(tree) {
  let found = false;
  function visit(node) {
    if (!node || typeof node !== "object" || found) return;
    if (node.type === "text") {
      const start = node.position?.start?.offset;
      if (
        Number.isInteger(start) &&
        brokenStrongEdits(node.value, start).length > 0
      ) {
        found = true;
      }
      return;
    }
    for (const child of node.children ?? []) visit(child);
  }
  visit(tree);
  return found;
}

export function markdownLinkTargets(tree) {
  const targets = [];
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (node.type === "link") {
      targets.push(["link", node.url ?? "", node.title ?? null]);
    } else if (node.type === "image") {
      targets.push([
        "image",
        node.url ?? "",
        node.title ?? null,
        node.alt ?? "",
      ]);
    } else if (node.type === "definition") {
      targets.push([
        "definition",
        node.identifier ?? "",
        node.url ?? "",
        node.title ?? null,
      ]);
    } else if (node.type === "linkReference" || node.type === "imageReference") {
      targets.push([
        node.type,
        node.identifier ?? "",
        node.referenceType ?? "",
        node.alt ?? "",
      ]);
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child);
    }
  }
  visit(tree);
  return targets;
}

export function blockStructure(node) {
  return hashJson(canonicalNode(node));
}

function collectTextNodes(node, output) {
  if (!node || typeof node !== "object") return;
  if (node.type === "text") {
    output.push(node);
    return;
  }
  if (
    node.type === "inlineCode" ||
    node.type === "code" ||
    node.type === "html" ||
    node.type === "image" ||
    node.type === "imageReference" ||
    node.type === "mdxTextExpression" ||
    node.type === "mdxFlowExpression"
  ) {
    return;
  }
  if (!Array.isArray(node.children)) return;
  for (const child of node.children) {
    if (BLOCK_CONTAINERS.has(child.type)) continue;
    collectTextNodes(child, output);
  }
}

function renderTemplate(source, textNodes, blockNode) {
  const blockStart = blockNode.position?.start?.offset;
  const blockEnd = blockNode.position?.end?.offset;
  if (!Number.isInteger(blockStart) || !Number.isInteger(blockEnd)) {
    throw new Error("Markdown block parser did not return byte offsets");
  }
  let cursor = blockStart;
  let output = "";
  for (const [index, node] of textNodes.entries()) {
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      throw new Error("Markdown parser did not return byte offsets");
    }
    output += source.slice(cursor, start);
    output += `{{t${index}}}`;
    cursor = end;
  }
  output += source.slice(cursor, blockEnd);
  return output;
}

function blockIdentifiers(kind, parts, template, contextText, structureHash) {
  const normalizedParts = parts.map(normalizeText);
  const normalizedTemplate = normalizeText(template);
  const sourceHash = hashJson({
    kind,
    parts: normalizedParts,
  });
  const candidateHash = hashJson({
    kind,
    parts: normalizedParts,
    template: normalizedTemplate,
  });
  const contextHash = hashJson({
    kind,
    context: normalizeText(contextText),
    template: normalizedTemplate,
    structureHash,
  });
  return {
    id: hashJson({ sourceHash, contextHash }),
    sourceHash,
    candidateHash,
    contextHash,
    structureHash,
  };
}

function looksLikeCodeIdentifier(value) {
  return (
    /^[a-z][A-Za-z0-9]*$/u.test(value) &&
    (/[A-Z]/u.test(value) || value.includes("_"))
  );
}

function naturalTextCandidate(parts, nodeType, filePath) {
  const joined = normalizeText(parts.join(" "));
  if (!joined) return false;
  if (!/\p{Letter}/u.test(joined)) return false;
  if (/^(?:https?:\/\/|mailto:|www\.)\S+$/iu.test(joined)) return false;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(joined)) return false;
  if (/^(?:\.?\/|~\/|[A-Za-z]:\\)[^\s]+$/u.test(joined)) return false;
  if (/^[A-Z][A-Z0-9_]*=[^\s]+$/u.test(joined)) return false;
  if (
    nodeType === "tableCell" &&
    !/\s/u.test(joined) &&
    (filePath.startsWith("scripts/") || looksLikeCodeIdentifier(joined))
  ) {
    return false;
  }
  if (
    joined.split(/[,\s]+/u).every((token) => looksLikeCodeIdentifier(token))
  ) {
    return false;
  }
  return true;
}

export function collectMarkdownBlocks(toolkit, source, filePath) {
  const tree = parseMarkdown(toolkit, source, filePath);
  const blocks = [];
  let blockIndex = 0;

  function visitBlocks(node, headings, container) {
    if (!node || typeof node !== "object") return;
    if (BLOCK_CONTAINERS.has(node.type)) {
      const textNodes = [];
      collectTextNodes(node, textNodes);
      const parts = textNodes.map((child) => child.value);
      if (textNodes.length > 0) {
        const template = renderTemplate(source, textNodes, node);
        const contextText = [...headings, container ?? ""].join("\n");
        const structureHash = blockStructure(node);
        const identifiers = blockIdentifiers(
          node.type,
          parts,
          template,
          contextText,
          structureHash,
        );
        blocks.push({
          ...identifiers,
          index: blockIndex,
          filePath,
          kind: node.type,
          structureHash,
          context: contextText,
          parts,
          template,
          textNodes: textNodes.map((child) => ({
            value: child.value,
            start: child.position.start.offset,
            end: child.position.end.offset,
          })),
          candidate: naturalTextCandidate(parts, node.type, filePath),
        });
        blockIndex += 1;
      }
      if (node.type === "heading") {
        const nextHeadings = [
          ...headings,
          normalizeText(parts.join(" ")),
        ];
        for (const child of node.children ?? []) {
          visitBlocks(child, nextHeadings, null);
        }
      } else {
        for (const child of node.children ?? []) {
          visitBlocks(child, headings, node.type);
        }
      }
      return;
    }
    for (const child of node.children ?? []) {
      visitBlocks(child, headings, container);
    }
  }

  visitBlocks(tree, [], null);
  return { tree, blocks };
}

function htmlTagSkeleton(value) {
  return [...String(value).matchAll(/<[^>]+>/gu)].map((match) =>
    normalizeText(match[0]),
  );
}

export function collectHtmlNodes(tree) {
  const nodes = [];
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (node.type === "html") {
      const start = node.position?.start?.offset;
      const end = node.position?.end?.offset;
      if (Number.isInteger(start) && Number.isInteger(end)) {
        nodes.push({
          start,
          end,
          value: node.value,
          skeleton: htmlTagSkeleton(node.value),
        });
      }
      return;
    }
    for (const child of node.children ?? []) visit(child);
  }
  visit(tree);
  return nodes;
}

export function replaceTextParts(source, textNodes, translatedParts) {
  if (translatedParts.length !== textNodes.length) {
    throw new Error(
      `译文分段数不一致：期望 ${textNodes.length}，实际 ${translatedParts.length}`,
    );
  }
  const replacements = textNodes.map((node, index) => ({
    start: node.start,
    end: node.end,
    value: translatedParts[index],
  }));
  replacements.sort((a, b) => b.start - a.start);
  let output = source;
  for (const item of replacements) {
    output = output.slice(0, item.start) + item.value + output.slice(item.end);
  }
  return output;
}

export function hasCjk(value) {
  return /\p{Script=Han}/u.test(value);
}
