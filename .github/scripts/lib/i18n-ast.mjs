import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";

const HAN_RE = /\p{Script=Han}/u;

export function loadTypeScript(root) {
  const configured = process.env.I18N_TYPESCRIPT_PATH?.trim();
  if (configured) {
    try {
      const requireFromRoot = createRequire(path.join(root, "package.json"));
      return requireFromRoot(
        path.isAbsolute(configured) ? configured : path.resolve(root, configured),
      );
    } catch (error) {
      throw new Error(
        `无法加载 I18N_TYPESCRIPT_PATH=${configured} 指向的 TypeScript：${error.message}`,
      );
    }
  }

  for (const base of [path.join(root, "apps/web"), root]) {
    try {
      const requireFromBase = createRequire(path.join(base, "package.json"));
      return requireFromBase("typescript");
    } catch {
      // 继续查找下一个本地依赖位置。
    }
  }

  throw new Error(
    "找不到 TypeScript。请先安装依赖，或通过 I18N_TYPESCRIPT_PATH 指向 typescript 模块目录。",
  );
}

export function scriptKindFor(filePath, ts) {
  switch (path.extname(filePath).toLowerCase()) {
    case ".ts":
    case ".mts":
    case ".cts":
      return ts.ScriptKind.TS;
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    default:
      return ts.ScriptKind.JS;
  }
}

export function parseSource(ts, filePath, source) {
  return ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(filePath, ts),
  );
}

