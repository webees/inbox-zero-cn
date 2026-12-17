#!/usr/bin/env bash
# 为单个 Codex 修复批次建立工作树快照，并在批次结束后强制限定可修改范围。
#
# 用法：
#   bash fixup-scope.sh snapshot <状态目录>
#   bash fixup-scope.sh enforce <状态目录> test-list <允许文件清单>
#   bash fixup-scope.sh enforce <状态目录> test-any
#   bash fixup-scope.sh enforce <状态目录> build
#   bash fixup-scope.sh restore <状态目录>
#
# enforce 在发现越权改动时立即恢复这些路径并返回非零，调用方应再执行 restore
# 回滚整个失败批次。所有比较均以 Git 对象和 NUL 分隔路径进行，避免误删子模块。

set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

path_in_zero_list() {
  local needle="$1"
  local list="$2"
  local item
  while IFS= read -r -d '' item; do
    if [ "$item" = "$needle" ]; then
      return 0
    fi
  done < "$list"
  return 1
}

path_in_lines() {
  local needle="$1"
  local list="$2"
  local item
  while IFS= read -r item || [ -n "$item" ]; do
    if [ "$item" = "$needle" ]; then
      return 0
    fi
  done < "$list"
  return 1
}

restore_path() {
  local baseline="$1"
  local path="$2"

  if git cat-file -e "${baseline}:${path}" 2>/dev/null; then
    git checkout "$baseline" -- "$path"
    return
  fi

  git rm -r -q -f --ignore-unmatch -- "$path" >/dev/null 2>&1 || true
  if [ -L "$path" ] || [ -f "$path" ]; then
    rm -f -- "$path"
  elif [ -d "$path" ]; then
    rm -rf -- "$path"
  fi
}

restore_new_untracked() {
  local before="$1"
  local path

  while IFS= read -r -d '' path; do
    if path_in_zero_list "$path" "$before"; then
      continue
    fi
    case "$path" in
      .github/i18n-metrics/*.jsonl) continue ;;
    esac
    rm -f -- "$path"
    echo "::warning title=已清理批次新增文件::${path}"
  done < <(git ls-files --others --exclude-standard -z)
}

snapshot() {
  local state_dir="$1"
  local baseline
  mkdir -p "$state_dir"
  baseline="$(git stash create 2>/dev/null || true)"
  if [ -z "$baseline" ]; then
    baseline="$(git rev-parse HEAD)"
  fi
  printf '%s\n' "$baseline" > "$state_dir/baseline"
  git ls-files --others --exclude-standard -z | LC_ALL=C sort -z > "$state_dir/untracked.zero"
}

is_allowed_path() {
  local mode="$1"
  local path="$2"
  local allowed_file="${3:-}"

  case "$path" in
    .github/*|pnpm-lock.yaml|apps/web/__tests__/playwright/*) return 1 ;;
  esac

  case "$mode" in
    test-list)
      case "$path" in
        *.test.*|*.spec.*) path_in_lines "$path" "$allowed_file" ;;
        *) return 1 ;;
      esac
      ;;
    test-any)
      case "$path" in
        *.test.*|*.spec.*) return 0 ;;
        *) return 1 ;;
      esac
      ;;
    build) return 0 ;;
    *) return 1 ;;
  esac
}

restore_all() {
  local state_dir="$1"
  local baseline
  local path

  baseline="$(cat "$state_dir/baseline")"
  while IFS= read -r -d '' path; do
    restore_path "$baseline" "$path"
  done < <(git diff --name-only --no-renames -z "$baseline" --)
  restore_new_untracked "$state_dir/untracked.zero"
}

enforce() {
  local state_dir="$1"
  local mode="$2"
  local allowed_file="${3:-}"
  local baseline
  local path
  local violations=0

  if [ "$mode" = "test-list" ] && [ -z "$allowed_file" ]; then
    echo "::error title=修复批次缺少允许文件清单::test-list 模式必须提供文件列表。" >&2
    return 2
  fi

  baseline="$(cat "$state_dir/baseline")"
  while IFS= read -r -d '' path; do
    if is_allowed_path "$mode" "$path" "$allowed_file"; then
      continue
    fi
    echo "::warning title=修复批次越权改动已还原::${path}"
    restore_path "$baseline" "$path"
    violations=$((violations + 1))
  done < <(git diff --name-only --no-renames -z "$baseline" --)

  while IFS= read -r -d '' path; do
    if path_in_zero_list "$path" "$state_dir/untracked.zero"; then
      continue
    fi
    case "$path" in
      .github/i18n-metrics/*.jsonl) continue ;;
    esac
    echo "::warning title=修复批次新增越权文件已删除::${path}"
    rm -f -- "$path"
    violations=$((violations + 1))
  done < <(git ls-files --others --exclude-standard -z)

  [ "$violations" -eq 0 ]
}

command="${1:-}"
case "$command" in
  snapshot)
    [ "$#" -eq 2 ] || { echo "用法：fixup-scope.sh snapshot <状态目录>" >&2; exit 2; }
    snapshot "$2"
    ;;
  enforce)
    [ "$#" -ge 3 ] || { echo "用法：fixup-scope.sh enforce <状态目录> <模式> [允许文件清单]" >&2; exit 2; }
    enforce "$2" "$3" "${4:-}"
    ;;
  restore)
    [ "$#" -eq 2 ] || { echo "用法：fixup-scope.sh restore <状态目录>" >&2; exit 2; }
    restore_all "$2"
    ;;
  *)
    echo "未知命令：${command:-<空>}" >&2
    exit 2
    ;;
esac
