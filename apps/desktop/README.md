# 桌面应用

托管版 Inbox Zero Web 应用的 Electron 外壳。

## 运行

连接生产环境：

```sh
pnpm --filter @inboxzero/desktop dev
```

连接本地 Web 应用：

```sh
INBOX_ZERO_APP_URL=http://localhost:3000 pnpm --filter @inboxzero/desktop dev
```

登录使用系统浏览器，并通过`inboxzero://`返回。Web 应用的`DESKTOP_AUTH_ORIGIN`默认使用此协议。

## 多个窗口

文件 → 新建窗口（⌘N / Ctrl+N）会打开另一个邮箱窗口。按住 ⌘ 点击或按住 Ctrl 点击切换器中的某个账户，即可在独立窗口中打开该收件箱。每个窗口都会保留各自的账户和大小，并在下次启动时恢复。

点击新邮件通知时，会聚焦已显示该账户的窗口；如果没有，则会打开一个窗口。

## 邮件标记和通知

macOS Dock 标记显示已连接 accounts 的未读收件箱总数，大约每分钟以及窗口聚焦时刷新。Linux 使用系统支持的启动器标记；Windows 目前不显示数字标记。

当应用处于后台时，新的未读收件箱邮件会触发原生通知。通知显示发件人和主题，点击后会打开相应邮件会话。如果 A 登录邮件的主题中包含验证码，则通知标题显示 verification 验证码，正文保留发件人；点击该通知或其“复制验证码”按钮会复制验证码，而不会打开应用。验证码到达时绝不会写入剪贴板。应用启动之前的邮件或超过五分钟前的邮件会被屏蔽，重复的同步结果也不会重播提醒。通知遵循现有的邮箱同步计划（通常约一分钟），而不是通过服务器推送通道。

应用必须保持运行；可以隐藏 Mac 窗口，但完全退出后更新会停止。macOS 通知需要已签名的应用，并在系统设置中授予通知权限。可以通过 OS 通知设置禁用提醒或声音。桌面版发布和托管 Web 端的更改都需要到位；旧版桌面应用会安全地忽略新的集成。

## 记录诊断信息

帮助 → 记录诊断信息…会在用户复现卡顿期间采集 30 秒的性能数据（点击进度通知可提前停止）。它会把`Inbox-Zero-Diagnostics-<timestamp>`文件夹写入“下载”并打开该文件夹：

- `trace.json.gz`：主进程和渲染进程的 Chromium 跟踪记录（时间线、任务、IPC，以及采样的 JS 堆栈类别）。可在 DevTools 性能面板或[Perfetto](https://ui.perfetto.dev)中打开。绘制、图层和 screenshot 类别会被排除，URL 查询字符串会被移除。
- `diagnostics.json`：应用、Electron 和 OS 的版本，各进程的 CPU 与内存，系统内存，邮件数据库文件大小，以及本地邮件引擎的同步和队列计数。其中不包含邮件、主题或地址。

配置了 Sentry 后，应用会提出将两个文件作为附件发送到`User diagnostics`事件（标记`area: diagnostics`），并显示该事件的 ID，供用户向支持人员提供。

## 打包

```sh
pnpm --filter @inboxzero/desktop dist:mac
pnpm --filter @inboxzero/desktop dist:win
```

安装程序生成在 `apps/desktop/release/`中。macOS 打包需要 Developer ID 证书和公证凭据。

### 打包 macOS 菜单栏辅助程序

Obtain a signed universal `InboxZeroMenuBar.app` from the macOS app maintainer.
The helper is built in the separate Swift client workspace, which requires
repository access. If you have access, use a revision that supports
`--auth-status` and `--auth-disconnect`. From that checkout's `ios/` directory, run
`MENUBAR_PROVISIONING_PROFILE=/path/to/profile.provisionprofile scripts/build-menubar-helper.sh`
with a Developer ID provisioning profile for the helper. The script produces
`ios/build/menubar/InboxZeroMenuBar.app`. Stage the signed bundle in
`apps/desktop/build/menubar/` before running the macOS packaging command. The
packager places it in `Inbox Zero.app/Contents/Library/LoginItems/` and preserves
the helper signature and entitlements so the outer app's notarization can cover both.
The hosted Desktop Release workflow stages an encrypted, checksum-pinned copy of
the signed bundle. It uses the `MENUBAR_ARTIFACT_KEY` secret in the
`desktop-release` environment to unpack it. To update the helper, archive the new
signed app with `ditto -c -k --keepParent` and generate a new key with
`/usr/bin/openssl rand -hex 32`. Encrypt the archive with
`/usr/bin/openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt` using that key.
Upload the ciphertext under a new asset name to `desktop-updates` and save the key
under a new secret name in the `desktop-release` environment. Update the asset name,
SHA-256, and secret reference in the workflow together. Packaging checks the
embedded signature and production entitlements on both Mac architectures.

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

- `AZURE_SIGNING_TENANT_ID`/`AZURE_SIGNING_CLIENT_ID`密钥：在签名账户上具有 Certificate Profile Signer 角色的 Entra 应用注册。它没有客户端密钥；该作业通过 GitHub OIDC 登录，因此应用需要为以下使用者配置联合凭据`repo:elie222/inbox-zero:environment:desktop-release`
- `AZURE_SIGNING_PUBLISHER_NAME` / `AZURE_SIGNING_ENDPOINT` / `AZURE_SIGNING_ACCOUNT_NAME` / `AZURE_SIGNING_CERTIFICATE_PROFILE` 变量：证书的主体 CN、账户的区域终结点（例如 `https://eus.codesigning.azure.net/`）、签名账户名称以及证书配置文件名称

本地 `pnpm dist:win` 构建保持未签名。

主进程的错误报告（包括渲染进程、GPU 和原生崩溃）使用可选的 `DESKTOP_SENTRY_DSN` 密钥，并在构建时注入为 `INBOX_ZERO_SENTRY_DSN`。没有该密钥的构建（包括本地开发）不会向 Sentry 报告。

自动更新元数据（`latest-mac.yml` / `latest.yml`）发布到 `desktop-updates` 版本；安装程序仍保留在 `desktop-v*` 版本中。
