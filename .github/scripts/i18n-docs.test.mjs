import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isDockerInput } from "./docker-input-hash.mjs";

const REPOSITORY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const REMARK_MODULES =
  process.env.I18N_TEST_REMARK_MODULES || REPOSITORY;

function command(cwd, executable, args, options = {}) {
  const result = spawnSync(executable, args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      I18N_REMARK_MODULES: REMARK_MODULES,
      ...options.env,
    },
    maxBuffer: 32 * 1024 * 1024,
  });
  if (!options.allowFailure && result.status !== 0) {
    throw new Error(
      `${executable} ${args.join(" ")} failed (${result.status}):\n${result.stderr}\n${result.stdout}`,
    );
  }
  return result;
}

function git(repo, ...args) {
  return command(repo, "git", args).stdout.trim();
}

function writeChanges(root, changes) {
  for (const [relativePath, value] of Object.entries(changes)) {
    const fullPath = path.join(root, relativePath);
    if (value === null) {
      fs.rmSync(fullPath, { force: true });
      continue;
    }
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, value);
  }
}

function commitChanges(root, message) {
  git(root, "add", "-A");
  const changed = command(root, "git", ["diff", "--cached", "--quiet"], {
    allowFailure: true,
  }).status;
  if (changed !== 0) git(root, "commit", "-m", message);
  return git(root, "rev-parse", "HEAD");
}

function installScripts(root) {
  const target = path.join(root, ".github/scripts");
  fs.cpSync(path.join(REPOSITORY, ".github/scripts"), target, {
    recursive: true,
  });
  fs.mkdirSync(path.join(root, ".github/codex"), { recursive: true });
  for (const name of ["i18n-docs.prompt.md", "i18n-docs-output.schema.json"]) {
    fs.copyFileSync(
      path.join(REPOSITORY, ".github/codex", name),
      path.join(root, ".github/codex", name),
    );
  }
}

function createFixture({
  baseDocs,
  localDocs = baseDocs,
  upstreamDocs = baseDocs,
  baseCode = { "src/app.ts": "export const app = true;\n" },
  localCode = baseCode,
  upstreamCode = baseCode,
}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "i18n-docs-test-"));
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "test");
  git(repo, "config", "user.email", "test@example.com");
  writeChanges(repo, {
    "package.json": '{"name":"fixture","private":true}\n',
    ...baseDocs,
    ...baseCode,
  });
  const base = commitChanges(repo, "base upstream");

  git(repo, "switch", "-c", "upstream-fixture", base);
  writeChanges(repo, { ...upstreamDocs, ...upstreamCode });
  const upstream = commitChanges(repo, "upstream update");

  git(repo, "switch", "main");
  writeChanges(repo, { ...localDocs, ...localCode });
  const local = commitChanges(repo, "local translation snapshot");
  installScripts(repo);
  return { repo, base, upstream, local };
}

function docs(repo, args, options = {}) {
  return command(
    repo,
    process.execPath,
    [".github/scripts/i18n-docs.mjs", ...args],
    options,
  );
}

function docsJson(repo, args, options = {}) {
  const result = docs(repo, args, options);
  const output = result.stdout.trim();
  try {
    return JSON.parse(output);
  } catch {
    const lines = output.split("\n");
    return JSON.parse(lines.at(-1));
  }
}

function merge(repo, base, upstream, local) {
  return docsJson(repo, [
    "merge",
    "--base",
    base,
    "--upstream",
    upstream,
    "--source-main",
    local,
  ]);
}

function fakePart(part) {
  return part
    .split(/(@@I18N_KEEP_\d+@@)/gu)
    .map((chunk) =>
      chunk.startsWith("@@I18N_KEEP_") ? chunk : chunk.replace(/[A-Za-z]+/gu, "译"),
    )
    .join("");
}

function responseFor(batch, transform = fakePart, decision = "translated") {
  return {
    translations: batch.blocks.map((block) => ({
      id: block.id,
      parts: block.sourceParts.map(transform),
      decision,
    })),
  };
}

function prepare(repo, maxFiles = 4) {
  const batchPath = path.join(repo, ".batch.json");
  const result = docsJson(repo, [
    "prepare",
    "--out",
    batchPath,
    "--max-files",
    String(maxFiles),
    "--max-chars",
    "12000",
  ]);
  return {
    ...result,
    path: batchPath,
    data: JSON.parse(fs.readFileSync(batchPath, "utf8")),
  };
}

function apply(repo, batch, response, base, upstream) {
  const responsePath = path.join(repo, ".response.json");
  fs.writeFileSync(responsePath, JSON.stringify(response));
  return docsJson(repo, [
    "apply",
    "--response",
    responsePath,
    "--batch",
    batch.path,
    "--base",
    base,
    "--upstream",
    upstream,
  ]);
}

function translateAll(repo, batch, base, upstream) {
  const response = responseFor(batch.data);
  return apply(repo, batch, response, base, upstream);
}

