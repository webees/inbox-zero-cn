#!/usr/bin/env node
// 汇总 `codex exec --json` 事件流里的 token 用量。
//
// 用法：
//   node .github/scripts/i18n-token-metrics.mjs <codex.jsonl> [...]
//   node .github/scripts/i18n-token-metrics.mjs --summary <codex.jsonl> [...]
//   node .github/scripts/i18n-token-metrics.mjs --append <metrics.jsonl> \
//     --label "area=utils batch=1" --files 8 --changed 3 <codex.jsonl>
//   node .github/scripts/i18n-token-metrics.mjs --aggregate <metrics-dir> --summary
//
// codex CLI 会在 JSONL 流里输出 `token_count` 事件，其中
// `info.total_token_usage` 是会话累计快照，`info.last_token_usage` 是单轮增量。
// 有增量记录时逐轮求和，并对同一轮的 modern/legacy 事件去重；只有没有任何
// 增量记录时才回退到累计快照，避免重复累计或把快照重复计入。
import fs from "node:fs";

const USAGE_KEYS = [
  "input_tokens",
  "cached_input_tokens",
  "cache_write_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
  "total_tokens",
];

function emptyUsage() {
  return Object.fromEntries(USAGE_KEYS.map((key) => [key, 0]));
}

function addUsage(target, source) {
  for (const key of USAGE_KEYS) {
    const value = Number(source?.[key]);
    if (Number.isFinite(value)) target[key] += value;
  }
}

function usageSignature(usage) {
  return USAGE_KEYS.map((key) => Number(usage?.[key] ?? 0)).join(":");
}

function normalizedUsage(raw) {
  if (!raw || typeof raw !== "object") return null;
  const input = Number(
    raw.input_tokens ?? raw.prompt_tokens ?? raw.input_tokens_details?.input_tokens,
  );
  const output = Number(
    raw.output_tokens ??
      raw.completion_tokens ??
      raw.output_tokens_details?.output_tokens,
  );
  if (!Number.isFinite(input) && !Number.isFinite(output)) return null;
  const result = emptyUsage();
  result.input_tokens = Number.isFinite(input) ? input : 0;
  result.output_tokens = Number.isFinite(output) ? output : 0;
  result.cached_input_tokens = Number(
    raw.cached_input_tokens ??
      raw.input_tokens_details?.cached_tokens ??
      raw.prompt_tokens_details?.cached_tokens ??
      0,
  );
  result.cache_write_input_tokens = Number(
    raw.cache_write_input_tokens ??
      raw.input_tokens_details?.cache_write_tokens ??
      0,
  );
  result.reasoning_output_tokens = Number(
    raw.reasoning_output_tokens ??
      raw.output_tokens_details?.reasoning_tokens ??
      0,
  );
  const rawTotal = Number(raw.total_tokens);
  result.total_tokens = Number.isFinite(rawTotal)
    ? Math.max(rawTotal, result.input_tokens + result.output_tokens)
    : result.input_tokens + result.output_tokens;
  for (const key of USAGE_KEYS) {
    if (!Number.isFinite(result[key])) result[key] = 0;
  }
  return result;
}

