# @inbox-zero/cli

CLI 工具，用于运行[Inbox Zero](https://www.getinboxzero.com)- 一个 open-source AI 电子邮件助手。

## 安装

npm CLI 需要 Node.js`>=22.12.0 <26 || >=26.15.1`。如果你使用 Node.js 26，请升级到 26.15.1 或更高版本以包含[JSON.parse security 修复](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability)。

### Homebrew (macOS/Linux)

```bash
brew install inbox-zero/inbox-zero/inbox-zero
```

### 手动安装

从[releases](https://github.com/elie222/inbox-zero/releases)下载适用于你平台的二进制文件，并将其添加到你的 PATH。

## 快速开始

```bash
# Configure Inbox Zero (interactive)
inbox-zero setup

# Start Inbox Zero
inbox-zero start

# Open http://localhost:3000
```

## 命令

### `inbox-zero setup`

交互式设置向导，它：
- 配置 OAuth 提供商（Google/Microsoft）
- 设置你的 LLM provider 和 API 密钥
- 配置端口（以避免冲突）
- 生成所有必需的密钥

配置存储于`~/.inbox-zero/`

### `inbox-zero setup-terraform`

为 AWS 部署生成 Terraform 文件（ECS Fargate、RDS、可选 Redis）。

```bash
# Generate Terraform files in ./terraform (interactive)
inbox-zero setup-terraform

# Non-interactive mode (values read from flags/env vars)
inbox-zero setup-terraform --yes --region us-east-1
```

The generated Terraform uses AWS SSM Parameter Store for secrets and outputs the
service URL after `terraform apply`.

### `inbox-zero setup-vercel`

为`apps/web`链接一个 Vercel 项目，使用
Vercel Marketplace 集成配置 Neon 和 Upstash Redis，并填充所需的环境变量。

```bash
# Interactive Vercel setup
inbox-zero setup-vercel

# Skip provisioning an integration you already have
inbox-zero setup-vercel --skip-neon

# Non-interactive setup with defaults and placeholder provider credentials
inbox-zero setup-vercel --yes
```

Use `--deploy` if you want the CLI to trigger `vercel deploy --prod` after setup.

### `inbox-zero start`

拉取最新的 Docker 镜像并启动所有容器：
- PostgreSQL 数据库
- Redis 缓存
- Inbox Zero Web 应用
- 邮件同步定时任务

```bash
inbox-zero start           # Start in background
inbox-zero start --no-detach  # Start in foreground
```

### `inbox-zero stop`

停止所有正在运行的容器。

```bash
inbox-zero stop
```

### `inbox-zero logs`

查看容器日志。

```bash
inbox-zero logs            # Show last 100 lines
inbox-zero logs -f         # Follow logs
inbox-zero logs -n 500     # Show last 500 lines
```

### `inbox-zero status`

显示正在运行的容器状态。

### `inbox-zero update`

拉取最新的 Inbox Zero 镜像，并可选择重启。

```bash
inbox-zero update
```

## 要求

- [Docker Desktop](https://www.docker.com/products/docker-desktop/)已安装并正在运行
- Google 和/或 Microsoft 的 OAuth 凭据
- LLM API 密钥（Anthropic、OpenAI、Google 等）

## 配置

所有配置都存储在 `~/.inbox-zero/`中：
- `.env` - 环境变量
- `docker-compose.yml` - Docker Compose 配置

如需重新配置，请再次运行 `inbox-zero setup`。

## 许可

请参阅仓库根目录中的 [LICENSE](../../LICENSE)。