test("repeated unchanged sync has zero changes and zero model input", () => {
  const fixture = createFixture({
    baseDocs: { "docs/guide.md": "# Guide\n\nHello world.\n" },
    localDocs: { "docs/guide.md": "# 指南\n\n你好世界。\n" },
  });
  const first = merge(
    fixture.repo,
    fixture.base,
    fixture.upstream,
    fixture.local,
  );
  assert.equal(first.pendingBlocks, 0);
  const second = merge(
    fixture.repo,
    fixture.base,
    fixture.upstream,
    fixture.local,
  );
  assert.equal(second.changedFiles, 0);
  assert.equal(second.cacheChanged, false);
  assert.equal(second.pendingChanged, false);
  assert.equal(prepare(fixture.repo).selectedBlocks, 0);
  assert.equal(
    docsJson(fixture.repo, ["validate", "--upstream", fixture.upstream])
      .failures,
    0,
  );
});

test("repeated full-tree upstream sync converges without touching translations", () => {
  const fixture = createFixture({
    baseDocs: {
      "docs/guide.md": "# Guide\n\nHello world.\n",
      "scripts/README.md": "# Tools\n\nRun it.\n",
    },
    localDocs: {
      "docs/guide.md": "# 指南\n\n你好世界。\n",
      "scripts/README.md": "# 工具\n\n运行它。\n",
    },
  });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = JSON.parse(
      command(fixture.repo, process.execPath, [
        ".github/scripts/sync-upstream-tree.mjs",
        fixture.upstream,
      ]).stdout,
    );
    assert.equal(result.deleted, 0);
    assert.equal(result.written, 0);
    assert.match(
      fs.readFileSync(path.join(fixture.repo, "docs/guide.md"), "utf8"),
      /指南/u,
    );
    assert.match(
      fs.readFileSync(path.join(fixture.repo, "scripts/README.md"), "utf8"),
      /工具/u,
    );
  }
});