function readTokenUsage(file) {
  const turnUsages = [];
  const legacyIncrementalUnits = [];
  const legacySnapshot = emptyUsage();
  let legacySnapshotKnown = false;
  let tokenCountEvents = 0;
  let lastAgentMessage = null;
  const errorItems = [];
  const rawSample = [];
  const tailSample = [];
  let lines = 0;

  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return {
      ...emptyUsage(),
      usage_known: false,
      token_count_events: 0,
      turn_usage_events: 0,
      parsed_lines: 0,
      error_items: [],
      last_agent_message: null,
      log_bytes: 0,
      file,
    };
  }

  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    lines += 1;
    if (rawSample.length < 3) rawSample.push(line.slice(0, 200));
    tailSample.push(line.slice(0, 200));
    if (tailSample.length > 5) tailSample.shift();
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event?.type === "token_count") {
      tokenCountEvents += 1;
      const info = event.info ?? {};
      const last = normalizedUsage(info.last_token_usage);
      if (last) {
        legacyIncrementalUnits.push(last);
      }
      const snapshot = normalizedUsage(info.total_token_usage);
      if (snapshot) {
        for (const key of USAGE_KEYS) {
          legacySnapshot[key] = Math.max(legacySnapshot[key], snapshot[key]);
        }
        legacySnapshotKnown = true;
      }
    } else if (event?.type === "turn.completed") {
      const usage = normalizedUsage(event.usage);
      if (usage) {
        turnUsages.push(usage);
      }
    }
    // 0 改动时把模型最后一段话带出来，方便排查"为什么什么都没改"
    if (event?.type === "agent_message" && typeof event.message === "string") {
      lastAgentMessage = event.message;
    } else if (
      event?.type === "item.completed" &&
      event.item?.type === "agent_message" &&
      typeof event.item.text === "string"
    ) {
      lastAgentMessage = event.item.text;
    }
    // codex 退出码非 0 时，真正的报错通常在 item.completed(type=error) 里
    if (
      event?.type === "item.completed" &&
      event.item?.type === "error" &&
      typeof event.item.message === "string"
    ) {
      errorItems.push(event.item.message);
    }
  }

  const usage = emptyUsage();
  let usageKnown = false;

  // A CLI may emit both token_count and turn.completed for one API call.
  // Pair identical usages first so those calls are counted once, while
  // distinct turns (for example a retry) are still added.
  const unmatchedLegacy = [...legacyIncrementalUnits];
  for (const modern of turnUsages) {
    const signature = usageSignature(modern);
    const duplicate = unmatchedLegacy.findIndex(
      (legacy) => usageSignature(legacy) === signature,
    );
    if (duplicate >= 0) {
      unmatchedLegacy.splice(duplicate, 1);
    }
    addUsage(usage, modern);
    usageKnown = true;
  }
  for (const legacy of unmatchedLegacy) {
    addUsage(usage, legacy);
    usageKnown = true;
  }

  if (legacySnapshotKnown) {
    if (!usageKnown) {
      Object.assign(usage, legacySnapshot);
      usageKnown = true;
    }
  }
  // 有些 provider 只给 input/output，不给 total_tokens，这里补一个有效总数
  const derivedTotal = usage.input_tokens + usage.output_tokens;
  if (!usage.total_tokens || usage.total_tokens < derivedTotal) {
    usage.total_tokens = derivedTotal;
  }
  const bytes = Buffer.byteLength(text, "utf8");
  return {
    ...usage,
    usage_known: usageKnown,
    token_count_events: tokenCountEvents,
    turn_usage_events: turnUsages.length,
    last_agent_message: lastAgentMessage,
    raw_sample: rawSample,
    tail_sample: tailSample,
    error_items: errorItems,
    log_bytes: bytes,
    parsed_lines: lines,
    file,
  };
}

function parseArgs(argv) {
  const options = {
    inputs: [],
    append: null,
    aggregate: null,
    label: null,
    summary: false,
    filesProcessed: null,
    filesChanged: null,
    sourceChars: null,
    selectedSourceChars: null,
    sentChars: null,
    modelCalls: null,
    invalidCalls: null,
    elapsedMs: null,
    actionComputeMs: null,
    imageSkipped: null,
    selectedBlocks: null,
    duplicateBlocks: null,
    cacheHits: null,
    cacheEligible: null,
    pendingBefore: null,
    pendingAfter: null,
    runId: null,
    stageMs: {},
  };
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    let consumed = 1;
    if (arg === "--append") {
      options.append = argv[i + 1];
      consumed = 2;
    } else if (arg === "--aggregate") {
      options.aggregate = argv[i + 1];
      consumed = 2;
    } else if (arg === "--label") {
      options.label = argv[i + 1];
      consumed = 2;
    } else if (arg === "--files") {
      options.filesProcessed = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--changed") {
      options.filesChanged = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--source-chars") {
      options.sourceChars = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--selected-source-chars") {
      options.selectedSourceChars = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--sent-chars") {
      options.sentChars = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--model-calls") {
      options.modelCalls = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--invalid-calls") {
      options.invalidCalls = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--elapsed-ms") {
      options.elapsedMs = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--action-compute-ms") {
      options.actionComputeMs = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--image-skipped") {
      options.imageSkipped = argv[i + 1] === "true";
      consumed = 2;
    } else if (arg === "--selected-blocks") {
      options.selectedBlocks = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--duplicate-blocks") {
      options.duplicateBlocks = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--cache-hits") {
      options.cacheHits = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--cache-eligible") {
      options.cacheEligible = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--pending-before") {
      options.pendingBefore = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--pending-after") {
      options.pendingAfter = Number(argv[i + 1]);
      consumed = 2;
    } else if (arg === "--run-id") {
      options.runId = argv[i + 1];
      consumed = 2;
    } else if (arg === "--stage-ms") {
      const [name, value] = String(argv[i + 1] ?? "").split("=");
      if (name && Number.isFinite(Number(value))) {
        options.stageMs[name] = Number(value);
      }
      consumed = 2;
    } else if (arg === "--summary") {
      options.summary = true;
    } else {
      options.inputs.push(arg);
    }
    i += consumed;
  }
  return options;
}

