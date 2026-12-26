# 邮件健康状况

当 Axiom CLI 已通过读取权限身份验证后，从仓库根目录运行`node scripts/mail-health.mjs`。它会对最近一小时的生产日志执行一次聚合查询。退出码 0 表示未发现卡滞、列表不完整、已识别的同步服务器错误、provider 不可用警告或暂缓发送重放；1 表示其中至少一项信号为 observed；2 表示缺少生产日志或作用域同步日志、缺少或未验证 CLI、超时、查询警告或结果不可用。未配置任何警报。

运行`node scripts/mail-health.test.mjs --live-axiom`，使用 APL`print`针对 synthetic 行检查相同的筛选条件。这需要 CLI 访问权限，但不会读取任何数据集，也不会摄取任何内容。如需离线进行输出验证，请省略该标志。

计数代表日志事件。A 单一事件可能产生多条日志，或匹配多个类别。部署后应比较相同时间窗口，并在解读零值之前检查流量。

- `productionEvents`和`syncEvents`统计日志条目。正常同步请求可能不会留下日志，因此作用域内条目为零无法得出结论。已检测到的 A 回归仍优先处理并返回 1。`syncEventsWithErrorMessage`包含重试警告，仅用于诊断。
- `paginationStalls`统计已识别的无效或重复 continuation 错误以及 provider 停止警告。`followUpStalls`分别跟踪后续扫描中的重复令牌。
- `incompleteSenderListings`统计 Gmail 和 Outlook 发件人列表失败次数。同一失败的 Outlook 跟踪记录不计入。
- `syncErrors`统计错误级别事件，包括无效请求。它仅用于诊断，不会改变退出码。
- `syncServerErrors`是同步错误中由中间件报告未处理异常或 provider 初始化失败的那部分。两条路径都会返回 HTTP 500 并触发退出码 1。其他 5xx 响应可能缺少这些日志。
- `providerUnavailable`统计引导、作用域发现、枚举、变更、批量变更和补全过程中的 provider 不可用警告。这包括被同步路由中间件映射为 HTTP 503 的 Graph 错误。警告涵盖 HTTP 5xx 响应、不可用的 Outlook 文件夹以及已知的 Graph 分页失败。未分类异常不能证明发生故障。A 批次可能报告多次不可用读取。
- `heldSendDuplicateAttempts`统计在撤销窗口投递期间再次遇到的持久操作数量，包括崩溃恢复。轮询和失败的调度声明永远不会到达此保护检查。此信号不能证明存在重复投递。

不可用和暂缓的重放警告需要启用插桩的版本。静默路径、无提示的客户端停滞以及未记录日志的故障在此检查中不可见。