test("upstream workflow drift blocks synchronization", () => {
  const fixture = createFixture({
    baseDocs: { "docs/guide.md": "# Guide\n\nHello.\n" },
    localDocs: { "docs/guide.md": "# 指南\n\n你好。\n" },
    localCode: {
      "src/app.ts": "export const app = true;\n",
      ".github/workflows/test.yml": "name: local override\n",
    },
  });
  const result = command(
    fixture.repo,
    process.execPath,
    [".github/scripts/sync-upstream-tree.mjs", fixture.upstream],
    { allowFailure: true },
  );
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}\n${result.stderr}`, /test\.yml/u);
  assert.match(`${result.stdout}\n${result.stderr}`, /必须重新适配/u);
});

test("document changes only queue the changed paragraph", () => {
  const fixture = createFixture({
    baseDocs: {
      "docs/guide.md": "# Guide\n\nStable sentence.\n\nOld sentence.\n",
    },
    localDocs: {
      "docs/guide.md": "# 指南\n\n稳定句子。\n\n旧句子。\n",
    },
    upstreamDocs: {
      "docs/guide.md": "# Guide\n\nStable sentence.\n\nNew sentence.\n",
    },
  });
  const result = merge(
    fixture.repo,
    fixture.base,
    fixture.upstream,
    fixture.local,
  );
  assert.equal(result.pendingBlocks, 1);
  const batch = prepare(fixture.repo);
  assert.equal(batch.selectedBlocks, 1);
  assert.match(batch.data.blocks[0].sourceParts.join(" "), /New sentence/u);
  assert.doesNotMatch(JSON.stringify(batch.data), /Stable sentence/u);
  const output = fs.readFileSync(
    path.join(fixture.repo, "docs/guide.md"),
    "utf8",
  );
  assert.match(output, /稳定句子/u);
  assert.match(output, /New sentence/u);
  const applied = translateAll(
    fixture.repo,
    batch,
    fixture.base,
    fixture.upstream,
  );
  assert.equal(applied.remainingPending, 0);
  assert.match(
    fs.readFileSync(path.join(fixture.repo, "docs/guide.md"), "utf8"),
    /译 译\./u,
  );
});

test("README in scripts is preserved and upstream docs-only hash is stable", () => {
  const fixture = createFixture({
    baseDocs: {
      "scripts/README.md": "# Script\n\nUse it.\n",
      "docs/guide.md": "# Guide\n\nBody.\n",
    },
    localDocs: {
      "scripts/README.md": "# 脚本\n\n使用它。\n",
      "docs/guide.md": "# 指南\n\n正文。\n",
    },
    upstreamDocs: {
      "scripts/README.md": "# Script\n\nUse it.\n",
      "docs/guide.md": "# Guide\n\nChanged body.\n",
    },
    upstreamCode: { "src/app.ts": "export const app = true;\n" },
  });
  const result = merge(
    fixture.repo,
    fixture.base,
    fixture.upstream,
    fixture.local,
  );
  assert.equal(result.pendingBlocks, 1);
  assert.match(
    fs.readFileSync(
      path.join(fixture.repo, "scripts/README.md"),
      "utf8",
    ),
    /使用它/u,
  );
  const scope = JSON.parse(
    command(fixture.repo, process.execPath, [
      ".github/scripts/change-scope.mjs",
      fixture.base,
      fixture.upstream,
    ]).stdout,
  );
  assert.equal(scope.codeChanged, false);
  assert.equal(scope.docsChanged, true);
  const baseHash = command(fixture.repo, process.execPath, [
    ".github/scripts/docker-input-hash.mjs",
    fixture.base,
  ]).stdout.split(" ")[0];
  const upstreamHash = command(fixture.repo, process.execPath, [
    ".github/scripts/docker-input-hash.mjs",
    fixture.upstream,
  ]).stdout.split(" ")[0];
  assert.equal(baseHash, upstreamHash);
});

test("code-only upstream update has no translation work", () => {
  const fixture = createFixture({
    baseDocs: { "docs/guide.md": "# Guide\n\nHello.\n" },
    localDocs: { "docs/guide.md": "# 指南\n\n你好。\n" },
    upstreamCode: { "src/app.ts": "export const app = 2;\n" },
  });
  const scope = JSON.parse(
    command(fixture.repo, process.execPath, [
      ".github/scripts/change-scope.mjs",
      fixture.base,
      fixture.upstream,
    ]).stdout,
  );
  assert.equal(scope.codeChanged, true);
  assert.equal(scope.docsChanged, false);
  const result = merge(
    fixture.repo,
    fixture.base,
    fixture.upstream,
    fixture.local,
  );
  assert.equal(result.pendingBlocks, 0);
  assert.equal(prepare(fixture.repo).selectedBlocks, 0);
});

test("upstream commit added during a run is left for the next run", () => {
  const fixture = createFixture({
    baseDocs: { "docs/guide.md": "# Guide\n\nHello.\n" },
    localDocs: { "docs/guide.md": "# 指南\n\n你好。\n" },
  });
  merge(fixture.repo, fixture.base, fixture.upstream, fixture.local);
  git(fixture.repo, "add", "-A");
  const tree = git(fixture.repo, "write-tree");
  const snapshot = git(
    fixture.repo,
    "commit-tree",
    tree,
    "-p",
    fixture.upstream,
    "-m",
    "snapshot",
  );
  git(fixture.repo, "switch", "upstream-fixture");
  writeChanges(fixture.repo, {
    "src/app.ts": "export const app = 3;\n",
  });
  git(fixture.repo, "add", "src/app.ts");
  git(fixture.repo, "commit", "-m", "upstream advanced mid-run");
  const advanced = git(fixture.repo, "rev-parse", "HEAD");
  git(fixture.repo, "switch", "main");
  assert.equal(git(fixture.repo, "rev-parse", `${snapshot}^`), fixture.upstream);
  const nextScope = JSON.parse(
    command(fixture.repo, process.execPath, [
      path.join(REPOSITORY, ".github/scripts/change-scope.mjs"),
      snapshot,
      advanced,
    ]).stdout,
  );
  assert.equal(nextScope.codeChanged, true);
});

test("stale force-with-lease never overwrites a concurrent remote commit", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "i18n-lease-test-"));
  const remote = path.join(root, "remote.git");
  command(root, "git", ["init", "--bare", "-b", "main", remote]);
  const writer = path.join(root, "writer");
  command(root, "git", ["clone", remote, writer]);
  git(writer, "config", "user.name", "writer");
  git(writer, "config", "user.email", "writer@example.com");
  writeChanges(writer, { "docs/guide.md": "# Guide\n\nHello.\n" });
  git(writer, "add", "-A");
  git(writer, "commit", "-m", "base");
  git(writer, "push", "origin", "HEAD:refs/heads/main");
  const expected = git(writer, "rev-parse", "HEAD");

  const concurrent = path.join(root, "concurrent");
  command(root, "git", ["clone", remote, concurrent]);
  git(concurrent, "config", "user.name", "concurrent");
  git(concurrent, "config", "user.email", "concurrent@example.com");
  writeChanges(concurrent, { "src/app.ts": "export const app = 4;\n" });
  git(concurrent, "add", "-A");
  git(concurrent, "commit", "-m", "concurrent commit");
  git(concurrent, "push", "origin", "HEAD:refs/heads/main");
  const concurrentSha = git(concurrent, "rev-parse", "HEAD");

  writeChanges(writer, { "docs/guide.md": "# 指南\n\n你好。\n" });
  git(writer, "add", "-A");
  git(writer, "commit", "-m", "stale snapshot");
  const pushed = command(
    writer,
    "git",
    [
      "push",
      `--force-with-lease=refs/heads/main:${expected}`,
      "origin",
      "HEAD:refs/heads/main",
    ],
    { allowFailure: true },
  );
  assert.notEqual(pushed.status, 0);
  assert.equal(git(remote, "rev-parse", "refs/heads/main"), concurrentSha);
});

test("pure documentation updates do not enter app build or image workflows", () => {
  const fixture = createFixture({
    baseDocs: { "docs/guide.md": "# Guide\n\nHello.\n" },
    upstreamDocs: { "docs/guide.md": "# Guide\n\nHello updated.\n" },
  });
  const scope = JSON.parse(
    command(
      fixture.repo,
      process.execPath,
      [
        ".github/scripts/change-scope.mjs",
        fixture.base,
        fixture.upstream,
      ],
      { cwd: fixture.repo },
    ).stdout,
  );
  assert.equal(scope.docsChanged, true);
  assert.equal(scope.codeChanged, false);
  const buildCheck = fs.readFileSync(
    path.join(REPOSITORY, ".github/workflows/build-check.yml"),
    "utf8",
  );
  assert.match(buildCheck, /"!apps\/web\/\*\*\/\*\.md"/u);
  assert.doesNotMatch(buildCheck, /"docs\/\*\*"/u);
  const publishGhcr = fs.readFileSync(
    path.join(REPOSITORY, ".github/workflows/publish-ghcr.yml"),
    "utf8",
  );
  assert.doesNotMatch(publishGhcr, /\n {2}push:/u);
});

test("upstream database and test script changes invalidate validation stamp", () => {
  const fixture = createFixture({
    baseDocs: { "docs/guide.md": "# Guide\n\nHello.\n" },
    baseCode: {
      "prisma/schema.prisma":
        'datasource db { provider = "postgresql" }\n',
      "scripts/test-db.sh": "#!/bin/sh\npnpm test:db\n",
    },
  });
  const initial = docsJson(fixture.repo, [
    "validation-key",
    "--target",
    fixture.upstream,
  ]);
  assert.equal(initial.required, true);
  docsJson(fixture.repo, [
    "mark-validation",
    "--target",
    fixture.upstream,
  ]);
  assert.equal(
    docsJson(fixture.repo, [
      "validation-key",
      "--target",
      fixture.upstream,
    ]).required,
    false,
  );
  git(fixture.repo, "switch", "upstream-fixture");
  writeChanges(fixture.repo, {
    "prisma/schema.prisma":
      'datasource db { provider = "postgresql" }\nmodel Mail { id String @id }\n',
    "scripts/test-db.sh": "#!/bin/sh\npnpm test:db --changed\n",
  });
  git(fixture.repo, "add", "prisma/schema.prisma", "scripts/test-db.sh");
  git(fixture.repo, "commit", "-m", "upstream db config changed");
  const updated = git(fixture.repo, "rev-parse", "HEAD");
  git(fixture.repo, "switch", "main");
  const next = docsJson(fixture.repo, [
    "validation-key",
    "--target",
    updated,
  ]);
  assert.equal(next.required, true);
  assert.notEqual(next.codeFingerprint, initial.codeFingerprint);
});

test("dry_run guards every step with remote side effects", () => {
  const localize = fs.readFileSync(
    path.join(REPOSITORY, ".github/workflows/localize-zh.yml"),
    "utf8",
  );
  assert.match(
    localize,
    /id: persist\n\s+if: [^\n]*inputs\.dry_run != true/u,
  );
  assert.match(
    localize,
    /- name: 在轮次预算内安排下一轮\n\s+if: [^\n]*inputs\.dry_run != true/u,
  );
  assert.match(
    localize,
    /id: publish\n\s+if: [^\n]*inputs\.dry_run != true/u,
  );
  assert.match(
    localize,
    /id: ghcr_trigger\n\s+if: steps\.publish\.outputs\.published == 'true'/u,
  );
  assert.match(
    localize,
    /- name: 清理临时分支\n\s+if: steps\.publish\.outputs\.published == 'true'/u,
  );
});

test("moved and whitespace-changed documents reuse translations", () => {
  const fixture = createFixture({
    baseDocs: { "docs/old.md": "# Guide\n\nHello world.\n" },
    localDocs: { "docs/old.md": "# 指南\n\n你好世界。\n" },
    upstreamDocs: {
      "docs/old.md": null,
      "docs/new.md": "\n# Guide\n\nHello   world.\n\n",
    },
  });
  const result = merge(
    fixture.repo,
    fixture.base,
    fixture.upstream,
    fixture.local,
  );
  assert.equal(result.pendingBlocks, 0);
  assert.equal(fs.existsSync(path.join(fixture.repo, "docs/old.md")), false);
  const output = fs.readFileSync(
    path.join(fixture.repo, "docs/new.md"),
    "utf8",
  );
  assert.match(output, /指南/u);
  assert.match(output, /你好世界/u);
});

test("partial response keeps progress and retries only unresolved blocks", () => {
  const fixture = createFixture({
    baseDocs: { "docs/guide.md": "First paragraph.\n\nSecond paragraph.\n" },
    localDocs: { "docs/guide.md": "First paragraph.\n\nSecond paragraph.\n" },
  });
  merge(fixture.repo, fixture.base, fixture.upstream, fixture.local);
  const batch = prepare(fixture.repo);
  assert.equal(batch.selectedBlocks, 2);
  const partial = {
    translations: [responseFor(batch.data).translations[0]],
  };
  const applied = apply(
    fixture.repo,
    batch,
    partial,
    fixture.base,
    fixture.upstream,
  );
  assert.equal(applied.accepted, 1);
  assert.equal(applied.remainingPending, 1);
  const status = docsJson(fixture.repo, ["status"]);
  assert.equal(status.noProgressCalls, 0);
  const next = prepare(fixture.repo);
  assert.equal(next.selectedBlocks, 1);
  assert.equal(
    translateAll(fixture.repo, next, fixture.base, fixture.upstream)
      .remainingPending,
    0,
  );
});

test("missing decision and single-part strings are normalized mechanically", () => {
  const fixture = createFixture({
    baseDocs: { "docs/guide.md": "First paragraph.\n\nSecond paragraph.\n" },
    localDocs: { "docs/guide.md": "First paragraph.\n\nSecond paragraph.\n" },
  });
  merge(fixture.repo, fixture.base, fixture.upstream, fixture.local);
  const batch = prepare(fixture.repo);
  const response = {
    translations: batch.data.blocks.map((block, index) => ({
      id: block.id,
      parts:
        index === 0
          ? [fakePart(block.sourceParts[0])]
          : fakePart(block.sourceParts[0]),
    })),
  };
  const applied = apply(
    fixture.repo,
    batch,
    response,
    fixture.base,
    fixture.upstream,
  );
  assert.equal(applied.accepted, 2);
  assert.equal(applied.rejectionsByReason && Object.keys(applied.rejectionsByReason).length, 0);
  assert.equal(applied.remainingPending, 0);
});

test("failed retry batches do not block fresh translation work", () => {
  const fixture = createFixture({
    baseDocs: {
      "docs/guide.md":
        "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n",
    },
    localDocs: {
      "docs/guide.md":
        "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n",
    },
  });
  merge(fixture.repo, fixture.base, fixture.upstream, fixture.local);
  const first = prepare(fixture.repo, 1);
  assert.match(first.data.blocks[0].sourceParts.join(""), /First paragraph/u);
  command(fixture.repo, process.execPath, [
    ".github/scripts/i18n-docs.mjs",
    "failure",
    "--batch",
    first.path,
    "--reason",
    "model_output_validation_failed",
  ]);
  const second = prepare(fixture.repo, 1);
  assert.match(second.data.blocks[0].sourceParts.join(""), /Second paragraph/u);
});

test("two failed calls stop retry and preserve pending state", () => {
  const fixture = createFixture({
    baseDocs: { "docs/guide.md": "First paragraph.\n" },
    localDocs: { "docs/guide.md": "First paragraph.\n" },
  });
  merge(fixture.repo, fixture.base, fixture.upstream, fixture.local);
  const batch = prepare(fixture.repo);
  command(
    fixture.repo,
    process.execPath,
    [
      ".github/scripts/i18n-docs.mjs",
      "failure",
      "--batch",
      batch.path,
      "--reason",
      "timeout",
    ],
  );
  command(
    fixture.repo,
    process.execPath,
    [
      ".github/scripts/i18n-docs.mjs",
      "failure",
      "--batch",
      batch.path,
      "--reason",
      "timeout",
    ],
  );
  assert.equal(prepare(fixture.repo).selectedBlocks, 0);
  const status = docsJson(fixture.repo, ["status"]);
  assert.equal(status.pendingBlocks, 1);
  assert.equal(status.noProgressCalls, 2);
  assert.equal(status.needsReview, 1);
  docsJson(fixture.repo, [
    "validate",
    "--upstream",
    fixture.upstream,
    "--allow-pending",
  ]);
  assert.equal(
    docs(
      fixture.repo,
      ["validate", "--upstream", fixture.upstream],
      { allowFailure: true },
    ).status,
    1,
  );
});

test("complex Markdown and MDX keeps structure, targets, code, and formatting", () => {
  const baseSource = [
    "---",
    "title: Guide",
    "count: 42",
    "---",
    "",
    "# Guide",
    "",
    "**Features:** Fast and safe.",
    "",
    "| Name | Value |",
    "| --- | --- |",
    "| Mode | Strict |",
    "",
    "- [Docs](https://example.com/a) use `pnpm test`",
    "- ![Logo](/logo.png)",
    "",
    "```sh",
    'echo "Do not translate"',
    "```",
    "",
    '<Callout type="tip" count={42}>',
    "Hello inside callout.",
    "</Callout>",
    "",
  ].join("\n");
  const localSource = baseSource
    .replace("# Guide", "# 指南")
    .replace("**Features:** Fast and safe.", "**功能：**快速且安全。")
    .replace("| Name | Value |", "| 名称 | 值 |")
    .replace("| Mode | Strict |", "| 模式 | 严格 |")
    .replace("[Docs]", "[文档]")
    .replace("Hello inside callout.", "提示内部。");
  const fixture = createFixture({
    baseDocs: { "docs/complex.mdx": baseSource },
    localDocs: { "docs/complex.mdx": localSource },
  });
  const result = merge(
    fixture.repo,
    fixture.base,
    fixture.upstream,
    fixture.local,
  );
  assert.equal(result.pendingBlocks, 0);
  const output = fs.readFileSync(
    path.join(fixture.repo, "docs/complex.mdx"),
    "utf8",
  );
  assert.match(output, /\*\*功能\*\*：快速且安全/u);
  assert.doesNotMatch(output, /\*\*功能：\*\*/u);
  assert.match(output, /https:\/\/example\.com\/a/u);
  assert.match(output, /!\[Logo\]\(\/logo\.png\)/u);
  assert.match(output, /echo "Do not translate"/u);
  assert.match(output, /<Callout type="tip" count=\{42\}>/u);
  assert.match(output, /title: Guide/u);
  assert.match(output, /\| 名称 \| 值 \|/u);
  assert.equal(
    docsJson(fixture.repo, ["validate", "--upstream", fixture.upstream])
      .failures,
    0,
  );
});