// 按运行分文件记录（.github/i18n-metrics/<run_id>.jsonl）后，这里把目录里的记录汇总成一张对比表。
function aggregate(dir) {
  const groups = new Map();
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
  } catch {
    return groups;
  }
  for (const name of files) {
    const text = fs.readFileSync(`${dir}/${name}`, "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      const area = /area=([a-z-]+)/u.exec(record.label ?? "")?.[1] ?? "unknown";
      const cfg = /cfg=([a-z0-9-]+)/u.exec(record.label ?? "")?.[1] ?? "-";
      const key = `${area}|${cfg}`;
      const current = groups.get(key) ?? {
        area,
        cfg,
        batches: 0,
        files: 0,
        changed: 0,
        tokens: 0,
        unknownUsageBatches: 0,
        logBytes: 0,
        actionMs: 0,
        imageSkips: 0,
      };
      current.batches += 1;
      current.files += record.files ?? 0;
      current.changed += record.files_changed ?? 0;
      const tokenTotal =
        typeof record.tokens === "number"
          ? record.tokens
          : record.tokens?.total_tokens;
      if (record.usage_known === false || !Number.isFinite(tokenTotal)) {
        current.unknownUsageBatches += 1;
      } else {
        current.tokens += tokenTotal;
      }
      current.logBytes += record.log_bytes ?? 0;
      current.actionMs += record.action_compute_ms ?? 0;
      if (record.image_skipped) current.imageSkips += 1;
      groups.set(key, current);
    }
  }
  return groups;
}

const options = parseArgs(process.argv.slice(2));

if (options.aggregate) {
  const groups = aggregate(options.aggregate);
  const rows = [...groups.values()].sort((a, b) => b.tokens - a.tokens);
  for (const row of rows) {
    const perChanged = row.changed && row.unknownUsageBatches === 0
      ? Math.round(row.tokens / row.changed)
      : null;
    const tokenDisplay =
      row.unknownUsageBatches === 0
        ? String(row.tokens)
        : row.tokens > 0
          ? `${row.tokens}+unknown`
          : "unknown";
    process.stdout.write(
      `${row.area} cfg=${row.cfg}: batches=${row.batches} files=${row.files} changed=${row.changed} ` +
        `tokens=${tokenDisplay} unknown_usage_batches=${row.unknownUsageBatches} ` +
        `tokens/changed-file=${perChanged ?? "-"} ` +
        // changed 可能大于 files（同步测试文件），waste 下限取 0
        `waste=${row.files ? Math.max(0, 1 - row.changed / row.files).toFixed(3) : "-"} ` +
        `image_skip_rate=${(row.imageSkips / row.batches).toFixed(3)} ` +
        `avg_action_ms=${Math.round(row.actionMs / row.batches)} log_bytes=${row.logBytes}\n`,
    );
  }
  if (rows.length === 0) process.stdout.write("（暂无指标记录）\n");
  process.exit(0);
}

const perFile = options.inputs.map(readTokenUsage);
const total = emptyUsage();
for (const usage of perFile) addUsage(total, usage);
const usageKnown =
  perFile.length === 0
    ? options.modelCalls === 0
    : perFile.every((usage) => usage.usage_known);
const usageComplete =
  usageKnown && perFile.every((usage) => usage.usage_known);

const filesProcessed = Number.isFinite(options.filesProcessed)
  ? options.filesProcessed
  : null;
const filesChanged = Number.isFinite(options.filesChanged)
  ? options.filesChanged
  : null;
const sourceChars = Number.isFinite(options.sourceChars)
  ? options.sourceChars
  : null;
const selectedSourceChars = Number.isFinite(options.selectedSourceChars)
  ? options.selectedSourceChars
  : null;
const sentChars = Number.isFinite(options.sentChars)
  ? options.sentChars
  : null;
