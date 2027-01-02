# 数据库测试

针对真实 Postgres 而不是模拟的 Prisma 客户端运行的测试。

当被测行为*is*数据库本身时，请使用此层级：唯一
约束、条件`updateMany`计数防护、`onDelete`行为、
部分索引语义。A 模拟的 Prisma 只能确认模拟结果符合
你对 Postgres 的心理模型，而这些缺陷恰恰藏在这一假设中。

其他所有内容都属于单元测试（模拟）或集成测试
（由模拟器支持）。参见`.claude/skills/testing/`。

## 运行

The default unit run skips these tests. On PRs and pushes to main, the
[Run Tests workflow](../../../../.github/workflows/test.yml) runs only
`shared-conversations` and `snoozed-thread-scheduler` on shard 1.
The [Database tests workflow](../../../../.github/workflows/database-tests.yml)
runs every file nightly at 03:17 UTC and on manual dispatch. Files run serially
because they share a database and some tests scan entire tables.

请使用全新的临时 PostgreSQL 15 数据库。测试会删除行，而较新的
PostgreSQL 版本可能会掩盖组项目迁移中的空白转义缺陷。
测试迁移配置会忽略应用程序`.env`默认值。迁移
和固定数据都需要显式指定 PostgreSQL`DATABASE_URL`，地址为`localhost`、`127.0.0.1`或`[::1]`，且不带查询参数。使用名为`test`或以`_test`结尾的数据库。运行前请确认该端口提供的是临时实例。

If set in your shell or `apps/web/.env.test`, `DIRECT_URL`, `DATABASE_URL_UNPOOLED`,
`PREVIEW_DATABASE_URL`, `PREVIEW_DATABASE_URL_UNPOOLED` and `DATABASE_URL`
must match the exported URL exactly.

从仓库根目录开始，调整下面的回环地址和端口。
子 shell 会让测试 URL 仅在这些命令中生效。

```bash
(
set -e
export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5433/inboxzero_test"
pnpm -F inbox-zero-ai exec prisma migrate deploy --config prisma.test-db.config.ts
pnpm -F inbox-zero-ai test-db --no-file-parallelism
)
```

`test-db`设置`RUN_DB_TESTS=true`。要运行单个文件，请追加其相对于`apps/web`的路径，例如`__tests__/db/shared-conversations.test.ts`。

## 约定

- 在`beforeEach`中为测试所需行写入种子数据，然后再删除它们，
而不是依赖共享的固定数据。每个测试都应能够单独运行。
- 模拟外部世界（机器人提供商、日历 API、队列），但保持数据库为真实数据库。`fake-bot-provider.ts`是内存中的`MeetingBotProvider`。
- 只要测试的重点是持久化状态转换，就应断言从数据库读回的行，
而不是模拟调用。