test("translated parts preserve structural boundary whitespace", () => {
  const source = [
    "Open http://localhost:3000/mail and continue.",
    "",
    "See **Contributing Guide** for details.",
    "",
  ].join("\n");
  const fixture = createFixture({
    baseDocs: { "docs/boundaries.md": source },
    localDocs: { "docs/boundaries.md": source },
  });
  const merged = merge(
    fixture.repo,
    fixture.base,
    fixture.upstream,
    fixture.local,
  );
  assert.equal(merged.pendingBlocks, 2);
  const batch = prepare(fixture.repo);
  const result = apply(
    fixture.repo,
    batch,
    responseFor(batch.data, (part) => fakePart(part).trim()),
    fixture.base,
    fixture.upstream,
  );
  assert.equal(result.remainingPending, 0);
  const output = fs.readFileSync(
    path.join(fixture.repo, "docs/boundaries.md"),
    "utf8",
  );
  assert.match(output, /http:\/\/localhost:3000\/mail 译/u);
  assert.match(output, /\*\*[^*]+\*\*/u);
  assert.doesNotMatch(output, /http:\/\/localhost:3000\/mail译/u);
  assert.equal(
    docsJson(fixture.repo, ["validate", "--upstream", fixture.upstream])
      .failures,
    0,
  );
});

