---
name: inbox-zero-mcp
description: Search Inbox Zero mail, read threads, create mailbox drafts, and manage automation rules through a remote MCP server. Use when the user wants ChatGPT, Claude, or Cursor to work with their Gmail or Outlook inbox.
---

# 收件箱清零 MCP

Connect to the Inbox Zero MCP server configured in `mcp.json` (OAuth, Streamable HTTP). Hosted URL: `https://www.getinboxzero.com/mcp`.

## 工具

- `list_email_accounts`当用户拥有多个收件箱时先执行。在后续调用中传入`emailAccountId`或`emailAddress`。
- `search_inbox`获取邮件元数据和摘要片段。不要将摘要片段视为完整正文。
- `read_thread`在获得`threadId`后，用于截断纯文本正文。
- `create_draft`保存邮箱草稿。这不会发送邮件。切勿编造发送工具。
- 规则工具（`list_rules`,`get_rule`,`create_rule`,`update_rule`,`delete_rule`）和统计工具用于管理自动化和分析，而非邮件投递。

## 安全性

- 不要发送电子邮件。草稿会保留在邮箱中，直到用户发送它们。
- 不要将完整线程正文直接填入后续工具参数；应使用摘要。
- 断开连接和 MCP 访问权限由 Inbox Zero 设置 → 账户 → MCP 控制，而不是由本技能控制。
