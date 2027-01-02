# E2E 流程测试

端到端测试，用真实 accounts、webhook 和 AI 处理来验证完整的电子邮件处理流程。

## 概览

这些流程测试验证多步骤场景：

- **完整回复周期**: Gmail → Outlook → 规则处理 → 草稿 → 发送 → 收到回复
- **自动标记**: 邮件分类和标签应用
- **出站跟踪**: 已发送邮件的处理和回复跟踪
- **草稿清理**: 用户发送手动回复时删除 AI 草稿

## 设置

### 1. 测试账户

你需要两个连接到测试数据库的电子邮件 accounts：

1. **Gmail 账户**- 通过 OAuth 连接，并具有有效的刷新令牌
2. **Outlook 账户**- 通过 OAuth 连接，并具有有效的刷新令牌

测试设置会自动验证高级版状态，并在缺少默认规则时创建默认规则。

### 2. 必需的密钥（GitHub Actions）

在你的仓库中配置以下密钥：

**E2E 专用密钥：**

| 密钥 | 说明 |
|--------|-------------|
| `E2E_GMAIL_EMAIL` | Gmail 测试账户邮箱 |
| `E2E_OUTLOOK_EMAIL` | Outlook 测试账户邮箱 |
| `E2E_NGROK_AUTH_TOKEN` | 用于隧道的 ngrok 身份验证令牌 |

**标准应用密钥**（与生产环境相同 - 参见[environment-variables.md](/docs/hosting/environment-variables.md)）：

- `DATABASE_URL`, `AUTH_SECRET`, `INTERNAL_API_KEY`
- `EMAIL_ENCRYPT_SECRET`, `EMAIL_ENCRYPT_SALT`
- `REDIS_HTTP_URL`,`REDIS_HTTP_TOKEN`（`UPSTASH_REDIS_URL`和`UPSTASH_REDIS_TOKEN`仍然可用）
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- `GOOGLE_PUBSUB_TOPIC_NAME`, `GOOGLE_PUBSUB_VERIFICATION_TOKEN`
- `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_WEBHOOK_CLIENT_STATE`
- `LLM_API_KEY`

还要设置仓库变量`E2E_FLOWS_ENABLED=true`以启用该工作流。

### 3. 本地开发

进行本地测试时，请设置等效的环境变量并运行：

```bash
RUN_E2E_FLOW_TESTS=true pnpm test-e2e:flows
```

## 运行测试

```bash
# Run all flow tests
pnpm test-e2e:flows

# Run specific test file
pnpm test-e2e:flows full-reply-cycle

# Run with verbose logging
E2E_VERBOSE=true pnpm test-e2e:flows
```

## 测试结构

```text
flows/
├── config.ts              # Configuration and environment
├── setup.ts               # Global test setup (account verification, premium check)
├── teardown.ts            # Global test teardown
├── helpers/
│   ├── accounts.ts        # Test account loading
│   ├── polling.ts         # Wait for state changes
│   ├── email.ts           # Send/receive helpers
│   ├── webhook.ts         # Webhook subscription management
│   └── logging.ts         # Debug logging
├── full-reply-cycle.test.ts
├── auto-labeling.test.ts
├── outbound-tracking.test.ts
├── draft-cleanup.test.ts
├── message-preservation.test.ts
└── sent-reply-deletion.test.ts
```

## 测试场景

### 完整回复周期

1. Gmail 向 Outlook 发送电子邮件
2. Outlook 通过 webhook 接收
3. 规则匹配并创建草稿
4. 用户发送草稿
5. Gmail 收到回复
6. 出站处理进行清理

### 自动标记

- 需要回复的邮件 → 添加标签并创建草稿
- FYI 邮件 → 添加标签，不创建草稿
- 感谢邮件 → 适当处理

### 出站跟踪

- SENT 文件夹 webhook 触发
- 回复跟踪更新
- 不重复执行规则

### 草稿清理

- 用户发送手动回复时删除草稿
- 正确记录 DraftSendLog
- 清理会话中的多个草稿

### 已发送回复保留（sent-reply-preservation.test.ts）

测试后续邮件到达时，已发送的回复（来自 AI 草稿）会被保留：

1. 用户 A 向用户 B 发送电子邮件 → 创建 AI 草稿
2. 用户 B 不编辑直接发送 AI 草稿（直接点击发送）
3. 用户 A 再次回复该会话（第 3 条消息）
4. 验证：用户 B 的已发送回复仍保留在该会话中

### 消息保留