test("valid bold punctuation and code examples are not rewritten", () => {
  const baseSource = [
    "**Attention!** Read the rest.",
    "",
    "Use `**Code:**` literally.",
    "",
    "```md",
    "**Example:** keep this raw.",
    "```",
    "",
    '<p align="center"><a href="https://example.com">Website</a></p>',
    "",
  ].join("\n");
  const localSource = [
    "**注意！** 阅读其余内容。",
    "",
    "按字面使用 `**Code:**`。",
    "",
    "```md",
    "**Example:** keep this raw.",
    "```",
    "",
    '<p align="center"><a href="https://example.com">网站</a></p>',
    "",
  ].join("\n");
  const fixture = createFixture({
    baseDocs: { "docs/formatting.md": baseSource },
    localDocs: { "docs/formatting.md": localSource },
  });
  merge(fixture.repo, fixture.base, fixture.upstream, fixture.local);
  const output = fs.readFileSync(
    path.join(fixture.repo, "docs/formatting.md"),
    "utf8",
  );
  assert.equal(output, localSource);
  assert.equal(
    docsJson(fixture.repo, ["validate", "--upstream", fixture.upstream])
      .failures,
    0,
  );
});

test("Docker fingerprint includes copied scripts and ignores docs and automation", () => {
  assert.equal(
    isDockerInput("scripts/pnpm-install-without-desktop.sh"),
    true,
  );
  assert.equal(isDockerInput(".dockerignore"), true);
  assert.equal(isDockerInput("apps/desktop/package.json"), true);
  assert.equal(isDockerInput("apps/desktop/src/main.ts"), false);
  assert.equal(isDockerInput("docs/guide.md"), false);
  assert.equal(isDockerInput(".github/scripts/docker-input-hash.mjs"), false);
});

