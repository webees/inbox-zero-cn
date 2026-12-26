# 恢复组项规范化

原始的 SQL 使用了`\v`，PostgreSQL 15 将其解释为字面字母`v`。修正后的 SQL 使用可移植的八进制转义`\013`来表示垂直制表符。

修改此文件不会重新运行已完成的迁移，也不会清除已记录
的失败。对受影响的数据库使用此步骤，包括原始迁移
已成功完成的数据库。

从`apps/web`运行，并将`DIRECT_URL`设为可写的直连连接，指向
受影响的数据库。确保 Prisma 配置的迁移 URL 指向同一
数据库；预览 URL 变量优先于`DIRECT_URL`。

1. 使用`pnpm exec prisma migrate status`检查迁移历史。
2. 以原子方式应用修正后的 SQL。该锁可防止在去重和规范化之间发生并发的模式
写入；锁超时会保持数据库不变，并允许稍后重试。

   ```sh
   (
     set -eu
     recovery_sql=$(mktemp)
     trap 'rm -f "$recovery_sql"' EXIT
     printf '%s\n' "SET LOCAL lock_timeout = '5s';" 'LOCK TABLE "GroupItem" IN SHARE ROW EXCLUSIVE MODE;' > "$recovery_sql"
     cat prisma/migrations/20260728170000_normalize_group_item_values/migration.sql >> "$recovery_sql"
     psql "$DIRECT_URL" -X --single-transaction -v ON_ERROR_STOP=1 -f "$recovery_sql"
   )
   ```

3. **仅当 SQL succeeds 为 true，且 Prisma 将此次迁移记录为失败时**，将其
标记为已应用：

   ```sh
   pnpm exec prisma migrate resolve --applied 20260728170000_normalize_group_item_values
   ```

   如果该迁移已成功应用，请跳过此步骤。
4. 再次运行`pnpm exec prisma migrate status`，然后正常部署以应用任何
待处理的迁移。

修正后的 SQL 可以安全地重复运行：它会修剪空白、移除空值，
并按照该迁移的所有权与最近性优先级，对规范化后的 patterns 去重。
它无法重建原始 SQL 已成功运行所剥离的字母或删除的记录。如有需要，请从备份恢复这些内容；
不要猜测原始值。不要在 SQL 成功完成之前删除迁移历史，或将失败的
迁移标记为已应用。
