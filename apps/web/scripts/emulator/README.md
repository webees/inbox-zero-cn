# 本地模拟器

使用 Google 和 Microsoft 模拟器以及临时 Postgres 和 Redis 运行真实 Web 后端。可用于本地开发、智能体和任意客户端。这里不会连接生产环境。

Playwright 的 `webServer` 会为每个测试规范启动一个提供方，然后退出。此技术栈会保持运行，直到你将其停止。

## 集成测试模式

`node scripts/emulator/stack.mjs up --integration-tests --owner-token <token>`
会添加确定性的提供方测试夹具、本地模型服务和响应丢失代理。任何 HTTP 客户端都可使用此模式；它不依赖移动应用。返回的 `controlUrl` 会在 `/__test-control` 下提供测试控制接口。

`node scripts/emulator/stack.mjs reset` 会在各场景之间重置所管理的集成测试技术栈。请使用以下命令停止：

```sh
node scripts/emulator/stack.mjs down --owner-token <token>
```

### 响应丢失

Next 前面的代理可以在服务器上完成写入，然后丢弃响应，因此客户端会看到实际已完成的操作为响应丢失。按以下方式启用：

```sh
curl -X POST "$CONTROL_URL/response-loss" \
  -H "content-type: application/json" \
  -d '{ "provider": "microsoft", "count": 2, "kind": "send" }'
```

- `provider`: `google` or `microsoft`, the provider of the mailbox the write
  targets.
- `count`: how many matching replies to drop, 1 to 100.
- `kind`: `metadata` (default) or `send` for a `mail/v1` operation `PUT`,
  `draft` for `POST`/`PUT /api/user/drafts`, or `any` for all of them.

The proxy finds the mailbox's provider through `GET /api/user/email-accounts`
with the caller's own session, so requests must carry it. `GET` returns
`{ "remaining": <n>, "dropped": <n> }`; `DELETE` disarms it, and `reset` does
too.

### Android devices

The stack binds to `127.0.0.1`. An Android emulator or device reaches it through
`adb reverse`, which keeps the same loopback URLs, OAuth redirect URIs, and
loopback checks:

```sh
node scripts/emulator/stack.mjs ports | while read -r name port; do
  adb reverse "tcp:$port" "tcp:$port"
done
```

`ports` prints one `<name> <port>` line per distinct port: `base`, `google`,
`microsoft`, and in integration mode `llm`, `google-control`, and
`microsoft-control` (`control` shares the `base` port). The stack sets no image
proxy, so rendered mail returns `proxyBaseUrl: null` and remote images load
from their own origin.

## Run

Docker must be running. From a clone of this repo:

```sh
pnpm install
pnpm -F inbox-zero-ai emulator:up
```

The command prints:

```text
BASE_URL=http://127.0.0.1:<port>
GOOGLE_BASE_URL=http://127.0.0.1:<port>
MICROSOFT_BASE_URL=http://127.0.0.1:<port>
```

Point a client at `BASE_URL`.

Stop it, including the database volume:

```sh
pnpm -F inbox-zero-ai emulator:down
```

`up` refuses to start when `DATABASE_URL`, `GOOGLE_BASE_URL`,
`MICROSOFT_BASE_URL` 或 `NEXT_PUBLIC_BASE_URL` 已指向非回环地址。Next 进程只会收到本地 URL 和模拟器客户端 ID（`emulate-google-client.apps.googleusercontent.com` / `emulate-microsoft-client-id`）。这些不是生产凭据。

`up --foreground` 会保持在前台运行，并在按下 Ctrl-C 时关闭整个技术栈。

## 种子数据

`up` 会写入现有的双提供方种子数据，并为每个提供方额外创建一个空邮箱，以便两个用户可以登录：

| 提供方 | 邮箱 | 内容 |
| --- | --- | --- |
| Google | `developer@example.com` | 来自 `scripts/emulate-seed.ts` 的演示收件箱 |
| Google | `teammate@example.com` | 空邮箱 |
| Microsoft | `developer@outlook.test` | 空邮箱 |
| Microsoft | `teammate@outlook.test` | 空邮箱 |

在 `down` 后执行新的 `up` 会迁移全新数据库，并重新载入该种子数据。

## 定时发送和草稿

调用这些接口时，请携带 Better Auth 会话 Cookie 和 `X-Email-Account-ID` 请求头。同一个 Next.js 应用仍会提供 Web 撰写器所使用的服务器操作。

该技术栈会设置本地 `CRON_SECRET`，每隔几秒使用 `Authorization: Bearer $CRON_SECRET` 轮询 `GET /api/cron/scheduled-actions`。未来的 `sendAt` 会由该定时器投递。这里没有 QStash 进程。