test("protected tokens, secrets, base64, images, and logs never enter model batch", () => {
  const secret = `sk-${"1234567890".repeat(3)}`;
  const base64 = `data:image/png;base64,${"A".repeat(180)}`;
  const baseSource = [
    "Use API_TOKEN and run pnpm test at https://example.com/docs.",
    "",
    `Token example ${secret}.`,
    "",
    `${base64}`,
    "",
    "![Logo](/private/logo.png)",
    "",
    "```txt",
    "Do not translate this code block.",
    "```",
    "",
    "Log example:",
    "",
    "2026-01-01T12:00:00Z ERROR failed secret stream",
    "",
  ].join("\n");
  const fixture = createFixture({
    baseDocs: { "docs/private.md": baseSource },
    localDocs: { "docs/private.md": baseSource },
  });
  const result = merge(
    fixture.repo,
    fixture.base,
    fixture.upstream,
    fixture.local,
  );
  assert.ok(result.rejected >= 2);
  const pendingText = fs.readFileSync(
    path.join(fixture.repo, ".github/i18n-doc-pending.json"),
    "utf8",
  );
  assert.ok(!pendingText.includes(secret));
  assert.doesNotMatch(pendingText, /data:image|AAAAAAA/u);
  assert.doesNotMatch(pendingText, /2026-01-01T12:00:00Z/u);
  const batch = prepare(fixture.repo);
  assert.equal(batch.selectedBlocks, 2);
  const batchText = JSON.stringify(batch.data);
  assert.match(batchText, /Use .*run .*example/u);
  assert.match(batchText, /Log example:/u);
  assert.ok(!batchText.includes(secret));
  assert.doesNotMatch(
    batchText,
    /data:image|AAAAAAA|Do not translate this code|2026-01-01T12:00:00Z/u,
  );
  const applied = translateAll(
    fixture.repo,
    batch,
    fixture.base,
    fixture.upstream,
  );
  assert.ok(applied.remainingPending >= 3);
});

