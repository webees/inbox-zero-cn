# Inbox Zero MCP 插件

一个将 AI 助手连接到 Inbox Zero MCP 服务器的 Agent 插件。

## 安装

在任意兼容 Agent Plugins 的客户端（例如 Rakazo 或 Cursor）中，从本仓库文件夹安装。

对于 Cursor，将此目录复制或软链接到 `~/.cursor/plugins/local/inbox-zero-mcp`，然后重新加载 Cursor。

在 `mcp.json` 中将 URL 设置为你的 Inbox Zero 源地址，例如 `https://www.getinboxzero.com/mcp` 或 `https://your-inbox-zero-host/mcp`。

或者不使用插件，将该 `mcp.json` 添加到 `~/.cursor/mcp.json` 进行连接。

## 文件

- `plugin.json` — Agent Plugins 清单
- `mcp.json` — 远程 Streamable HTTP MCP URL
- `skills/inbox-zero-mcp/SKILL.md` — 如何搜索、阅读和撰写草稿而不发送

OAuth 使用动态客户端注册。
