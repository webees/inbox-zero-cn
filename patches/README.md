# 依赖补丁

`@sqlite.org__sqlite-wasm@3.54.1-build1.patch`使旧版 worker 的代理构造与主初始化器的静态代理资源 URL 保持一致。否则，Turbopack 会将其动态 URL 视为 worker 模块依赖并导致编译失败，即使仅使用该包的默认 SQLite 初始化器。邮件搜索使用 SAHPool；应用不会实例化旧版代理。升级到包含相同 bundler 兼容旧版 worker 实现的版本后移除此项，并通过模拟本地搜索浏览器测试套件进行验证。