test("unchanged is accepted only for non-prose labels", () => {
  const fixture = createFixture({
    baseDocs: { "docs/guide.md": "Inbox Zero\n\nTranslate this sentence.\n" },
    localDocs: { "docs/guide.md": "Inbox Zero\n\nTranslate this sentence.\n" },
  });
  merge(fixture.repo, fixture.base, fixture.upstream, fixture.local);
  const batch = prepare(fixture.repo);
  assert.equal(batch.selectedBlocks, 2);
  const response = {
    translations: batch.data.blocks.map((block) => ({
      id: block.id,
      parts: block.sourceParts,
      decision: "unchanged",
    })),
  };
  const put = batch.data.blocks.find((block) => block.sourceParts[0] === "Inbox Zero");
  response.translations = response.translations.filter((item) => item.id === put.id);
  const applied = apply(
    fixture.repo,
    batch,
    response,
    fixture.base,
    fixture.upstream,
  );
  assert.equal(applied.accepted, 1);
  assert.equal(applied.remainingPending, 1);
});

test("validation accepts unchanged non-prose labels without cache state", () => {
  const fixture = createFixture({
    baseDocs: { "docs/guide.md": "Azure OpenAI\n\nSlack\n" },
    localDocs: { "docs/guide.md": "Azure OpenAI\n\nSlack\n" },
  });
  merge(fixture.repo, fixture.base, fixture.upstream, fixture.local);
  fs.rmSync(path.join(fixture.repo, ".github/i18n-doc-pending.json"), {
    force: true,
  });
  fs.rmSync(path.join(fixture.repo, ".github/i18n-doc-cache.jsonl"), {
    force: true,
  });
  const validation = docsJson(fixture.repo, [
    "validate",
    "--upstream",
    fixture.upstream,
    "--allow-pending",
  ]);
  assert.equal(validation.failures, 0);
});