const record = {
  schema_version: 2,
  run_id: options.runId,
  label: options.label,
  recorded_at: new Date().toISOString(),
  files: filesProcessed,
  files_changed: filesChanged,
  tokens: usageKnown ? total : null,
  tokens_known_subtotal: total,
  uncached_input_tokens:
    usageKnown
      ? Math.max(0, total.input_tokens - total.cached_input_tokens)
      : null,
  new_tokens:
    usageKnown
      ? Math.max(0, total.input_tokens - total.cached_input_tokens) +
        total.output_tokens
      : null,
  usage_known: usageKnown,
  usage_complete: usageComplete,
  tokens_per_file:
    filesProcessed && filesProcessed > 0
      ? usageKnown
        ? Math.round(total.total_tokens / filesProcessed)
        : null
      : null,
  tokens_per_changed_file:
    filesChanged && filesChanged > 0
      ? usageKnown
        ? Math.round(total.total_tokens / filesChanged)
        : null
      : null,
  // 1.0 表示这一批一个文件都没改动（纯浪费），0 表示全部命中。
  waste_ratio:
    filesProcessed && filesProcessed > 0 && filesChanged != null
      ? Number(
          Math.max(0, 1 - filesChanged / filesProcessed).toFixed(3),
        )
      : null,
  token_count_events: perFile.reduce((n, u) => n + u.token_count_events, 0),
  turn_usage_events: perFile.reduce((n, u) => n + u.turn_usage_events, 0),
  // provider 不返回 usage 时的兜底代理指标：事件流体积 / 4，用于横向比较不同配置
  log_bytes: perFile.reduce((n, u) => n + u.log_bytes, 0),
  estimated_tokens_from_log: Math.ceil(
    perFile.reduce((n, u) => n + u.log_bytes, 0) / 4,
  ),
  last_agent_message:
    perFile
      .map((u) => u.last_agent_message)
      .filter(Boolean)
      .at(-1)
      ?.slice(0, 300) ?? null,
  error_items: perFile.flatMap((u) => u.error_items).slice(0, 5),
  source_chars: sourceChars,
  selected_source_chars: selectedSourceChars,
  sent_chars: sentChars,
  sent_to_source_ratio:
    sourceChars && sourceChars > 0 && sentChars != null
      ? Number((sentChars / sourceChars).toFixed(3))
      : null,
  tokens_per_1k_source_chars:
    usageKnown && sourceChars && sourceChars > 0
      ? Number(((total.total_tokens * 1000) / sourceChars).toFixed(2))
      : null,
  tokens_per_1k_selected_source_chars:
    usageKnown && selectedSourceChars && selectedSourceChars > 0
      ? Number(
          ((total.total_tokens * 1000) / selectedSourceChars).toFixed(2),
        )
      : null,
  selected_blocks: options.selectedBlocks,
  duplicate_blocks: options.duplicateBlocks,
  duplicate_rate:
    options.selectedBlocks && options.selectedBlocks > 0
      ? Number(
          (
            (options.duplicateBlocks ?? 0) / options.selectedBlocks
          ).toFixed(4),
        )
      : null,
  cache_hits: options.cacheHits,
  cache_eligible: options.cacheEligible,
  cache_hit_rate:
    options.cacheEligible && options.cacheEligible > 0
      ? Number(
          ((options.cacheHits ?? 0) / options.cacheEligible).toFixed(4),
        )
      : null,
  pending_before: options.pendingBefore,
  pending_after: options.pendingAfter,
  model_calls: options.modelCalls,
  invalid_calls: options.invalidCalls,
  elapsed_ms: options.elapsedMs,
  action_compute_ms: options.actionComputeMs,
  stage_ms: options.stageMs,
  other_ms:
    Number.isFinite(options.actionComputeMs)
      ? Math.max(
          0,
          options.actionComputeMs -
            Object.values(options.stageMs).reduce(
              (total, value) => total + value,
              0,
            ),
        )
      : null,
  image_skipped: options.imageSkipped,
};

if (options.append) {
  fs.appendFileSync(options.append, `${JSON.stringify(record)}\n`);
}

if (options.summary) {
  const warn =
    !record.usage_known || !record.usage_complete
      ? "（usage 不完整，不能据此断言 Token 已完整统计）"
      : "";
  process.stdout.write(
    `tokens: total=${total.total_tokens} input=${total.input_tokens} ` +
      `cached=${total.cached_input_tokens} output=${total.output_tokens} ` +
      `reasoning=${total.reasoning_output_tokens}` +
      (record.tokens_per_file ? ` tokens/file=${record.tokens_per_file}` : "") +
      (record.tokens_per_changed_file
        ? ` tokens/changed-file=${record.tokens_per_changed_file}`
        : "") +
      (record.waste_ratio != null ? ` waste=${record.waste_ratio}` : "") +
      ` log_bytes=${record.log_bytes} est_tokens_from_log=${record.estimated_tokens_from_log}` +
      `${warn}\n`,
  );
  if (record.waste_ratio === 1 && record.last_agent_message) {
    process.stdout.write(
      `last agent message: ${record.last_agent_message.slice(0, 300)}\n`,
    );
  }
  // 采集不到 token 事件时，把原始事件样例打出来，便于判断是 CLI 版本还是 provider 不返回 usage
  if (record.token_count_events === 0) {
    for (const sample of perFile.flatMap((u) => u.raw_sample).slice(0, 3)) {
      process.stdout.write(`raw event sample: ${sample}\n`);
    }
  }
  if (record.error_items.length > 0) {
    for (const sample of perFile.flatMap((u) => u.tail_sample).slice(-5)) {
      process.stdout.write(`tail event: ${sample}\n`);
    }
  }
  for (const message of record.error_items) {
    process.stdout.write(`codex error: ${message.slice(0, 300)}\n`);
  }
} else {
  process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
}