安排发送。`sendAt` 和 `remindAt` 是 ISO 时间戳或 `null`。`sendAt` 为 null 时会立即发送。

```sh
curl -X POST "$BASE_URL/api/user/scheduled-emails" \
  -H "content-type: application/json" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID" \
  -d '{
    "clientMutationId": "827f1b38-2032-4bfd-bc2c-cbba02746b04",
    "threadId": null,
    "messageIds": [],
    "email": {
      "to": "teammate@example.com",
      "subject": "Later",
      "messageHtml": "<p>Hello</p>"
    },
    "sendAt": "2026-10-06T09:00:00.000Z",
    "remindAt": null
  }'
```

使用相同的 `clientMutationId` 和请求负载重复该请求会返回原始 ID。同一 ID 使用不同负载会被拒绝。

```sh
curl -X DELETE "$BASE_URL/api/user/scheduled-emails/$SCHEDULED_EMAIL_ID" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID"

curl -X POST "$BASE_URL/api/user/scheduled-emails/$SCHEDULED_EMAIL_ID/retry" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID"

curl -X DELETE "$BASE_URL/api/user/scheduled-emails/$SCHEDULED_EMAIL_ID/reminder" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID"
```

创建、更新和丢弃提供方草稿。响应为 `{draftId, messageId, threadId}`。

```sh
curl -X POST "$BASE_URL/api/user/drafts" \
  -H "content-type: application/json" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID" \
  -d '{
    "content": {
      "to": "teammate@example.com",
      "subject": "Draft",
      "messageHtml": "<p>Hello</p>"
    }
  }'

curl -X PUT "$BASE_URL/api/user/drafts/$DRAFT_ID" \
  -H "content-type: application/json" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID" \
  -d '{
    "content": {
      "to": "teammate@example.com",
      "subject": "Draft",
      "messageHtml": "<p>Updated</p>"
    }
  }'

curl -X DELETE "$BASE_URL/api/user/drafts/$DRAFT_ID" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID"
```

要发送已保存的草稿，可提交一个 `mail/v1` 发送操作，其 intent 中的 `providerDraftId` 设置为 `draftId`。执行器会通过 `sendEmailBody.providerDraftId` 所使用的同一持久化发送流程传递它，该流程会更新提供方草稿并将其发送。`queuedAtMs` 是当前时间的毫秒值。`notBeforeMs` 仅用于撤销发送和离线暂缓，不会安排此次发送。

```sh
curl -X PUT "$BASE_URL/api/mail/v1/accounts/$EMAIL_ACCOUNT_ID/operations/$OPERATION_ID" \
  -H "content-type: application/json" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID" \
  -d '{
    "protocolVersion": 1,
    "requestId": "send-draft",
    "session": { "accountId": "'"$EMAIL_ACCOUNT_ID"'", "generation": "local" },
    "attemptId": "attempt-1",
    "operation": {
      "key": {
        "accountId": "'"$EMAIL_ACCOUNT_ID"'",
        "operationId": "'"$OPERATION_ID"'"
      },
      "session": { "accountId": "'"$EMAIL_ACCOUNT_ID"'", "generation": "local" },
      "authority": "client",
      "payloadHash": "local",
      "intent": {
        "kind": "send",
        "frozenDraftId": "local-draft",
        "frozenDraftRevision": 1,
        "to": ["teammate@example.com"],
        "cc": [],
        "bcc": [],
        "subject": "Draft",
        "html": "<p>Hello</p>",
        "quotedHtml": "",
        "attachmentIds": [],
        "providerDraftId": "'"$DRAFT_ID"'",
        "replyToMessageId": null,
        "replyToConversationId": null,
        "queuedAtMs": 1790358000000
      }
    }
  }'
```

当客户端不使用 `mail/v1` 时，`POST /api/messages/send` 也接受在 `sendEmailBody.providerDraftId` 中传入同一 ID。

## 账号、订阅和推送路由

这些路由使用相同的会话 Cookie。标记为需要邮箱账号请求头的路由还要求提供 `X-Email-Account-ID`。

该技术栈启用本地 Apple 签名交易检查（`APPLE_IAP_LOCAL_TESTING=true`）以及模拟 APNs 和 FCM 传输层（`APNS_TRANSPORT=fake`、`FCM_TRANSPORT=fake`）。它不会设置 App Store Server API、APNs `.p8` 或 Firebase 服务账号密钥。

删除已登录用户。响应为 `{ "deleted": true }`。该用户的会话会被移除。所有权冲突会返回 `400` `{ "error": "...", "isKnownError": true }`。

