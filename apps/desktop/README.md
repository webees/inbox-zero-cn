# Desktop app

Electron shell for the hosted Inbox Zero web app.

## Run

Against production:

```sh
pnpm --filter @inboxzero/desktop dev
```

Against a local web app:

```sh
INBOX_ZERO_APP_URL=http://localhost:3000 pnpm --filter @inboxzero/desktop dev
```

Sign-in uses the system browser and returns through `inboxzero://`. The web app's `DESKTOP_AUTH_ORIGIN` defaults to this scheme.

## Multiple windows

File → New Window (⌘N / Ctrl+N) opens another mailbox window. ⌘-click or Ctrl-click an account in the switcher to open that inbox in its own window. Each window keeps its own account and size; they are restored on the next launch.

Clicking a new-mail notification focuses a window already showing that account, or opens one if needed.

## Mail badge and notifications

The macOS Dock badge shows the combined unread inbox count across connected accounts, refreshed about once a minute and on focus. Linux uses the supported launcher badge; Windows does not currently display a numeric badge.

New unread inbox mail produces a native notification while the app is in the background. It shows the sender and subject, and clicking it opens that thread. A sign-in email shows its verification code as the title, with the sender kept in the body, when the code is in the subject; clicking that notification, or its Copy code button, copies the code without opening the app. The clipboard is never written on arrival. Mail from before app startup or more than five minutes ago is suppressed, and repeated sync results do not replay alerts. Notifications follow the existing mailbox sync schedule (normally about a minute), rather than a server push channel.

The app must remain running; hiding the Mac window is supported, fully quitting stops updates. macOS notifications require a signed app and notification permission in System Settings. Use the OS notification settings to disable alerts or sounds. Both the desktop release and hosted web changes are needed; older desktop versions safely ignore the new integration.

## Record diagnostics

Help → Record Diagnostics… captures 30 seconds of performance data while the user reproduces a slowdown (clicking the progress notification stops early). It writes an `Inbox-Zero-Diagnostics-<timestamp>` folder to Downloads and reveals it:

- `trace.json.gz`: a Chromium trace of the main and renderer processes (timeline, task, IPC, and sampled JS stack categories). Open it in the DevTools Performance panel or [Perfetto](https://ui.perfetto.dev). Paint, layer, and screenshot categories are excluded, and URL query strings are stripped.
- `diagnostics.json`: app, Electron, and OS versions, per-process CPU and memory, system memory, mail database file sizes, and local mail engine sync and queue counts. It contains no messages, subjects, or addresses.

When Sentry is configured, the app offers to send both files as attachments on a `User diagnostics` event (tag `area: diagnostics`) and shows the event ID for the user to quote to support.

## 打包

```sh
pnpm --filter @inboxzero/desktop dist:mac
pnpm --filter @inboxzero/desktop dist:win
```

安装程序生成在 `apps/desktop/release/` 中。macOS 打包需要 Developer ID 证书和公证凭据。

### 打包 macOS 菜单栏辅助程序

向 macOS 应用维护者获取已签名的通用 `InboxZeroMenuBar.app`。
该辅助程序在独立的 Swift 客户端工作区中构建，需要仓库访问权限。如果你有访问权限，
请使用支持 `--auth-status` 和 `--auth-disconnect` 的修订版本。在该检出目录的 `ios/` 目录下，运行
`MENUBAR_PROVISIONING_PROFILE=/path/to/profile.provisionprofile scripts/build-menubar-helper.sh`
并为该辅助程序使用 Developer ID 描述文件。脚本会生成
`ios/build/menubar/InboxZeroMenuBar.app`。在运行 macOS 打包命令之前，将已签名的包放入
`apps/desktop/build/menubar/`。打包程序会把它放到 `Inbox Zero.app/Contents/Library/LoginItems/`，
并保留辅助程序的签名和权限，以便外层应用的公证能覆盖两者。
托管的 Desktop Release 工作流会准备一份加密且固定校验和的已签名包副本。
它使用 `desktop-release` 环境中的 `MENUBAR_ARTIFACT_KEY` 密钥来解包。要更新辅助程序，
请用 `ditto -c -k --keepParent` 归档新的已签名应用，并用
`/usr/bin/openssl rand -hex 32` 生成新密钥。使用该密钥通过
`/usr/bin/openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt` 加密归档。
将密文以新的资产名称上传到 `desktop-updates`，并把密钥以新的密钥名称保存到
`desktop-release` 环境中。同时更新工作流中的资产名称、SHA-256 和密钥引用。
打包时会检查两种 Mac 架构上的嵌入签名和生产权限。

启动时或登录后，Mac 桌面应用会检查辅助程序的 Keychain 会话，
并在需要重新连接时通过 stdin 向它发送一次性 PKCE 代码。
桌面端会验证辅助程序是否具有预期的 bundle 标识符，以及是否由桌面应用的签名团队提供
Developer ID 签名。在通过 stdin 发送交接信息之前，它会再次验证正在运行的辅助程序进程。
辅助程序可以在桌面应用关闭后继续运行。退出桌面端登录会断开由桌面交接创建的会话。
直接在辅助程序中登录创建的会话保持独立。如果后端拒绝电子邮件验证码会话的交接，
桌面端会提供打开辅助程序以使用 Google 或 Microsoft 登录的选项。

## 发布

推送 `desktop-v*` 标签以构建并发布版本，或手动运行 [Desktop Release 工作流](../../.github/workflows/desktop-release.yml)，可选择是否发布。它会为 arm64 和 x64 打包 macOS（DMG/ZIP）和 Windows（NSIS）。

macOS 版本需要以下 GitHub 密钥：

- `MAC_CSC_LINK` / `MAC_CSC_KEY_PASSWORD` — 用于签名 Mac 构建的 Developer ID Application `.p12`（base64）
- `APPLE_API_KEY_ID` / `APPLE_API_ISSUER` / `APPLE_API_KEY_P8` / `APPLE_TEAM_ID` — 用于对已签名构建进行公证的 Apple 凭据

Windows 版本使用 Azure Artifact Signing 签名，如果未进行签名则会失败。它需要：

- `AZURE_SIGNING_TENANT_ID` / `AZURE_SIGNING_CLIENT_ID` 密钥：一个在签名账户上具有 Certificate Profile Signer 角色的 Entra 应用注册。它没有客户端密钥；该作业通过 GitHub OIDC 登录，因此应用需要为 `repo:elie222/inbox-zero:environment:desktop-release` 主体配置联合凭据
- `AZURE_SIGNING_PUBLISHER_NAME` / `AZURE_SIGNING_ENDPOINT` / `AZURE_SIGNING_ACCOUNT_NAME` / `AZURE_SIGNING_CERTIFICATE_PROFILE` 变量：证书的主体 CN、账户的区域终结点（例如 `https://eus.codesigning.azure.net/`）、签名账户名称以及证书配置文件名称

本地 `pnpm dist:win` 构建保持未签名。

主进程的错误报告（包括渲染进程、GPU 和原生崩溃）使用可选的 `DESKTOP_SENTRY_DSN` 密钥，并在构建时注入为 `INBOX_ZERO_SENTRY_DSN`。没有该密钥的构建（包括本地开发）不会向 Sentry 报告。

自动更新元数据（`latest-mac.yml` / `latest.yml`）发布到 `desktop-updates` 版本；安装程序仍保留在 `desktop-v*` 版本中。
