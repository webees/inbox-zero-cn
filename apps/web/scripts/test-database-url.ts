type Environment = Record<string, string | undefined>;

export function getTestDatabaseUrl(shell: Environment, file: Environment = {}) {
  // The suites use truthiness, so even the string "false" would enable destructive fixtures.
  if (
    (shell.RUN_DB_TESTS && shell.RUN_DB_TESTS !== "true") ||
    (file.RUN_DB_TESTS !== undefined &&
      file.RUN_DB_TESTS !== shell.RUN_DB_TESTS)
  ) {
    throw new Error(
      "Use test-db to set RUN_DB_TESTS=true explicitly. Remove conflicting settings from the test env file.",
    );
  }

  const url = shell.DATABASE_URL;
  if (!url)
    throw new Error("请显式设置 DATABASE_URL，指向一个可丢弃的数据库。");
  const target = URL.parse(url);
  // pg 接受通过查询字符串覆盖连接配置。还要检查原始路径，
  // 因为 URL 解析会规范化点段。
  if (
    !target ||
    !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) ||
    !/^postgres(?:ql)?:\/\/[^/?#]+\/(?:test|[\w-]+_test)$/.test(url)
  ) {
    throw new Error(
      "请使用位于回环地址上、名称为 test 或以 _test 结尾且不带 URL 参数的可丢弃 PostgreSQL 数据库。",
    );
  }

  // Prisma 迁移、应用客户端和原生 pg 测试夹具会解析不同的别名。
  for (const key of [
    "DATABASE_URL",
    "PREVIEW_DATABASE_URL",
    "PREVIEW_DATABASE_URL_UNPOOLED",
    "DIRECT_URL",
    "DATABASE_URL_UNPOOLED",
  ]) {
    if (
      [shell[key], file[key]].some(
        (value) => value !== undefined && value !== url,
      )
    ) {
      throw new Error(
        `数据库测试中的 ${key} 存在冲突。迁移和测试夹具请使用同一个可丢弃的 DATABASE_URL。`,
      );
    }
  }
  return url;
}
