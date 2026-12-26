# 本地模拟器

使用 Google 和 Microsoft 模拟器，以及临时的 Postgres 和 Redis 来运行真实的 Web 后端。可用于本地开发、AI 智能体和任何客户端。这里不会与生产环境通信。

Playwright 的 `webServer` 会为一个测试启动一次服务并退出。这个技术栈会一直运行，直到你停止它。

## 集成测试模式

`node scripts/emulator/stack.mjs up --integration-tests --owner-token <token>`
添加确定性的测试数据和本地模型服务，以及响应丢失代理。任何 HTTP 客户端都可以使用此模式，它不依赖移动应用。返回的 `controlUrl` 会在 `/__test-control`下提供测试控制项。

`node scripts/emulator/stack.mjs reset` 会在场景之间重置所拥有的集成测试栈。停止方式：

```sh
node scripts/emulator/stack.mjs down --owner-token <token>
```

### 响应丢失

位于 Next 前面的代理可以在服务端完成写入后丢弃响应，因此客户端会看到响应丢失，但操作实际上已经完成。启用方式：

```sh
curl -X POST "$CONTROL_URL/response-loss" \
  -H "content-type: application/json" \
  -d '{ "provider": "microsoft", "count": 2, "kind": "send" }'
```

- `provider`：`google` 或 `microsoft`，要写入的邮箱所属的服务商。
- `count`：要丢弃的匹配响应数量，范围为 1 到 100。
- `kind`：`metadata`（默认）或 `send`，用于 `mail/v1` 的 `PUT`操作；
  `draft` 用于 `POST`/`PUT /api/user/drafts`；`any` 表示所有这些操作。

代理会通过调用方自己的会话访问 `GET /api/user/email-accounts`
来查找邮箱的服务商，因此请求必须携带会话。`GET` 返回
`{ "remaining": <n>, "dropped": <n> }`；`DELETE` 会停用它，`reset` 也会。

### Android 设备

该技术栈绑定到`127.0.0.1`。Android 模拟器或设备通过`adb reverse`访问它，这样可保持相同的回环 URL、OAuth 重定向 URI 和
回环检查：

```sh
node scripts/emulator/stack.mjs ports | while read -r name port; do
  adb reverse "tcp:$port" "tcp:$port"
done
```

`ports`会为每个不同端口打印一行`<name> <port>`：`base`、`google`、`microsoft`，在集成模式下则打印`llm`、`google-control`和`microsoft-control`（`control`共享`base`端口）。该技术栈未设置图像
代理，因此渲染后的邮件返回`proxyBaseUrl: null`，远程图像则从各自源站加载。

## 运行

Docker 必须正在运行。在此仓库的克隆副本中：

```sh
pnpm install
pnpm -F inbox-zero-ai emulator:up
```

该命令会打印：

```text
BASE_URL=http://127.0.0.1:<port>
GOOGLE_BASE_URL=http://127.0.0.1:<port>
MICROSOFT_BASE_URL=http://127.0.0.1:<port>
```

将客户端指向`BASE_URL`。

停止它，包括数据库卷：

```sh
pnpm -F inbox-zero-ai emulator:down
```

`up` refuses to start when `DATABASE_URL`, `GOOGLE_BASE_URL`,
`MICROSOFT_BASE_URL`, or `NEXT_PUBLIC_BASE_URL` already point off loopback.
The Next process receives only local URLs and the emulator client ids
(`emulate-google-client.apps.googleusercontent.com` /
`emulate-microsoft-client-id`). Those are not production credentials.

`up --foreground`保持连接，并在按下 Ctrl-C 时拆除整个栈。

## 种子数据

`up`写入现有的双 provider 种子数据，并在每个 provider 上额外添加一个空邮箱，以便两个用户可以登录：

| 提供方 | 邮箱 | 内容 |
| --- | --- | --- |
| Google | `developer@example.com` | 来自以下位置的演示收件箱：`scripts/emulate-seed.ts` |
| Google | `teammate@example.com` | 空邮箱 |
| Microsoft | `developer@outlook.test` | 空邮箱 |
| Microsoft | `teammate@outlook.test` | 空邮箱 |

A 新增`up`，在`down`之后会迁移全新数据库并重新加载该种子数据。

## 定时发送和草稿

使用 Better Auth 会话 cookie 和`X-Email-Account-ID`标头调用这些接口。同一个 Next.js 应用仍提供网页编辑器所使用的服务器操作。

该栈设置了一个本地`CRON_SECRET`，并每隔几秒用`GET /api/cron/scheduled-actions`轮询`Authorization: Bearer $CRON_SECRET`。A 未来的`sendAt`由该定时器投递。没有
QStash 进程。

