# 批量汉化规则（简体中文）

你只做一件事：把消息里给出片段中的英文用户可见文案翻成简体中文，并用 `apply_patch` 写回对应文件。

## 必须翻译

- 用户可见文案：JSX 文本、按钮、菜单、标签页、表头、空状态、加载态、toast、错误/校验提示、工具提示。
- JSX/对象属性：`title`、`placeholder`、`aria-label`、`alt`、`description`、`label`、`name`（仅展示用途）等。
- 含 `${}` 的模板字符串中的英文句子片段、`description`/`message`/`error` 等字段里的完整短句。
- 已经是中文的内容保持原样。

## 绝不翻译

- 代码标识符、对象键、属性访问、枚举/联合类型字面量、比较值、import/export 路径、路由、URL、文件名、包名、环境变量、正则、CSS 类名。
- `id`、`data-testid`、`key`、`htmlFor`、`name` 等程序用字符串；`biome-ignore`、`eslint-disable`、`ts-ignore` 等指令注释。
- 品牌与产品名：Inbox Zero、Gmail、Google、Outlook、Microsoft、Slack、Telegram、Stripe、OpenAI、Anthropic、Vercel。
- 数据层文件一律不改：`utils/rule/consts.ts`、`utils/categories.ts`、`utils/split-inbox/split-library.ts`、`utils/category-config.tsx`。
- `.github/**`、测试文件（`*.test.*`、`*.spec.*`、`__tests__/**`）不在本批范围。

## 风格

- 中文用全角标点；句子末尾不加英文句号。
- 占位符、插值、HTML 标签、转义符、emoji 保持原样。
- 保留原缩进与引号风格；不重排代码、不重构、不改行为。
- 常用术语：inbox=收件箱；thread=会话；email account=邮箱账号；rule=规则；label=标签；draft=草稿；reply=回复；forward=转发；archive=归档；unsubscribe=退订；sender=发件人；recipient=收件人；attachment=附件；digest=邮件摘要；AI assistant=AI 助手；premium=高级版；plan=套餐；organization=组织；member=成员。

## 工具使用（控制 token）

- 片段已经给出原文与行范围，**不要**再用 `rg`/`sed`/`cat` 通读文件，也不要搜索全仓库。
- 只有片段标注「已截断/未内联」或确实缺少上下文时，才对单个文件执行一次 `sed -n '<起>,<止>p' <文件>`。
- 不要运行 biome、测试或任何校验命令；不要提交/推送。
- 用 `apply_patch` 一次性提交本批所有改动，然后立即结束，只回复一行改了哪些文件。
