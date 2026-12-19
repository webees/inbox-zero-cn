#!/usr/bin/env bash
# 扫描"疑似仍含英文文案"的位置。
#
# 用法：
#   bash .github/scripts/i18n-candidates.sh <path> [额外 rg -g 规则...]
#       → 每个文件一行（仓库相对路径），用于分批
#   bash .github/scripts/i18n-candidates.sh --lines <path> [额外 rg -g 规则...]
#       → 每处命中一行（path:line），用于告诉模型只读必要区域，避免整文件通读
#   bash .github/scripts/i18n-candidates.sh [--lines] --paths-from <文件列表> [额外 rg -g 规则...]
#       → 只扫描上游改动、待续跑与账本残留文件，避免每轮重扫全仓库
#
# 只做高信号启发式扫描：JSX 文本、常见用户可见属性、以及多词英文常量。
# 已经是中文的文件不会命中，因此重复运行时只会挑出真正还需要汉化的位置。
set -uo pipefail

mode="files"
paths_from=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --lines)
      mode="lines"
      shift
      ;;
    --paths-from)
      paths_from="${2:?--paths-from 需要文件列表}"
      shift 2
      ;;
    *)
      break
      ;;
  esac
done

path=""
if [ -z "$paths_from" ]; then
  path="${1:?用法: i18n-candidates.sh [--lines] <path> 或 --paths-from <文件列表>}"
  shift
fi

rg_args=(
  # --paths-from 可能只传入一个文件；强制输出文件名，保证命中行始终是 path:line。
  --with-filename
  -g '*.ts' -g '*.tsx' -g '*.md' -g '*.mdx'
  -g '!**/*.test.*' -g '!**/__tests__/**' -g '!**/__snapshots__/**'
  # 汉化工具自身（提示词/工作流/脚本）不是产品文案，扫进来只会自我翻译
  -g '!.github/**'
  # Playwright 相关脚本面向开发者、对应工作流已停用；翻译它们只会破坏断言并制造同步噪声
  -g '!apps/web/scripts/playwright-*'
  # 测试夹具是测试数据（邮件草稿/签名样本等），翻译它们只会让断言失效
  -g '!**/fixtures/**'
  -g '!**/__fixtures__/**'
)
for glob in "$@"; do
  rg_args+=(-g "$glob")
done
rg_args+=(
  # JSX 文本（紧跟标签）
  -e '>\s*[A-Z][a-z]+\s+[a-z]+'
  # JSX 文本里的单个 TitleCase 单词，例如 >Unread< / >Done<。
  # 只匹配首字母大写、其余小写（≥3 字母），避免把 OK / ID / USD 这类全大写缩写扫进来。
  # 少了这条，All / Unread 这类单词文案永远不入队、永远不翻。
  -e '>\s*[A-Z][a-z]{2,}\s*<'
  # JSX 属性里的文案
  -e '(?:placeholder|aria-label|title|description|label|name|message|text)="[A-Z][A-Za-z][^"]{3,}"'
  # 多词英文常量
  -e ': "(?:[A-Z][a-z]+\s+){2,}[A-Za-z][^"]*"'
  # 对象属性里的 UI 文案（含单词），例如 label: "Rules" / title: "Settings"
  -e '(?:label|name|title|description|message|text|placeholder|ariaLabel)\s*:\s*"[A-Z][A-Za-z][^"]{1,}"'
  # 单独成行的 JSX 文本（子元素之后紧跟的文案也算），例如 Watch demo / Categorize
  -e '^\s*[A-Z][A-Za-z]+(?:\s+[a-z][A-Za-z]*)*[.!?]?\s*$'
  # 带内插的模板文案，例如 `${count} senders`
  -e '\$\{[^}]+\}\s+[a-z][A-Za-z]+'
)

run_rg() {
  local rg_mode="$1"
  if [ -n "$paths_from" ]; then
    [ -s "$paths_from" ] || return 0
    sed '/^[[:space:]]*$/d' "$paths_from" \
      | tr '\n' '\0' \
      | xargs -0 rg "$rg_mode" --pcre2 "${rg_args[@]}" -- 2>/dev/null
  else
    rg "$rg_mode" --pcre2 "${rg_args[@]}" -- "$path" 2>/dev/null
  fi
}

if [ "$mode" = "lines" ]; then
  # rg -n 输出 path:line:内容，这里只保留 path:line
  run_rg -n \
    | sed -nE 's#^([^:]+):([0-9]+):.*#\1:\2#p' \
    | rg -v 'Inbox Zero|Gmail|Google|Outlook|Microsoft|Slack|Telegram|Stripe|OpenAI|Anthropic|Vercel' \
    | rg -v 'utils/rule/consts\.ts|utils/categories\.ts|split-inbox/split-library\.ts|category-config\.tsx' \
    | sort -u || true
else
  run_rg -l \
    | rg -v 'Inbox Zero|Gmail|Google|Outlook|Microsoft|Slack|Telegram|Stripe|OpenAI|Anthropic|Vercel' \
    | rg -v 'utils/rule/consts\.ts|utils/categories\.ts|split-inbox/split-library\.ts|category-config\.tsx' \
    | sort || true
fi
