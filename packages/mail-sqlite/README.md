# @inboxzero/mail-sqlite

共享邮箱 SQL 模式、参数化查询和事务存储。
可移植入口点不导入平台驱动程序。Node 测试和
桌面宿主使用`@inboxzero/mail-sqlite/node`。

`SqliteDriver`在`./driver`中就是这些主机所实现的接口。`runSqliteDriverContract`会检查提交、回滚、串行写入、事务读取、blob、保存点以及 close/reopen。它不会引入`node:sqlite`。保存点和`json_each`是必需的。如果缺少 FTS5，
邮箱覆盖率会报告`indexedContent: "not_requested"`。搜索索引是一个无内容的 FTS5 表（`contentless_delete`, SQLite 3.43+），不保存任何消息文本副本；`message_fts_keys`会将其 rowid 映射回消息。

消息正文以 raw-deflate BLOB 形式存储，前面有一个单字节格式标记，
并且 HTML 消息不保留单独的文本部分。`MessageBodyCodec`按运行时提供：默认使用 Compression Streams 的 API，Node 主机上使用`nodeBodyCodec`（zlib）。
压缩功能出现之前写入的正文，会在存储打开时通过批量事务进行转换（迁移 0008）。

`@inboxzero/mail-sqlite/node`使用 Node 文件 API。

The regular suite includes a 10k-conversation regression. Larger ingestion/query
checks are opt-in: `SCALE_TESTS=1 pnpm -F @inboxzero/mail-sqlite test src/store.test.ts`.
For isolated SQL query timings, run
`pnpm exec tsx packages/mail-sqlite/scripts/benchmark-queries.ts` from the repository root.
`packages/mail-sqlite/scripts/benchmark-body-compression.ts` measures body
storage, backfill batches, and conversation reads on a synthetic mailbox.

## 回滚邮箱所有者

不要在升级后的存储上运行缺少删除跟踪功能的旧所有者。它可能会推进同步检查点，越过一条从未在本地存储过的消息的删除事件。即使使用较新的所有者重新打开数据库，也无法根据检查点重建该事件。

回滚前，停止当前所有者并保留一致的 SQLite 备份，
包括待处理操作。为旧所有者使用隔离的存储。

在切换回来之前，请停止旧所有者并备份其隔离存储。
在核对期间保持**两个所有者都处于停止状态**。启动时会立即运行排队的工作，甚至在同步跟上之前也是如此。

1. 请将两个存储中的本地草稿与当前邮箱进行比较。把编辑内容和附件从隔离存储迁移到已保留的存储中。对于相互冲突的草稿，请保留两个版本，直到用户解决冲突。
2. 请对照服务提供方检查**两个**存储中的待处理操作和进行中操作。要考虑已经应用的工作以及跨存储的重复意图。对于不确定的发送，请对照已发送邮件和 provider 记录进行核实。
绝不要自动重放结果未知的发送。
3. 对于每个经核实尚未应用的操作，请在恢复日志中记录其账户、来源操作
ID 和处理结果。如果已保留的队列中已有相同意图，请记录匹配的 ID，并让该副本仅运行一次。对于仅在隔离存储中发现的工作，请记录用户批准的
取消，或记录负责重新发起该工作的具名操作员。请保留必要的草稿、附件、顺序和调度 constraints。
4. 只有在每个意图都已核对清楚，并且每个排队操作都可以安全运行时，才恢复升级后的所有者。请让隔离存储保持离线。
如果无法进行核对，或任何结果仍不确定，请让两个存储都保持离线，并保留其备份以便恢复。
5. 在每次手动重新发起之前，请重新检查 provider、活动队列和恢复
日志，确认是否存在等效操作。如果仍然尚未应用且未进入队列，请将该次尝试标记为进行中，通过正常客户端重新发起一次，并记录由此产生的操作 ID 或 provider 确认信息。如果过程中断，请在重试前核实结果。绝不要重放隔离队列。

## 升级时的删除历史

A 删除会话标识存储的一次打开，用于缓存隔离。
它并不证明历史覆盖范围。在正常升级中，旧所有者可能已经将检查点推进到越过那些从未在本地存储过的消息的删除事件。迁移无法重建这些事件。检查点过期或就地降级后也存在同样的限制。A 新的 provider 响应仍可能显示这样一条消息，直到 provider 反映该删除操作为止。

For messages never stored locally, opening the store prunes deletion records
older than 30 days. This bounds retention of message IDs. The 30-day window
is a local storage policy, not a provider consistency guarantee. After pruning,
the preview uses a fresh provider read and cannot suppress a stale result
based on the expired record.
