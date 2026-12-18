#!/usr/bin/env bash
# 暂存工作树改动，但排除所有 gitlink（子模块）与临时残留路径。
#
# 本仓库的营销目录以 160000 gitlink 形式存在，却没有可检出的子模块；
# 直接 git add -A 会报 "does not have a commit checked out"。gitlink 指针的
# 更新/删除由 merge-upstream.sh 直接写索引处理，本脚本只负责普通文件。
# Codex 或手工调试留下的 .diag.* / .diffchk-* / *.orig 等临时文件不能进入提交。

set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

if [ -n "${RUNNER_TEMP:-}" ]; then
  tmp_dir="$(mktemp -d "$RUNNER_TEMP/i18n-stage.XXXXXX")"
else
  tmp_dir="$(mktemp -d)"
fi
gitlinks="$tmp_dir/gitlinks.txt"

is_temp_artifact() {
  local base="${1##*/}"
  case "$base" in
    .diag.*|.diffchk-*|*.orig|*.rej|*.bak|*~|.#*|*.swp|*.swo) return 0 ;;
  esac
  return 1
}

# 先删除未跟踪的临时残留，避免它们被后面的暂存步骤带进提交。
while IFS= read -r -d '' path; do
  if is_temp_artifact "$path"; then
    rm -f -- "$path"
  fi
done < <(git ls-files --others --exclude-standard -z)

# 历史提交里可能已经混入了 .orig/.diag 等临时文件：只排除路径不足以把它们
# 从快照里清掉，所以索引中命中同样模式的普通文件要显式删除。
tracked_temp="$tmp_dir/tracked-temp.zero"
: > "$tracked_temp"
while IFS= read -r -d '' entry; do
  case "$entry" in
    160000\ *) continue ;;
  esac
  path="${entry#*$'\t'}"
  [ "$path" != "$entry" ] || continue
  if is_temp_artifact "$path"; then
    printf '%s\0' "$path" >> "$tracked_temp"
  fi
done < <(git ls-files --stage -z)
while IFS= read -r -d '' path; do
  git rm -f -q --ignore-unmatch -- "$path"
done < "$tracked_temp"

# 同时收集索引和 HEAD 中的 gitlink：上游删除 gitlink 后，索引里可能已经没有
# 该路径，但工作树里的旧目录仍可能被 `git add -A` 扫到。
{
  git ls-files --stage -z
  git ls-tree -r -z --full-tree HEAD 2>/dev/null || true
} | while IFS= read -r -d '' entry; do
  case "$entry" in
    160000\ *)
      path="${entry#*$'\t'}"
      [ "$path" != "$entry" ] && printf '%s\0' "$path"
      ;;
  esac
done > "$gitlinks"

args=(add -A -- .)
while IFS= read -r -d '' path; do
  [ -n "$path" ] || continue
  args+=(":(exclude,literal)${path}")
done < "$gitlinks"

for pattern in '.diag.*' '.diffchk-*' '*.orig' '*.rej' '*.bak' '*~' '.#*' '*.swp' '*.swo'; do
  args+=(":(exclude,glob)${pattern}" ":(exclude,glob)**/${pattern}")
done

# 汉化流水线只会新增按运行拆分的指标文件。其余未跟踪文件很可能是 Codex、
# Biome 或排障过程留下的副产物，绝不静默带进快照。
while IFS= read -r -d '' path; do
  case "$path" in
    .github/i18n-metrics/*.jsonl|.github/i18n-pending.txt) continue ;;
  esac
  args+=(":(exclude,literal)${path}")
done < <(git ls-files --others --exclude-standard -z)

git "${args[@]}"