安排一次发送。`sendAt`和`remindAt`是 ISO 时间戳，或`null`。A 为 null 的`sendAt`会立即发送。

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

用相同的`clientMutationId`和负载重复该请求会返回原始 id。A 该 id 使用不同负载时会被拒绝。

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

创建、更新并丢弃一个 provider 草稿。响应为`{draftId, messageId, threadId}`。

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

Send that saved draft by admitting a `mail/v1` send operation whose intent
includes `providerDraftId` set to `draftId`. The executor passes it through
the same durable send used by `sendEmailBody.providerDraftId`, which updates
the provider draft and sends it. `queuedAtMs` is the current time in
milliseconds. `notBeforeMs` is only the undo-send and offline hold, so it does
not schedule this send.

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

`POST /api/messages/send`当客户端未使用`sendEmailBody.providerDraftId`时，在`mail/v1`上接受相同的 id。

## 账户、订阅和推送路由

这些路由使用相同的会话 cookie。标有邮箱账户标头的路由
还需要`X-Email-Account-ID`。

该栈启用本地 Apple 签名交易检查
(`APPLE_IAP_LOCAL_TESTING=true`)，以及模拟 APNs 和 FCM 传输
(`APNS_TRANSPORT=fake`、`FCM_TRANSPORT=fake`）。它不会设置 App Store Server
API、APNs`.p8`, 或 Firebase 服务账号密钥。

删除已登录用户。响应`{ "deleted": true }`。该用户的
会话会被移除。所有权冲突返回`400`
`{ "error": "...", "isKnownError": true }`。

```sh
curl -X DELETE "$BASE_URL/api/user/account" \
  -H "cookie: $SESSION_COOKIE"
```

移除一个已连接的邮箱。拒绝移除唯一邮箱会返回`400`，并带有`isKnownError: true`。响应`{ "deleted": true }`。

```sh
curl -X DELETE "$BASE_URL/api/user/email-accounts/$EMAIL_ACCOUNT_ID" \
  -H "cookie: $SESSION_COOKIE"
```

同步一个 StoreKit 2 JWS。响应`{ "premium": { ... } }`。在此栈中，JWS
必须使用本地测试密钥签名。A`transactionId`在没有`signedTransaction`的情况下仍会调用 Apple，并在此处返回`503`。

```sh
curl -X POST "$BASE_URL/api/apple/subscription/sync" \
  -H "content-type: application/json" \
  -H "cookie: $SESSION_COOKIE" \
  -d '{ "signedTransaction": "<jws>" }'
```

Register 一个 APNs 设备令牌或 Android FCM 注册令牌，然后通过
模拟传输发送。测试路由返回`{ "sends": [...] }`，并且`404`，除非`APNS_TRANSPORT=fake`或`FCM_TRANSPORT=fake`。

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

`POST /api/mail/v1/devices`为静默邮箱提示注册设备：`{ "token": "<hex>", "appVersion": "2.0.4" }`（对应 iOS），或`{ "token": "<fcm token>", "platform": "android", "appVersion": "1.0.0" }`。

每次发送都会携带`type`。APNs 发送是`{ "type": "apns", "token", "topic", "sandbox", "payload" }`。FCM 发送是`{ "type": "fcm", "token", "projectId", "message" }`，其中`message`是
HTTP v1 消息正文：静默提示为`data`加`android.priority: "NORMAL"`，
提醒则为`notification`、`data`、`android.priority: "HIGH"`加`android.notification.channel_id`（To Reply 用`mail`，代码用`otp`）。

模拟器从不投递 Gmail 或 Graph 推送，因此请为你的 accounts 触发推送本会引起的推送：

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

`mailbox`运行 provider webhook 提示，包括每账户 20 秒的
合并窗口，因此该窗口内第二次触发不会记录任何发送。`to_reply`从 provider 读取消息并像消息刚刚到达一样发送 To Reply 提醒；每条消息只提醒一次。其他用户的账户会返回`404`。

列出、暂停和取消暂停。`snoozedUntil`必须至少提前一分钟。
列出响应`{ "threads": [{ "id", "threadId", "scheduledFor", "status" }] }`。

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

列出发件箱分类和用户拆分。

```sh
curl "$BASE_URL/api/user/mail-splits" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID"
```

`GET /api/threads?inboxSection=newsletters`和`?category=promotions`会被接受。A 限定在垃圾邮件或回收站的搜索会包含这些文件夹：

```sh
curl "$BASE_URL/api/threads?type=spam&q=invoice" \
  -H "cookie: $SESSION_COOKIE" \
  -H "X-Email-Account-ID: $EMAIL_ACCOUNT_ID"
```

失败运行的日志保留在`apps/web/.tmp/emulator/`下。