test("token metrics sum repeated incremental events without double counting snapshots", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "token-metrics-test-"));
  const log = path.join(repo, "events.jsonl");
  const metrics = path.join(repo, "metrics.jsonl");
  const usage = (input, cached, output, reasoning, total) => ({
    input_tokens: input,
    cached_input_tokens: cached,
    output_tokens: output,
    reasoning_output_tokens: reasoning,
    total_tokens: total,
  });
  const events = [
    {
      type: "token_count",
      info: {
        last_token_usage: usage(10, 2, 5, 1, 15),
        total_token_usage: usage(10, 2, 5, 1, 15),
      },
    },
    {
      type: "token_count",
      info: {
        last_token_usage: usage(4, 1, 2, 0, 6),
        total_token_usage: usage(14, 3, 7, 1, 21),
      },
    },
    { type: "turn.completed", usage: usage(5, 0, 3, 0, 8) },
  ];
  fs.writeFileSync(
    log,
    `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
  );
  command(
    REPOSITORY,
    process.execPath,
    [
      ".github/scripts/i18n-token-metrics.mjs",
      "--append",
      metrics,
      "--label",
      "area=docs batch=1",
      "--files",
      "2",
      "--changed",
      "1",
      log,
    ],
  );
  const record = JSON.parse(fs.readFileSync(metrics, "utf8").trim());
  assert.equal(record.tokens.input_tokens, 19);
  assert.equal(record.tokens.output_tokens, 10);
  assert.equal(record.tokens.cached_input_tokens, 3);
  assert.equal(record.tokens.reasoning_output_tokens, 1);
  assert.equal(record.tokens.total_tokens, 29);

  const emptyLog = path.join(repo, "empty.jsonl");
  const emptyMetrics = path.join(repo, "empty-metrics.jsonl");
  fs.writeFileSync(emptyLog, '{"type":"thread.started"}\n');
  command(
    REPOSITORY,
    process.execPath,
    [
      ".github/scripts/i18n-token-metrics.mjs",
      "--append",
      emptyMetrics,
      "--label",
      "area=docs batch=2",
      emptyLog,
    ],
  );
  const unknown = JSON.parse(fs.readFileSync(emptyMetrics, "utf8").trim());
  assert.equal(unknown.tokens, null);
  assert.equal(unknown.usage_known, false);

  const mixedLog = path.join(repo, "mixed.jsonl");
  const mixedMetrics = path.join(repo, "mixed-metrics.jsonl");
  const mixedEvents = [
    {
      type: "token_count",
      info: {
        last_token_usage: usage(10, 2, 5, 1, 15),
        total_token_usage: usage(10, 2, 5, 1, 15),
      },
    },
    {
      type: "turn.completed",
      usage: usage(10, 2, 5, 1, 15),
    },
    {
      type: "token_count",
      info: {
        last_token_usage: usage(4, 1, 2, 0, 6),
        total_token_usage: usage(14, 3, 7, 1, 21),
      },
    },
    {
      type: "turn.completed",
      usage: usage(4, 1, 2, 0, 6),
    },
    {
      type: "turn.completed",
      usage: usage(3, 0, 1, 0, 4),
    },
  ];
  fs.writeFileSync(
    mixedLog,
    `${mixedEvents.map((event) => JSON.stringify(event)).join("\n")}\n`,
  );
  command(
    REPOSITORY,
    process.execPath,
    [
      ".github/scripts/i18n-token-metrics.mjs",
      "--append",
      mixedMetrics,
      "--label",
      "area=docs batch=3",
      "--model-calls",
      "3",
      mixedLog,
    ],
  );
  const mixed = JSON.parse(fs.readFileSync(mixedMetrics, "utf8").trim());
  assert.equal(mixed.tokens.input_tokens, 17);
  assert.equal(mixed.tokens.output_tokens, 8);
  assert.equal(mixed.tokens.cached_input_tokens, 3);
  assert.equal(mixed.tokens.total_tokens, 25);
  assert.equal(mixed.uncached_input_tokens, 14);
  assert.equal(mixed.new_tokens, 22);

  const aggregateDir = path.join(repo, "aggregate");
  fs.mkdirSync(aggregateDir);
  fs.copyFileSync(metrics, path.join(aggregateDir, "known.jsonl"));
  fs.copyFileSync(emptyMetrics, path.join(aggregateDir, "unknown.jsonl"));
  const aggregate = command(
    REPOSITORY,
    process.execPath,
    [
      ".github/scripts/i18n-token-metrics.mjs",
      "--aggregate",
      aggregateDir,
    ],
  );
  assert.match(
    aggregate.stdout,
    /tokens=29\+unknown unknown_usage_batches=1/u,
  );
});

test("single commit and protected workflow invariants", () => {
  const fixture = createFixture({
    baseDocs: { "docs/guide.md": "# Guide\n\nHello.\n" },
    localDocs: { "docs/guide.md": "# 指南\n\n你好。\n" },
  });
  merge(fixture.repo, fixture.base, fixture.upstream, fixture.local);
  git(fixture.repo, "add", "-A");
  const tree = git(fixture.repo, "write-tree");
  const snapshot = git(
    fixture.repo,
    "commit-tree",
    tree,
    "-p",
    fixture.upstream,
    "-m",
    "snapshot",
  );
  assert.equal(
    git(fixture.repo, "rev-list", "--count", `${fixture.upstream}..${snapshot}`),
    "1",
  );
  assert.equal(git(fixture.repo, "rev-parse", `${snapshot}^`), fixture.upstream);

  const localize = fs.readFileSync(
    path.join(REPOSITORY, ".github/workflows/localize-zh.yml"),
    "utf8",
  );
  assert.match(
    localize,
    /force-with-lease="refs\/heads\/main:\$\{ORIGINAL_MAIN\}"/u,
  );
  assert.match(localize, /"\$current_remote" != "\$ORIGINAL_MAIN"/u);
  assert.match(localize, /exit 75/u);
  assert.match(localize, /pending_present=false/u);
  assert.match(localize, /i18n-docs\.mjs rebind/u);
  assert.match(
    localize,
    /id: remark_install\n\s+if: steps\.prepare\.outputs\.run_workflow == 'true' && steps\.prepare\.outputs\.need_docs == 'true' && steps\.prepare\.outputs\.blocked != 'true'/u,
  );
  assert.match(localize, /blocked="\$pending_blocked"/u);
  assert.match(localize, /blocks\.every\(\(block\) => block\.state === "needs_review"\)/u);
  assert.match(localize, /\[ "\$pending_present" != "true" \]/u);
  assert.match(localize, /id: persist\n\s+if: [^\n]*steps\.prepare\.outputs\.blocked != 'true'/u);
  assert.match(
    localize,
    /steps\.prepare\.outputs\.code_changed == 'true'/u,
  );
  assert.match(localize, /target="\$latest_target"/u);
  assert.match(localize, /inputs\.dry_run != true/u);
  assert.equal(
    localize.match(/inputs\.dry_run != true/gu)?.length,
    4,
  );
  assert.doesNotMatch(localize, /NEXT_ROUND:/u);
  assert.match(localize, /next_round=\$\(\(ROUND \+ 1\)\)/u);
  assert.equal(
    localize.match(/i18n-token-metrics\.mjs/gu)?.length,
    1,
  );
  const ghcr = fs.readFileSync(
    path.join(REPOSITORY, ".github/workflows/publish-ghcr.yml"),
    "utf8",
  );
  assert.doesNotMatch(ghcr, /^\s+push:/mu);
  assert.match(ghcr, /verify-validation --revision HEAD/u);
  assert.match(ghcr, /linux\/amd64/u);
  assert.match(ghcr, /linux\/arm64/u);
  assert.doesNotMatch(ghcr, /curl[^\n]*\|\|\s*true/u);
  const build = fs.readFileSync(
    path.join(REPOSITORY, ".github/workflows/build-check.yml"),
    "utf8",
  );
  assert.match(build, /!apps\/web\/\*\*\/\*\.md/u);
  const testWorkflow = fs.readFileSync(
    path.join(REPOSITORY, ".github/workflows/test.yml"),
    "utf8",
  );
  assert.match(testWorkflow, /if: false/u);
  const ciValidation = fs.readFileSync(
    path.join(REPOSITORY, ".github/scripts/ci-validation.sh"),
    "utf8",
  );
  assert.match(ciValidation, /--filter '!@inboxzero\/desktop'/u);
  const desktopRelease = fs.readFileSync(
    path.join(REPOSITORY, ".github/workflows/desktop-release.yml"),
    "utf8",
  );
  assert.match(desktopRelease, /if: false/u);
  const playwrightWorkflow = fs.readFileSync(
    path.join(REPOSITORY, ".github/workflows/playwright.yml"),
    "utf8",
  );
  assert.match(playwrightWorkflow, /MAIL_REQUIRE_ELECTRON: "0"/u);
});
