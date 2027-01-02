# 邮件加载模拟

通过真实的应用路由和 Gmail provider，在 Chromium 中运行未修改的邮件客户端，
针对 emulate.dev 并使用本地 quota/latency 代理。按需启用：
专用配置仅由`test:mail-loading`和`test:bulk-run-rate-limits`使用。常规 Playwright 和
Vitest 发现机制会排除这些场景；没有 CI 工作流会调用该命令。

```sh
pnpm install
# Use a disposable local Postgres database with this repository's migrations.
# PREVIEW_DATABASE_URL_UNPOOLED takes precedence over other Prisma URLs.
PREVIEW_DATABASE_URL_UNPOOLED="$SIMULATION_DATABASE_URL" pnpm -F inbox-zero-ai exec prisma migrate deploy
DATABASE_URL="$SIMULATION_DATABASE_URL" \
  REDIS_HTTP_URL="$SIMULATION_REDIS_URL" REDIS_HTTP_TOKEN="$SIMULATION_REDIS_TOKEN" \
  pnpm -F inbox-zero-ai test:mail-loading
node --test apps/web/__tests__/playwright/mail-simulation/quota-proxy.test.mjs
```

标准 Playwright 测试框架会启动开发服务器。请在空闲机器上运行；冷视图测量包含首次路由编译。提供本地 Redis 可演练账户冷却；没有它时，应用的共享速率限制保护会被禁用。每次运行都使用全新的 synthetic 账户。

## 速率限制下的批量运行

使用与上面相同的`pnpm -F inbox-zero-ai test:bulk-run-rate-limits`、`DATABASE_URL`和`REDIS_HTTP_URL`运行`REDIS_HTTP_TOKEN`。它会写入
300 个未读的单邮件会话、一个试用账户和一条标记规则，然后以远低于运行所需量的每用户预算执行“Process Past Emails”。
它会检查运行是否带着可见提示暂停、随后恢复，并且每条规则对每个会话只运行一次。耗时 10 到 25 分钟，大部分时间在等待模拟配额。

## 工作负载与证据

种子数据包含 1,000 个会话：短消息、八条消息的对话、一个
150 条消息的对话，以及一封约 850 KB HTML 的新闻邮件。All/Unread 会拆分
重叠部分。场景会立即打开任意可见行、重新访问某个会话、快速浏览 J/K、切换分栏十二次、双向滚动，
并在同一个浏览器上下文中打开另一个标签页。A 受限阶段会在未缓存打开期间耗尽
配额，然后恢复容量以观察恢复情况。

三个配置执行相同的 baseline 交互：带延迟的充足配额、
当前发布的配额，以及预热后强制耗尽。每个配置都会启动全新的开发服务器、模拟器、synthetic 账户和浏览器上下文，因此挂起的请求、标记变更和 Redis 冷却不会在配置之间泄漏。
三次运行的产物都保留在`.tmp/mail-simulation/<run>/`下。

对单个配置运行`pnpm -F inbox-zero-ai test:mail-loading latency`。
其他配置名称为`published-quota`和`constrained`；可以传入多个名称来运行子集。报告会直接写入模拟
运行文件夹，不影响常规 Playwright 报告。

Playwright 会附加`mail-loading-summary.json`、`gmail-requests.json`、一个 screenshot，
以及标准的浏览器诊断证据。摘要会记录操作到正文的观察结果、应用详情请求数、已接受的配额单位、被拒绝的
提供商调用、字节数和峰值并发。只有当唯一的
合成标记在实际阅读器或邮件 iframe 中可见时，A 正文才算就绪。计时包含
Playwright action/polling 开销，属于上限，不是精确的绘制时序
或具有统计意义的 p95。`loaded: false`表示正文在 12 秒内未可见；这属于发现的问题，不算成功加载。当阅读器错误导致导航消失时，注解会记录其余
场景被阻塞。其他结构性故障仍会导致测试失败，而
slow/failed 加载会被记录下来，以便在客户端修复前保持一个 baseline
可用。即使 Playwright 通过，也要检查 JSON 和注解。
提供商计数器是操作完成时的快照；尚未完成的已准入请求
会单独报告，因此字节总数仍可能增长。

## 配额模型与保真度限制

来源，核对日期：2026-09-10：

- https://developers.google.com/workspace/gmail/api/reference/quota
- https://developers.google.com/workspace/gmail/api/guides/handle-errors
- https://developers.google.com/workspace/gmail/api/guides/batch

专用配置要求使用显式端口的回环地址 HTTP provider URL；
不支持远程提供商和 HTTPS。OAuth 回调 URL 会被规范化。

已发布的计划为每个 user/project/minute 使用 6,000 个单位，每个
project/minute 使用 1,200,000 个单位；`threads.get`消耗 40。现有 Cloud projects 可以保留较旧的
配额。在得出生产容量结论之前，请根据实际项目的设置配置账本。

代理使用滚动 60 秒窗口，统计每次已准入尝试，并按单项计量
GET 批次部分。批次可能返回 HTTP 200，同时其中包含单独的
403/429 失败。被拒绝的准入不会消耗模拟配额。这
是一个明确的模型，并非 Google 未公开的 window/admission 算法。
配额拒绝会返回充足加权容量过期前的延迟；
并发拒绝使用一秒退避。小于一次请求的 A 预算
需要手动重置，并使用已配置窗口作为重试间隔。

延迟默认是 250 ms，传输延迟是每个响应 2 MB/s。并发的
批次部分会分别计数。主要配置把并发阈值设为 100，以隔离配额和
延迟行为；强制耗尽使用 2。该阈值是一个压力参数：
Google 记录了限制，但没有给出数值阈值。传输延迟
不是 Gmail 每日带宽上限或总连接带宽的模型。
单个种子邮箱在标签页和 OAuth 令牌之间共享一个账本 identity；
跨用户的专案共享由账本测试覆盖，不属于多用户
浏览器工作负载。应用自身的邮箱同步会正常运行，并会与前台请求竞争。
外部客户端负载和自动化尚未重放。

仅 Gmail 流量会被计量；OAuth/other 服务直接通过。不支持的
Gmail 方法或批量写入会明确失败。仅测试使用的控制 endpoint`/__simulation`会在请求完成后读取账本或将其重置。阶段之间的
重置是人工恢复配额；它们不会清除应用的
Redis 冷却。所有 fixture 内容均为 synthetic。不会更改任何生产客户端、缓存、
预取、提示词或工具行为。