```sh
curl -X DELETE "$BASE_URL/api/user/account" \
  -H "cookie: $SESSION_COOKIE"
```

Remove one connected mailbox. Refusing the only mailbox returns `400` with
`isKnownError: true`. Response `{ "deleted": true }`.

```sh
curl -X DELETE "$BASE_URL/api/user/email-accounts/$EMAIL_ACCOUNT_ID" \
  -H "cookie: $SESSION_COOKIE"
```

Sync a StoreKit 2 JWS. Response `{ "premium": { ... } }`. In this stack the JWS
must be signed with the local testing key. A `transactionId` without
`signedTransaction` still calls Apple and returns `503` here.

```sh
curl -X POST "$BASE_URL/api/apple/subscription/sync" \
  -H "content-type: application/json" \
  -H "cookie: $SESSION_COOKIE" \
  -d '{ "signedTransaction": "<jws>" }'
```

Register an APNs device token or an Android FCM registration token, then send
through the fake transports. The test routes return `{ "sends": [...] }` and are
`404` unless `APNS_TRANSPORT=fake` or `FCM_TRANSPORT=fake`.

```sh
curl -X POST "$BASE_URL/api/mobile/push-token" \
  -H "content-type: application/json" \
  -H "cookie: $SESSION_COOKIE" \
  -d '{
    "token": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "platform": "ios",
    "tokenType": "apns"
  }'

curl -X POST "$BASE_URL/api/mobile/push-token" \
  -H "content-type: application/json" \
  -H "cookie: $SESSION_COOKIE" \
  -d '{ "token": "<fcm registration token>", "platform": "android", "tokenType": "fcm" }'

curl -X POST "$BASE_URL/api/mobile/push/test" \
  -H "content-type: application/json" \
  -H "cookie: $SESSION_COOKIE" \
  -d '{ "title": "Hello", "body": "From the emulator" }'
```

`POST /api/mail/v1/devices` registers the device for silent mailbox hints:
`{ "token": "<hex>", "appVersion": "2.0.4" }` for iOS, or
`{ "token": "<fcm token>", "platform": "android", "appVersion": "1.0.0" }`.

Each send carries `type`. An APNs send is
`{ "type": "apns", "token", "topic", "sandbox", "payload" }`. An FCM send is
`{ "type": "fcm", "token", "projectId", "message" }`, where `message` is the
HTTP v1 message body: `data` with `android.priority: "NORMAL"` for a silent
hint, or `notification`, `data`, and `android.priority: "HIGH"` with
`android.notification.channel_id` (`mail` for To Reply, `otp` for codes) for an
alert.

The emulators never deliver Gmail or Graph push, so trigger the pushes that
push would cause for one of your accounts:

```sh
curl -X POST "$BASE_URL/api/mobile/push/test/trigger" \
  -H "content-type: application/json" \
  -H "cookie: $SESSION_COOKIE" \
  -d '{ "type": "mailbox", "emailAccountId": "'"$EMAIL_ACCOUNT_ID"'" }'

curl -X POST "$BASE_URL/api/mobile/push/test/trigger" \
  -H "content-type: application/json" \
  -H "cookie: $SESSION_COOKIE" \
  -d '{ "type": "to_reply", "emailAccountId": "'"$EMAIL_ACCOUNT_ID"'", "messageId": "'"$MESSAGE_ID"'" }'
```

`mailbox` 会运行提供方 Webhook 提示，包括按账号 20 秒合并处理，因此在窗口内第二次触发不会记录任何发送。`to_reply` 会从提供方读取邮件，并像邮件刚刚到达一样发送“待回复”提醒；每封邮件只提醒一次。使用其他用户的账号会返回 `404`。

列出、延后和取消延后。`snoozedUntil` 必须至少晚于当前时间一分钟。列表响应为 `{ "threads": [{ "id", "threadId", "scheduledFor", "status" }] }`。

```sh
curl "$BASE_URL/api/user/snoozed-threads" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID"

curl -X POST "$BASE_URL/api/user/snoozed-threads" \
  -H "content-type: application/json" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID" \
  -d '{ "threadIds": ["THREAD_ID"], "snoozedUntil": "2026-10-06T09:00:00.000Z" }'
```

列出收件箱类别和用户拆分。

```sh
curl "$BASE_URL/api/user/mail-splits" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID"
```

`GET /api/threads?inboxSection=newsletters` 和 `?category=promotions` 均可接受。限定在垃圾邮件或已删除邮件中的搜索会包含这些文件夹：

```sh
curl "$BASE_URL/api/threads?type=spam&q=invoice" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID"
```

失败运行的日志会保留在 `apps/web/.tmp/emulator/` 下。