- 不会删除发件人的后续消息
- 用户回复后保留会话中的所有消息
- 同时测试 Gmail 和 Outlook 作为接收方

## 调试

### 日志

测试会通过 ID 运行输出详细日志：

```text
[E2E-abc123] Step 1: Sending email from Gmail to Outlook
[E2E-abc123] Email sent { messageId: "...", threadId: "..." }
[E2E-abc123] Step 2: Waiting for Outlook to receive email
```

### 详细模式

```bash
E2E_VERBOSE=true pnpm test-e2e:flows
```

## 超时

| 操作 | 超时 |
|-----------|---------|
| 邮件送达 | 90 秒 |
| Webhook 处理 | 60 秒 |
| 完整测试周期 | 300 秒 |
| 轮询间隔 | 3 秒 |

## 本地设置指南

### 快速开始

```bash
# 1. Run setup with a named config (won't overwrite your existing .env)
npm run setup -- --name e2e

# 2. Run database migrations with the E2E env
cd apps/web
pnpm prisma:migrate:e2e

# 3. Start the dev server with E2E config
pnpm dev:e2e

# 4. OAuth your test accounts at http://localhost:3000
#    - Sign in with your Gmail test account
#    - Sign out and sign in with your Outlook test account

# 5. Add test account emails to apps/web/.env.e2e:
#    E2E_GMAIL_EMAIL="your-test@gmail.com"
#    E2E_OUTLOOK_EMAIL="your-test@outlook.com"

# 6. Run the tests (loads .env.e2e automatically)
pnpm test-e2e:flows
```

### 使用本地脚本（配合 ngrok）

要运行支持 webhook 的测试，请使用便捷脚本。

#### 前置条件

