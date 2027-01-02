# Devcontainer 设置

## 架构

```mermaid
graph LR
    subgraph Devcontainer
        App[Next.js :3000]
        DB[(Postgres :5432)]
        Redis[(Redis :6379)]
    end

    App --> DB
    App --> Redis

    subgraph External APIs
        Google[Google OAuth]
        LLM[LLM Provider]
    end

    App -.-> Google
    App -.-> LLM
```

## 快速开始

### 1. 在 VS Code 中打开

```
Cmd+Shift+P → Dev Containers: Reopen in Container
```

设置会自动运行（安装依赖、生成密钥、运行迁移）。

### 2. 添加你的 API 密钥到`apps/web/.env`

| 变量 | 来源 |
|----------|--------|
| `GOOGLE_CLIENT_ID` | [Google Cloud Console](https://console.cloud.google.com/apis/credentials) |
| `GOOGLE_CLIENT_SECRET` | 相同 |
| `DEFAULT_LLMS` | `provider:model`用于首选的 LLM provider |
| `LLM_API_KEY` | API key for the configured LLM provider, if required |

**Google OAuth 设置：**
- 创建 OAuth 2.0 客户端 ID（Web 应用）
- 已授权的源：`http://localhost:3000`
- 重定向 URI：`http://localhost:3000/api/auth/callback/google`

### 3. 运行

```bash
pnpm dev
```

打开 http://localhost:3000

## 自动配置的内容

- PostgreSQL + Redis（本地容器）
- 认证密钥（自动生成）
- LLM 配置 placeholders（`DEFAULT_LLMS`,`ECONOMY_LLMS`,`CHAT_LLMS`,`NANO_LLMS`,`DRAFT_LLMS`)
