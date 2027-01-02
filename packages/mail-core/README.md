# @inboxzero/mail-core

可移植的邮箱 schema、查询语义、命令状态与共享引擎 API。该包不依赖
React、DOM、SQL 驱动或应用框架。

Web 端和桌面端使用`MailStore`、`MailboxSource`、
一个`OperationExecutor`和一个`HostRuntime`（`nowMs`、`randomId`、`sha256`、`storagePressure`）构建引擎。附件位于 provider 的邮箱草稿中，因此
引擎从不保存它们的字节。

界面读取`observeMailbox`、`observeMailboxWindow`、`observeConversation`和`observeOperation`。它们通过`saveDraft`/`readDraft`保存和读取一份草稿，并通过`submitSend`将发送操作加入队列。A 队列中的发送操作通过`observeOperation`进行监视。

账号列表、Outlook 文件夹和 Gmail 标签仍保留在各自现有的服务端 API 上。

禁止的导入：React、DOM 全局对象、IndexedDB、Electron、Expo、Next、Prisma、
Redis 以及仅限 Node 的模块。