export function getFingerprint(cache, ts, filePath, source, kind) {
  const cacheKey = `${kind}:${source.length}:${source}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, kind);
  const hash = createHash("sha256");
  visitNode(sourceFile, null, sourceFile, ts, hash);
  const fingerprint = hash.digest("hex");
  cache.set(cacheKey, fingerprint);
  return fingerprint;
}

export function collectTranslatableTokens(sourceFile, ts) {
  const tokens = [];
  collectTokens(sourceFile, sourceFile, ts, tokens);
  return tokens;
}

/**
 * 把旧本地汉化按 AST 三方迁移到新上游源码：
 * - 上游未变化的可翻译 token 才继承本地中文；
 * - 上游改过的 token 使用新英文，避免把旧译文覆盖到新文案；
 * - 结构、对象键、属性访问、export 等非翻译 token 一律以上游为准。
 */
export function migrateTranslatableSource(ts, filePath, { base, local, upstream }) {
  const baseFile = parseSource(ts, filePath, base);
  const localFile = parseSource(ts, filePath, local);
  const upstreamFile = parseSource(ts, filePath, upstream);
  const fingerprintFor = createNodeFingerprinter(ts);
  const shapeFingerprintFor = createNodeShapeFingerprinter(ts);
  const edits = [];

  visitMigratableNode(baseFile, localFile, upstreamFile);

  if (edits.length === 0) return { source: upstream, migrated: 0 };

  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let output = upstream;
  let previousStart = Number.POSITIVE_INFINITY;
  for (const edit of edits) {
    if (edit.end > previousStart) continue;
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
    previousStart = edit.start;
  }
  return { source: output, migrated: edits.length };

  function visitMigratableNode(baseNode, localNode, upstreamNode) {
    if (
      baseNode.kind !== localNode.kind ||
      baseNode.kind !== upstreamNode.kind
    ) {
      return;
    }

    const kind = translatableTokenKind(baseNode, baseFile, ts);
    if (kind) {
      const localKind = translatableTokenKind(localNode, localFile, ts);
      const upstreamKind = translatableTokenKind(upstreamNode, upstreamFile, ts);
      if (kind !== localKind || kind !== upstreamKind) return;

      const baseText = translatableTokenText(baseNode, baseFile, kind);
      const localText = translatableTokenText(localNode, localFile, kind);
      const upstreamText = translatableTokenText(
        upstreamNode,
        upstreamFile,
        kind,
      );
      if (
        baseText !== upstreamText ||
        localText === baseText ||
        !HAN_RE.test(localText)
      ) {
        return;
      }

      const baseRaw = tokenText(baseNode, baseFile);
      const localRaw = tokenText(localNode, localFile);
      if (localRaw === baseRaw || localRaw.includes("\0")) return;
      edits.push({
        start: upstreamNode.getStart(upstreamFile),
        end: upstreamNode.getEnd(),
        text: localRaw,
      });
      return;
    }

    if (isTrivia(baseNode.kind, ts)) return;
    const baseChildren = significantChildren(baseNode, baseFile, ts);
    const localChildren = significantChildren(localNode, localFile, ts);
    const upstreamChildren = significantChildren(
      upstreamNode,
      upstreamFile,
      ts,
    );
    if (baseChildren.length === 0) return;

    // 本地汉化可能误改对象键、属性访问等不可翻译 token；它们不应阻断
    // 同一文件里其他合法译文的迁移。结构形状一致时按位置对应，
    // 否则退回精确指纹对齐，避免把错误改动带入新上游源码。
    const localShapeMatches =
      baseChildren.length === localChildren.length &&
      shapeFingerprintFor(baseNode, baseFile) ===
        shapeFingerprintFor(localNode, localFile);
    const toLocal = localShapeMatches
      ? null
      : alignChildren(
          baseChildren,
          localChildren,
          fingerprintFor,
          baseFile,
          localFile,
        );
    const toUpstream = alignChildren(
      baseChildren,
      upstreamChildren,
      fingerprintFor,
      baseFile,
      upstreamFile,
    );

    for (let index = 0; index < baseChildren.length; index += 1) {
      const localIndex = localShapeMatches ? index : toLocal.get(index);
      const upstreamIndex = toUpstream.get(index);
      if (localIndex === undefined || upstreamIndex === undefined) continue;
      visitMigratableNode(
        baseChildren[index],
        localChildren[localIndex],
        upstreamChildren[upstreamIndex],
      );
    }
  }
}

function createNodeFingerprinter(ts) {
  const cache = new WeakMap();
  return (node, sourceFile) => {
    const cached = cache.get(node);
    if (cached) return cached;
    const hash = createHash("sha256");
    visitNode(node, node.parent, sourceFile, ts, hash);
    const value = hash.digest("hex");
    cache.set(node, value);
    return value;
  };
}

function createNodeShapeFingerprinter(ts) {
  const cache = new WeakMap();
  return (node, sourceFile) => {
    const cached = cache.get(node);
    if (cached) return cached;
    const hash = createHash("sha256");
    visitShapeNode(node, sourceFile, ts, hash);
    const value = hash.digest("hex");
    cache.set(node, value);
    return value;
  };
}

function visitShapeNode(node, sourceFile, ts, hash) {
  if (isTrivia(node.kind, ts) || node.kind === ts.SyntaxKind.EndOfFileToken) {
    return;
  }

  hash.update(`N${node.kind}[`);
  for (const child of node.getChildren(sourceFile)) {
    visitShapeNode(child, sourceFile, ts, hash);
  }
  hash.update("]");
}

function significantChildren(node, sourceFile, ts) {
  return node
    .getChildren(sourceFile)
    .filter(
      (child) =>
        !isTrivia(child.kind, ts) &&
        child.kind !== ts.SyntaxKind.EndOfFileToken,
    );
}

function alignChildren(
  baseChildren,
  otherChildren,
  fingerprintFor,
  baseFile,
  otherFile,
) {
  const mappings = new Map();
  if (baseChildren.length === 0 || otherChildren.length === 0) return mappings;

  const baseFingerprints = baseChildren.map((node) =>
    fingerprintFor(node, baseFile),
  );
  const otherFingerprints = otherChildren.map((node) =>
    fingerprintFor(node, otherFile),
  );

  if (
    baseFingerprints.length === otherFingerprints.length &&
    baseFingerprints.every((value, index) => value === otherFingerprints[index])
  ) {
    for (let index = 0; index < baseChildren.length; index += 1) {
      mappings.set(index, index);
    }
    return mappings;
  }

  const cellCount = (baseChildren.length + 1) * (otherChildren.length + 1);
  if (cellCount <= 4_000_000) {
    const columns = otherChildren.length + 1;
    const table = new Uint32Array(cellCount);
    for (let i = 1; i <= baseChildren.length; i += 1) {
      for (let j = 1; j <= otherChildren.length; j += 1) {
        const offset = i * columns + j;
        table[offset] =
          baseFingerprints[i - 1] === otherFingerprints[j - 1]
            ? table[(i - 1) * columns + j - 1] + 1
            : Math.max(table[(i - 1) * columns + j], table[i * columns + j - 1]);
      }
    }
    let i = baseChildren.length;
    let j = otherChildren.length;
    while (i > 0 && j > 0) {
      if (baseFingerprints[i - 1] === otherFingerprints[j - 1]) {
        mappings.set(i - 1, j - 1);
        i -= 1;
        j -= 1;
      } else if (table[(i - 1) * columns + j] >= table[i * columns + j - 1]) {
        i -= 1;
      } else {
        j -= 1;
      }
    }
    return mappings;
  }

  const occurrences = new Map();
  otherFingerprints.forEach((fingerprint, index) => {
    const indices = occurrences.get(fingerprint) ?? [];
    indices.push(index);
    occurrences.set(fingerprint, indices);
  });
  let cursor = 0;
  for (let i = 0; i < baseFingerprints.length; i += 1) {
    const indices = occurrences.get(baseFingerprints[i]) ?? [];
    const match = indices.find((index) => index >= cursor);
    if (match === undefined) continue;
    mappings.set(i, match);
    cursor = match + 1;
  }
  return mappings;
}

function translatableTokenKind(node, sourceFile, ts) {
  const parent = node.parent;
  if (node.kind === ts.SyntaxKind.JsxText) {
    return tokenText(node, sourceFile).trim() ? "jsx" : null;
  }
  if (
    node.kind === ts.SyntaxKind.StringLiteral ||
    node.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral
  ) {
    return stringBehavior(node, parent, ts) === "preserve"
      ? null
      : node.kind === ts.SyntaxKind.StringLiteral
        ? "string"
        : "templateLiteral";
  }
  if (
    node.kind === ts.SyntaxKind.TemplateHead ||
    node.kind === ts.SyntaxKind.TemplateMiddle ||
    node.kind === ts.SyntaxKind.TemplateTail
  ) {
    if (isTemplateTypePart(parent, ts)) return null;
    return node.kind === ts.SyntaxKind.TemplateHead
      ? "templateHead"
      : node.kind === ts.SyntaxKind.TemplateMiddle
        ? "templateMiddle"
        : "templateTail";
  }
  return null;
}

function translatableTokenText(node, sourceFile, kind) {
  if (kind === "jsx") return tokenText(node, sourceFile);
  return node.text ?? tokenText(node, sourceFile);
}

function collectTokens(node, sourceFile, ts, tokens) {
  if (isTrivia(node.kind, ts) || node.kind === ts.SyntaxKind.EndOfFileToken) {
    return;
  }

  const parent = node.parent;
  if (node.kind === ts.SyntaxKind.JsxText) {
    const text = tokenText(node, sourceFile);
    if (text.trim()) {
      tokens.push(makeToken(node, "jsx", text, sourceFile));
    }
  } else if (
    node.kind === ts.SyntaxKind.StringLiteral ||
    node.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral
  ) {
    if (stringBehavior(node, parent, ts) !== "preserve") {
      tokens.push(
        makeToken(
          node,
          node.kind === ts.SyntaxKind.StringLiteral ? "string" : "templateLiteral",
          node.text,
          sourceFile,
        ),
      );
    }
  } else if (
    node.kind === ts.SyntaxKind.TemplateHead ||
    node.kind === ts.SyntaxKind.TemplateMiddle ||
    node.kind === ts.SyntaxKind.TemplateTail
  ) {
    if (!isTemplateTypePart(parent, ts)) {
      const kind =
        node.kind === ts.SyntaxKind.TemplateHead
          ? "templateHead"
          : node.kind === ts.SyntaxKind.TemplateMiddle
            ? "templateMiddle"
            : "templateTail";
      tokens.push(makeToken(node, kind, node.text, sourceFile));
    }
  }

  for (const child of node.getChildren(sourceFile)) {
    collectTokens(child, sourceFile, ts, tokens);
  }
}

function makeToken(node, kind, text, sourceFile) {
  const start = node.getStart(sourceFile);
  const end = node.getEnd();
  return {
    kind,
    text,
    raw: sourceFile.text.slice(start, end),
    start,
    end,
    node,
  };
}

function visitNode(node, parent, sourceFile, ts, hash) {
  if (isTrivia(node.kind, ts) || node.kind === ts.SyntaxKind.EndOfFileToken) {
    return;
  }

  const isToken = node.kind >= ts.SyntaxKind.FirstToken && node.kind <= ts.SyntaxKind.LastToken;
  if (isToken) {
    updateToken(node, parent, sourceFile, ts, hash);
    return;
  }

  const open = `N${node.kind}[`;
  hash.update(open);
  for (const child of node.getChildren(sourceFile)) {
    visitNode(child, node, sourceFile, ts, hash);
  }
  hash.update("]");
}

function updateToken(node, parent, sourceFile, ts, hash) {
  const kind = node.kind;
  if (kind === ts.SyntaxKind.JsxText) {
    const text = tokenText(node, sourceFile);
    if (text.trim()) hash.update("JX|");
    return;
  }

  if (
    kind === ts.SyntaxKind.StringLiteral ||
    kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral
  ) {
    const text = node.text ?? tokenText(node, sourceFile);
    if (stringBehavior(node, parent, ts) === "preserve") {
      const token = `S${kind}:${JSON.stringify(text)}|`;
      hash.update(token);
    } else {
      hash.update(`S${kind}|`);
    }
    return;
  }

  if (
    kind === ts.SyntaxKind.TemplateHead ||
    kind === ts.SyntaxKind.TemplateMiddle ||
    kind === ts.SyntaxKind.TemplateTail
  ) {
    const text = node.text ?? tokenText(node, sourceFile);
    if (isTemplateTypePart(parent, ts)) {
      const token = `T${kind}:${JSON.stringify(text)}|`;
      hash.update(token);
    } else {
      hash.update(`T${kind}|`);
    }
    return;
  }

  if (kind === ts.SyntaxKind.RegularExpressionLiteral) {
    hash.update(`RX${JSON.stringify(tokenText(node, sourceFile))}|`);
    return;
  }

  if (
    kind === ts.SyntaxKind.NumericLiteral ||
    kind === ts.SyntaxKind.BigIntLiteral
  ) {
    const token = `L${tokenText(node, sourceFile)}|`;
    hash.update(token);
    return;
  }

  if (kind === ts.SyntaxKind.Identifier || kind === ts.SyntaxKind.PrivateIdentifier) {
    const text = tokenText(node, sourceFile);
    const token = `I${text.length}:${text}|`;
    hash.update(token);
    return;
  }

  const token = `T${kind}:${tokenText(node, sourceFile)}|`;
  hash.update(token);
}

function tokenText(node, sourceFile) {
  return sourceFile.text.slice(node.getStart(sourceFile), node.getEnd());
}

function isTrivia(kind, ts) {
  return (
    kind === ts.SyntaxKind.WhitespaceTrivia ||
    kind === ts.SyntaxKind.NewLineTrivia ||
    kind === ts.SyntaxKind.SingleLineCommentTrivia ||
    kind === ts.SyntaxKind.MultiLineCommentTrivia ||
    kind === ts.SyntaxKind.ShebangTrivia ||
    kind === ts.SyntaxKind.ConflictMarkerTrivia
  );
}

function stringBehavior(node, parent, ts) {
  if (!parent) return "ignore";

  if (
    (ts.isImportDeclaration(parent) && parent.moduleSpecifier === node) ||
    (ts.isExportDeclaration(parent) && parent.moduleSpecifier === node) ||
    (ts.isExternalModuleReference(parent) && parent.expression === node) ||
    (ts.isLiteralTypeNode(parent) && parent.literal === node) ||
    (ts.isExpressionStatement(parent) && parent.expression === node) ||
    (ts.isImportSpecifier(parent) &&
      (parent.propertyName === node || parent.name === node)) ||
    (ts.isExportSpecifier(parent) &&
      (parent.propertyName === node || parent.name === node)) ||
    (ts.isImportAttribute(parent) && parent.value === node) ||
    (ts.isEnumMember(parent) && parent.initializer === node) ||
    (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) ||
    (ts.isComputedPropertyName(parent) && parent.expression === node) ||
    (ts.isCaseClause(parent) && parent.expression === node) ||
    (ts.isBinaryExpression(parent) &&
      isEqualityOperator(parent.operatorToken.kind, ts) &&
      (parent.left === node || parent.right === node))
  ) {
    return "preserve";
  }

  if (
    ts.isCallExpression(parent) &&
    parent.arguments[0] === node &&
    (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(parent.expression) && parent.expression.text === "require"))
  ) {
    return "preserve";
  }

  if (isPropertyNameToken(node, parent, ts)) return "preserve";
  return "ignore";
}

function isEqualityOperator(kind, ts) {
  return (
    kind === ts.SyntaxKind.EqualsEqualsToken ||
    kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
  );
}

function isPropertyNameToken(node, parent, ts) {
  if (!parent) return false;

  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;

  if (
    parent.name === node &&
    (ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent))
  ) {
    return true;
  }

  return false;
}

function isTemplateTypePart(parent, ts) {
  if (!parent) return false;
  return ts.isTemplateLiteralTypeNode?.(parent) || ts.isTemplateLiteralTypeSpan?.(parent);
}
