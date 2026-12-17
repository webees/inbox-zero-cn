#!/usr/bin/env bash
set -euo pipefail

# The default GITHUB_TOKEN cannot push changes to .github/workflows/**.
# Codex runs are allowed to inspect the repository, so any workflow edits they
# leave behind must be discarded before the next commit or force-push.
source_ref="${1:-${WORKFLOW_PROTECT_REF:-HEAD}}"
merge_head="$(git rev-parse --git-path MERGE_HEAD 2>/dev/null || true)"

# 合并期间恢复 MERGE_HEAD 携带的最新受保护工作流；普通运行时只以当前 HEAD 为准。
# 如果调用方仍拿着旧快照（例如长时间运行期间遗留的 WORKFLOW_PROTECT_REF），
# 它只是 HEAD 的祖先，不能用它把已经合并进来的新工作流回退。
if [ -n "$merge_head" ] && [ -f "$merge_head" ]; then
  source_ref="MERGE_HEAD"
elif git merge-base --is-ancestor "$source_ref" HEAD 2>/dev/null; then
  source_ref="HEAD"
fi
workflow_dir=".github/workflows"

if ! git cat-file -e "${source_ref}:${workflow_dir}" 2>/dev/null; then
  exit 0
fi

changes="$(git status --porcelain=v1 -- "$workflow_dir" || true)"
if [ -z "$changes" ]; then
  exit 0
fi

echo "::warning title=工作流文件改动已还原::机器人无权更新 ${workflow_dir}，以下改动已按 ${source_ref} 还原："
printf '%s\n' "$changes"

# --force is required when the merge brought in staged workflow additions or
# modifications; without it git rm refuses to discard the index changes.
git rm -r -q -f --ignore-unmatch -- "$workflow_dir" >/dev/null 2>&1 || true
git checkout "$source_ref" -- "$workflow_dir"

git ls-files --others --exclude-standard -z -- "$workflow_dir" |
  while IFS= read -r -d '' path; do
    rm -f -- "$path"
  done
