#!/usr/bin/env bash
# 将完整上游树同步到当前分支：
#   - 上游删除的路径彻底删除；
#   - 上游新增/改动的路径、以及和上游存在结构或权限漂移的路径采用上游版本；
#   - 未改动且 AST 结构一致的 JS/TS 文件保留本地译文。
#
# 用法：
#   bash .github/scripts/merge-upstream.sh [上游引用]
#
# 默认使用 FETCH_HEAD。脚本只操作当前仓库，不负责 fetch 或推送。
# 上游工作流文件会在提交前按 WORKFLOW_PROTECT_REF（默认 HEAD）还原，
# 因为默认 GITHUB_TOKEN 无权推送 .github/workflows/**。

set -euo pipefail

upstream_ref="${1:-FETCH_HEAD}"

if ! git rev-parse --verify "${upstream_ref}^{commit}" >/dev/null 2>&1; then
  echo "::error title=上游同步失败::找不到上游引用 ${upstream_ref}。" >&2
  exit 1
fi

cd "$(git rev-parse --show-toplevel)"

if [ ! -f .github/scripts/sync-upstream-tree.mjs ]; then
  echo "::error title=上游同步失败::缺少 .github/scripts/sync-upstream-tree.mjs。" >&2
  exit 1
fi

node .github/scripts/sync-upstream-tree.mjs "$upstream_ref"

# 上游同步可能把源码回退为英文，而旧测试仍断言中文；这里按 AST 机械同步测试断言。
if [ -f .github/scripts/sync-test-translations.mjs ]; then
  node .github/scripts/sync-test-translations.mjs --upstream "$upstream_ref" --stage
fi

# 新脚本已保护工作流与脚本目录；这里再兜底还原一次，避免 Codex 留下的改动破坏受保护版本。
if [ -f .github/scripts/protect-workflows.sh ]; then
  bash .github/scripts/protect-workflows.sh "${WORKFLOW_PROTECT_REF:-HEAD}"
fi

if ! git diff --cached --quiet; then
  git commit -qm "chore(i18n): 同步上游代码"
  git --no-pager log --oneline -1
else
  echo "上游没有需要写入本地的路径。"
fi