- **ngrok**: 使用以下方式安装：`brew install ngrok`
- **ngrok account**: Get an auth token from [ngrok dashboard](https://dashboard.ngrok.com)
- **静态域名**（推荐）：在 ngrok 中配置免费的静态域名，以获得一致的 Webhook URL

#### 配置文件设置

Create `~/.config/inbox-zero/.env.e2e` with your E2E configuration:

```bash
mkdir -p ~/.config/inbox-zero
# Add your config to ~/.config/inbox-zero/.env.e2e
```

**必需变量：**

| 变量 | 说明 |
|----------|-------------|
| `E2E_NGROK_AUTH_TOKEN` | ngrok 身份验证令牌 |
| `E2E_GMAIL_EMAIL` | 测试 Gmail 账号邮箱 |
| `E2E_OUTLOOK_EMAIL` | 测试 Outlook 账号邮箱 |

**可选变量：**

| 变量 | 说明 |
|----------|-------------|
| `E2E_NGROK_DOMAIN` | 静态 ngrok 域名（例如，`my-e2e.ngrok-free.app`） |
| `E2E_PORT` | Next.js 的运行端口（默认：3000） |
| `WEBHOOK_URL` | 用于 Microsoft Webhook 的公共 URL（例如，`https://your-domain.ngrok-free.app`） |

**Webhook URL 配置：**

Microsoft Webhook 需要可公开访问的 URL。将`WEBHOOK_URL`设置为你的 ngrok 域名：

```bash
# Keep NEXT_PUBLIC_BASE_URL as localhost for easy browser access
NEXT_PUBLIC_BASE_URL=http://localhost:3000

# Set WEBHOOK_URL for Microsoft webhook registration
WEBHOOK_URL=https://your-domain.ngrok-free.app
```

应用使用`WEBHOOK_URL`（回退到`NEXT_PUBLIC_BASE_URL`）注册 Webhook。

**Google Pub/Sub 配置（Gmail 作为接收方测试所必需）：**

与使用 ngrok URL 动态注册的 Microsoft Webhook 不同，Gmail Webhook 使用 Google Pub/Sub，并在 Google Cloud Console 中配置**固定的推送订阅 URL**。

运行以 Gmail 作为接收方的测试：

1. 前往[Google Cloud Pub/Sub 订阅](https://console.cloud.google.com/cloudpubsub/subscription/list)
2. 找到你的推送订阅（初始设置时创建）
3. 点击**编辑**，并将**端点 URL**更新为：
   ```
   https://your-ngrok-domain.ngrok-free.app/api/google/webhook?token=YOUR_VERIFICATION_TOKEN
   ```
4. 保存订阅

**提示**：使用`E2E_NGROK_DOMAIN`搭配静态 ngrok 域名，这样只需配置一次 Pub/Sub URL。

**标准应用密钥**（与生产环境相同）：

- `DATABASE_URL`, `AUTH_SECRET`, `INTERNAL_API_KEY`
- `EMAIL_ENCRYPT_SECRET`, `EMAIL_ENCRYPT_SALT`
- `REDIS_HTTP_URL`,`REDIS_HTTP_TOKEN`（`UPSTASH_REDIS_URL`和`UPSTASH_REDIS_TOKEN`仍然可用）
- Google OAuth + PubSub 凭据
- Microsoft OAuth 凭据
- AI provider API 密钥（OpenAI、Anthropic 等）

#### 使用脚本运行

```bash
# Run all flow tests
./scripts/run-e2e-local.sh

# Run specific test file
./scripts/run-e2e-local.sh draft-cleanup
./scripts/run-e2e-local.sh full-reply-cycle

# Run on a custom port (useful if port 3000 is in use)
E2E_PORT=3007 ./scripts/run-e2e-local.sh
```

#### 脚本的作用

1. 从以下位置加载环境：`~/.config/inbox-zero/.env.e2e`
2. 启动 ngrok 隧道（如果设置了`E2E_NGROK_DOMAIN`，则使用静态域名）
3. **将 `WEBHOOK_URL`** 导出到 ngrok URL（用于 Microsoft Webhook 注册）
4. 在`apps/web/`中创建符号链接，以便 Next.js 和 vitest 读取环境变量
5. 启动 Next.js 开发服务器
6. 运行 E2E 流程测试
7. 退出时清理进程（Ctrl+C 或运行完成）

## 故障排查

### “未找到账号”

Test accounts aren't in the database. Run `pnpm dev:e2e`, visit http://localhost:3000, and sign in with each account.

### 令牌已过期

OAuth tokens may expire. Run `pnpm dev:e2e` and sign in again at http://localhost:3000.

### 未创建草稿

检查是否已配置 AI API 密钥。规则由测试设置自动创建。

### ngrok 隧道启动失败

- 检查 `/tmp/ngrok-e2e.log` 中的错误
- 确认你的身份验证令牌正确
- 确认该端口未被占用
- **会话数量限制错误（ERR_NGROK_108）**: 免费 ngrok accounts 仅允许 1 个同时会话。终止现有的 ngrok 进程：
  ```bash
  pkill -9 ngrok
  ```

### 应用未通过健康检查

- 检查 `/tmp/nextjs-e2e.log` 中的错误
- 确保已设置所有必需的环境变量

### 未收到 Webhook

- 未使用静态域名时，Webhook URL 每次运行都会变化
- 使用`E2E_NGROK_DOMAIN`以保持 Webhook 注册一致

### Gmail Webhook 未触发（Gmail 作为接收方的测试失败）

Gmail uses Google Pub/Sub which requires **manual configuration** of the push subscription URL:

1. Check that `GOOGLE_PUBSUB_TOPIC_NAME` and `GOOGLE_PUBSUB_VERIFICATION_TOKEN` are set
2. 前往[Google Cloud Pub/Sub 订阅](https://console.cloud.google.com/cloudpubsub/subscription/list)
3. 确认推送订阅 URL 指向你的 ngrok 域名：
   ```
   https://your-ngrok-domain.ngrok-free.app/api/google/webhook?token=YOUR_TOKEN
   ```
4. 如果使用动态 ngrok URL，则每次 ngrok 重启后都必须更新订阅 URL

**注意**：Microsoft/Outlook Webhook 使用 ngrok 时可自动正常工作，因为创建订阅时会动态设置 URL。Gmail 需要手动配置 Pub/Sub。

### Microsoft Webhook 订阅失败

**“NotificationUrl 引用了本地地址”**

Microsoft 需要可公开访问的 URL。将`WEBHOOK_URL`设置为你的 ngrok 域名：

```bash
WEBHOOK_URL=https://your-domain.ngrok-free.app
```

**“订阅验证请求失败。HTTP 状态码为 'NotFound'”**

Microsoft 能够访问你的 ngrok URL，但 Webhook endpoint 返回了 404。这通常意味着：
- ngrok 隧道已断开（检查是否有其他会话接管）
- Next.js 应用崩溃了（检查`/tmp/nextjs-e2e.log`）
- 存在过期的`.next/dev/lock`文件。删除它并重启：
  ```bash
  rm -rf apps/web/.next/dev/lock
  pkill -f "next dev"
  ```

### Next.js 开发服务器锁错误

如果看到“Unable to acquire lock”，可能有另一个实例正在运行：

```bash
rm -rf apps/web/.next/dev/lock
pkill -f "next dev"
```
