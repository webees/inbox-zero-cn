# 一次性 Redis 回归测试

这些需主动启用的测试会在隔离的`redis:7`Docker 容器中执行本地 mail 配额 Lua。它们不会使用已配置的 Redis URL、凭据或现有容器。该测试套件会创建一个名称唯一、不发布端口的容器，并在清理阶段将其移除。

要求：Docker 正在运行，且`pnpm install`已完成。

从仓库根目录运行：

```sh
RUN_INTEGRATION_TESTS=true pnpm --filter inbox-zero-ai exec vitest --run __tests__/redis/local-mail-sync-budget.test.ts
```

直接通过应用筛选器运行 Vitest：根 Turbo 测试任务不会转发这个需主动启用的标志。普通单元测试运行会跳过这些测试，模拟器集成测试套件仍独立于 Docker。

覆盖范围包括原子令牌拒绝、为当前工作预留的余量、应用级容量、Redis 时间补足、自适应恢复、account/app 并发、自有租约释放，以及由另一调用方读取的持久化 provider Retry-After。仅 replaced 使用 Redis 传输层；生产 Lua 和共享冷却解析逻辑保持不变并照常执行。

如果测试运行器在清理前被强制终止，仅移除本次运行由 Docker 检查打印出的名称`local-mail-budget-test-<UUID>`的容器。
