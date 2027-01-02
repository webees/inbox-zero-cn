# 共享邮件引擎：实施计划

围绕共享的 SQLite 引擎构建快速、一致的 web/Electron 邮件客户端，同时保留始终在线的服务器助手。这是唯一的设计与实现参考。

在实现提示词执行之前，该设计仍为提案。该提示词会选择初始 existing-login/backend-mediated 路由，并授权实现和本地 verification。未解决的重要 product/support 决策仍作为明确的关卡；生产发布、合并以及 AI prompt/tool 变更均未获得隐含授权。

附件不再经过引擎。它们会在附加时加入 provider 的邮箱草稿，带文件的发送会从该草稿发出。下文所述的 blob 存储、附件暂存和`/uploads`资源已被移除，仅作为历史保留。

请按顺序阅读，然后在实现过程中参考相关章节：

1. [实现方案](#approach): 范围、简洁性和替换原则。
2. [架构](#architecture): 所有权、一致性、同步、存储、阶段和验收矩阵。
3. [接口](#interfaces): 类型化边界和行为保证。
4. [实现映射](#implementation-map): 源码布局、HTTP 资源、事务、实际流程和决策关卡。
5. [评审说明](#review-notes): 独立评审发现和修正。

<a id="approach"></a>

## 实现方案

在不考虑现有 IndexedDB 缓存和邮箱同步代码的情况下，构建我们会选择的邮件引擎。优先采用小而易于理解的系统，具备清晰的所有权、持久化操作和可观察的正确性。生产范围包括 Web 和 Electron。保留可移植的 TypeScript 边界，以便日后用于 React Native/Expo 收件箱。不要构建推测性的 Swift 支持，也不要迁移当前移动应用。

现有代码是产品行为、provider 相关发现和回归示例的来源。它不是目标架构。不要将旧存储转换为新表，不要用新接口包装旧协调器，也不要复制大型模块后重命名。不要仅仅因为调用方已在使用某个内部抽象就保留它。

在现有应用旁新建一个引擎，然后替换完整的邮箱流程。仅当现有小型工具的职责、依赖、语义和测试比全新实现更契合新设计时，才复用该工具。让无关的在线助手功能继续正常运行；此边界并不意味着要保留有缺陷的邮箱内部实现。

### 我们想要的小型系统

该设计应能通过五项职责加以说明：

1. **邮箱状态**：最新的已接受 provider 观测结果，以及向用户展示的有效状态。
2. **命令**：持久化的用户意图、执行结果和待处理效果。
3. **同步**：获取 provider 变更、安全提交进度并修复偏差。
4. **查询**：基于同一状态派生的列表、拆分、计数、读取和搜索。
5. **平台适配器**：数据库连接、transport/authentication、二进制存储和执行生命周期。

这些是职责，而不是要求创建五个类或包。使用简单的 modules/functions 和显式依赖。仅在真实的平台、provider、持久化或 UI 边界引入接口；不要为每个内部函数都创建接口。

The proposed `mail-core`, `mail-sqlite`, and `mail-react` boundaries protect portability and ownership. Prove them with a working slice before expanding their APIs. Do not grow a framework around them.

在 UI 集成中，`mail-ui`在 Next 路由和本地打包的桌面渲染器之间共享 React DOM 邮件展示层。它不是移动端依赖，也不是额外的状态所有者。平台认证、导航和设置仍由宿主负责。

核心保证：

- A 视图不能独立写入消息状态。所有视图都查询同一个有效模型。
- 可执行命令及其待处理效果会一起提交，然后才向 UI 报告排队成功。未完成的对话意图会被持久记录为准备中，且不产生部分命令效果；目标冻结和完整的待处理效果稍后一起提交。
- 同步进度与相应变更或必需作业一起提交。
- 结果未知的 provider 操作不能被误认为已知失败或可安全重试的操作。
- 核对会恢复 provider 的真实状态；旧的诊断历史并非正确性所必需。

使用类型、模式 constraints、唯一性规则和事务边界，让 make 违规难以发生。不要依赖注释提醒每个调用方记得执行额外的失效处理。

### 从可运行的模型开始，而不是完整的框架

在全面实现之前，先与产品负责人确定具体的摄取路径。当前工作方案是沿用现有产品登录和已连接账户授权，并通过后端代理为 Web 和 Electron 提供邮件访问。将源端口绑定到新的带版本 HTTP 资源，将执行器绑定到后端命令处理。针对现有两个 provider 模拟器，演示 provider -> 后端 -> 引擎 -> SQLite -> UI，以及归档 -> 后端 -> provider -> 核对。测量 baseline，并提交问题供共同评审；不要自行选择另一条生产路径。只有当具体问题需要时，A 直接获取对比才是可选项，并非前提条件。

保持干净的 source/executor 边界，以便未来原生读取可以使用另一个适配器，而无需重写邮箱状态、查询或 UI。现在不要构建未使用的传输层或认证框架。保留产品登录并不会消除未来直接访问所需的 provider 专用 credential/consent 工作；更改读取方式也不会自动改变发送或助手执行的归属。模拟器可确定行为；建模延迟和经授权进行的实机检查可解决其无法回答的 performance/fidelity 问题。

首先使用真实 SQLite 和确定性的 provider 测试夹具，演示一个账户、两个拆分查询和一次归档操作：

1. 摄取一个对话并渲染两个查询。
2. 持久地接纳归档，并展示两个查询及其计数中的一致结果。
3. 处理成功、确定性失败和结果不确定的响应。
4. 在关键步骤之间重启，并在不丢失意图的情况下恢复。
5. 接收一条新消息和一条延迟的旧响应；保留正确结果。

此切片必须确立 state/transaction/query 模型。然后测试跨 tabs/windows 的归属关系以及 provider 特有行为。通过扩展同一模型来添加功能，而不是创建功能专用的缓存和恢复循环。

以下各节阐述需求和候选契约。它们并非要求预先实现每个示例接口、枚举值、调度器抽象或表。若某个 contract 在保留既定需求的前提下可以更小，就改进它并更新本计划。记录重大的 behavior/trust-boundary 变更；普通的内部简化无需新的审批仪式。

保持目标设计明确，但尽早让具体示例证伪它。没有任何图表或类型签名能独自证明正确性。

### 增加复杂度的规则

对于每个新模块、存储表示、持久化状态、重试路径或公共字段，都应能解释：

- 它要解决的必需行为或已复现的故障。
- 现有负责人为何不能更简单地承担该职责。
- 它的生命周期，包括存储数据时的清理与恢复。

不要为每一行代码都设立一套官僚流程。在设计评审中以及变更引入新的状态源或协调机制时，应用这些问题。

优先使用单个事务或更强的现有 contract，而不是再增加监听器、覆盖层、回退、标志或重试计时器。如果多个调用方需要同一个防御性修复，就修复共享的负责人或边界。如果新增异常会让模型明显更难解释，应先修改模型，而不是继续堆叠异常。

有些复杂性无法避免：服务提供方各不相同，请求可能在响应丢失前已经成功，设备也可能停止运行。将这些事实封装在负责的模块中。不要让屏幕或 hook 通过 make 了解 provider 游标、命令结算和存储修复。

避免完整事件溯源、通用事件总线、依赖注入容器、provider 插件框架、面向假设性平台的存储引擎，以及只有一个实际用途的可配置策略。通用抽象 A 必须通过实际使用方或必需边界证明其成本合理。

### 如何处理 AI 和人工评审反馈

评审意见是需要调查的假设。不要自动采纳每条建议的防护措施，也不要仅仅因为某项变更会变大，就无视真实的正确性问题。

对于实质性意见：

1. 说明故障序列及其对用户可见行为或完整性的后果。A provider 保证、具体代码追踪或有针对性的失败测试都是有价值的证据；并非每种罕见故障都能实时复现。
2. 确定应由哪个不变量和模块负责修复。
3. 如果能够捕获该回归，就添加或完善一个聚焦的行为测试。
4. 修复相应的 model/transaction/boundary。删除因该修复而不再需要的变通方案。
5. 重新运行相关测试，并检查公共 API 或状态负责人数量是否出现了不必要的增长。

如果所报告的状态在已强制执行的 contract 下已经不可能发生，应解释该 contract 及其证据，而不是再增加一道防护。如果它是针对尚未支持的未来功能的假设，应明确暂缓。如果顾虑合理但拟议修复过于复杂，应接受该顾虑并选择更简单的修复。

不要为了追求零评审意见而牺牲清晰度。解决高影响的正确性和数据丢失问题；对额外机制要求具体依据。本指南关注如何评估评审，并不意味着要自动生成评审者。

### 保护设计的测试

维护一个独立于生产 SQL/reconciliation 代码的小型语义参考模型。对二者运行有意义的生成 command/observation 序列，并比较有效状态。保留生成种子，以便复现故障。

使用真实 SQLite 适配器 contract 测试，验证事务回滚、唯一性、重启和查询语义。对于有文档说明的 provider 差异以及模拟器行为不足时进行的有针对性实际检查，使用 provider fixtures/emulators。验证跨视图的完整用户流程，而不只是被模拟的方法调用。

按不变量家族进行测试：一个归档场景就应覆盖相关视图之间的一致性；一条过期响应规则就应保护共享该边界的每条摄取路径。当语义确实不同时，例如发送结果不确定与元数据变更可安全重复，再添加单独的用例。

不要固定附带性的函数名、模块布局或私有调用顺序。测试必须允许简化。避免穷举那些根本不应存在于模型中的任意标志组合。遵循仓库测试说明，并对正确性敏感的工作采用务实的 TDD。

自测是实施责任的一部分。使用现有的 Gmail 和 Outlook 模拟器处理相同的语义集成场景，并覆盖真实 SQLite 和实际 UI/engine/provider 路径。独立检查 provider 状态、本地已提交状态以及用户看到的内容。扩展现有浏览器测试工具以支持 Outlook，并增加桌面端覆盖，而不是假定 Gmail 浏览器测试成功就证明两者都成功。通过测试基础设施注入 network/crash/notification 故障，而不是生产环境的 API 参数。

运行这些场景，检查 screenshots/traces/console 的错误和结构化结果，修复所属代码，并重新运行受影响的回归测试。最后完成规定的双-provider 矩阵，并公布准确的命令、结果、产物和缺口。编写测试或在跳过场景的情况下让测试套件通过是不够的。不要改变预期行为，不要 mock 掉正在测试的 engine/store/provider 路径，也不要为了获得通过结果而弱化模拟器语义。架构计划中强制性的自测部分定义了验收矩阵和当前基础设施。

保留常驻助手：在客户端停止时测试其受影响的后端流程，以及随后的客户端追赶。确定性的 LLM 模拟器响应只能证明集成，不能证明 AI 质量。如实报告缺少的 emulator/live-provider 覆盖；不要声称已穷尽证明正确性。

### 替换与迁移

不要交付两个邮箱状态所有者。开发期间，让新引擎隔离在有限的集成接缝之后；每个 account/profile 都恰好只有一个活动命令调度器。将完整流程切换到新引擎，然后移除其旧的 cache/overlay/coordination 路径。

在构建迁移机制之前，确定是否有现有安装存在不可替代的本地草稿、待处理命令、状态不确定的发送或附件文件。可丢弃的 provider 缓存可以删除并重新同步。如果没有需要保留的用户工作，则跳过错导器。如果存在用户工作，则通过一个位于核心之外、集中且可重启的导入流程来保留它。不要因为产品处于 beta 阶段就悄悄抹除它。

现有助手以及任何已安装客户端的契约，凡在使用的，仍是当前产品义务。内部实现可以 replaced，但不要意外破坏外部行为。A 共享服务器辅助程序可根据适配情况复用或重写；其使用年限或现有代码量并不决定架构。

### 完成时应呈现什么

A 开发人员在新增拆分时编写查询定义。A 开发人员在添加归档按钮时提交命令。二者都不编写缓存失效、乐观回滚、provider 特定分支或同步逻辑。

A 开发人员在调查故障时，可以在其所属模块中识别已确认的 provider 状态、待处理意图、执行证据和同步检查点。系统会解释不确定性，而不是将其隐藏在看似成功的 UI 之后。

每个实现里程碑都应报告所展示的行为、运行的测试、移除的旧机制以及剩余的设计决策。最终结果应包含比它所替代的系统更少的独立概念，同时让剩余的复杂性对应真实的产品或 provider 行为。

<a id="architecture"></a>

## 架构

### 设计纪律

保留所需行为和用户工作，而不是当前内部结构。利用现有代码发现 provider constraints 和回归场景；不要机械地迁移存储、包装器、覆盖层或协调器。独立构建新的 state/command/query 模型，并替换完整流程。只复用明确适合其新职责的代码。

下文中的详细契约和数据概念是需要通过一个小型可运行切片来验证的假设。它们不是预先要构建的抽象清单。在证据支持更小的模型时，保持所有权和一致性保证不变，同时简化方法名、状态、表和层。每项实质性新增都应解决真实需求或具体故障序列。

### 1. 决策与剩余实验

| 领域 | 拟定决策 |
| --- | --- |
| 邮箱 UI 的本地来源 | 每个已登录应用配置文件一个规范化 SQLite 邮箱数据库，包含所有已连接的 accounts，并使用带账户限定的身份 |
| React 状态 | 选择、导航、临时编辑器交互；邮箱记录来自引擎订阅 |
| 一致性 | 原子本地提交；持久化待处理命令；感知 provider 的对账；最终与 provider 收敛 |
| 事件历史 | 小型可丢弃诊断日志；不需要完整事件溯源、区块链或历史重放能力 |
| 共享实现 | 可移植 TypeScript 引擎、共享 SQL schema/repository、轻量 React 绑定 |
| 平台特定实现 | 数据库 drivers/ownership、凭据处理、二进制存储、生命周期、IPC、通知、渲染 |
| 桌面端 | Electron；渲染进程和主 UI 线程外使用原生 SQLite；可本地启动的邮件 UI |
| 浏览器 | SQLite WASM/OPFS 由统一协调的所有者托管；显式的浏览器能力校验 |
| 移动端 | 原生 SQLite 适配器；共享引擎在 OS 执行窗口内运行 |
| 助手 | 保留在服务端，独立于已打开的客户端 |
| 登录与 provider 路由 | 供联合评审的工作提案：沿用现有产品登录和关联账号授权；Web 与 Electron 初期通过后端代理访问邮件 |
| 发送与定时任务 | 每项操作只有一个明确的执行权限主体；除非选择另行验证过的替代方案，否则保留服务端 send/scheduling 的持久化语义 |

选择 SQLite 是因为它能在同一个数据库中支持统一的关系型邮箱模型、带索引的有界查询、事务和全文搜索。这并不是说 SQLite 会自动保证同步的正确性，也不是说所有查询都无需索引就能很快。

该工作方案具体可行，但仍需与产品负责人达成一致：复用现有登录凭据和后端 provider 凭据，并使用面向客户端的新邮件 contract。请同时使用两种 provider 模拟器和具有代表性的性能工作负载来验证此 baseline。实施代理应展示证据和疑虑，而不是自行选择其他生产路径。如果存在具体问题值得探究，A 的竞争性直接获取原型是可选的。完整的 A 同步服务器邮箱副本需要单独做出 storage/privacy/cost 决策；本方案不会悄悄引入它。

#### 邮件如何进入客户端

引擎既负责抓取，也负责持久化。SQLite 不会自行填充，接口的存在并不意味着可以推迟接收设计。

```text
Account activation / user demand / wake / notification hint
  -> engine schedules bounded discovery, catch-up, or hydration work
  -> MailboxSource uses the existing app session to call the mail backend
  -> backend uses connected-account credentials to fetch Gmail/Graph
  -> adapter returns normalized observations and progress
  -> one transaction applies observations, pending-command reconciliation,
     derived state, and the checkpoint or durable remaining work
  -> committed revision updates subscribed UI queries
```

账号激活时，发现 provider capabilities/scopes 并建立可恢复的初始化进度。先抓取当前收件箱元数据，使其尽快可用，再在后台覆盖其他必需范围和历史记录。对 visible/selected 附近的会话及邮件正文的抓取请求，应优先于历史正文回填。优先处理当前变更和命令，避免百万封邮件的回填延迟新邮件或用户操作。整个过程始终明确各范围的完成情况。

当用户打开一封正文不在本地的邮件时，阅读器会要求引擎确保该内容可用。引擎会合并并 persists/schedules 这一需求，通过同一来源抓取并提交结果。随后，阅读器会观察到已提交的内容。请求不会向组件返回独立拥有所有权的邮件对象。附件传输遵循相应的 blob job/reference 路径。提供商搜索会发现本地覆盖范围之外的候选邮件，并将其送入规范化接收流程。

拟议的初始网络路径适用于两个提供商和两个首发客户端：

```text
engine host -> authenticated, versioned mail backend -> Gmail/Graph
            <- bounded normalized pages/content     <- provider results
            -> SQLite transaction -> subscribed UI queries
```

这里的引擎宿主指浏览器 worker 或桌面端引擎进程，而不是任意的 UI 组件。其经过身份验证的传输在平台边界接入现有会话。后端提供有界的 provider 集成，而不是未经说明的完整服务端邮箱副本。同步是 active/resumable，不依赖助手处理或 webhook 到达来填充客户端数据库。

元数据、正文、provider 搜索和附件传输初期使用这些后端资源。命令使用后端的执行权限，保留持久化的 send/scheduling 保证。引擎持有本地待处理意图，并核对已确认的结果。请规定与助手共用的有界 endpoint/IPC 约定和配额；并针对两个 provider 模拟器验证近期收件箱接收和 archive/reconciliation。

应用登录与 provider 访问路由是两项独立决策。A 后续原生`MailboxSource`可以直接抓取 Gmail/Graph，同时保持相同的产品账号、引擎、SQLite 模型和 UI 约定。其观测结果必须通过同样的—致性测试。提供商注册、范围、安全的凭据存储、刷新以及可能需要重新授权，仍需要针对 provider 的专门工作；现有应用会话并不是 provider 访问令牌。直接读取不会自动将命令执行或助手工作转移到设备。现阶段不要构建未使用的直接传输、自动路由回退或猜测性的认证框架。

### 2. 正确性的含义

Gmail/Outlook 是 provider 邮件的权威来源。应用负责管理尚未同步的用户意图、本地草稿和应用专属设置。服务器负责管理助手状态和计划操作。没有任何设计能跨离线设备和外部邮件客户端提供即时的全局信息。

我们能够实现并测试的保证如下：

1. 所有邮箱界面都读取同一个有效模型：最新已接受的 provider 状态加上适用的待处理命令。
2. 只有当 A 命令的意图和本地效果已持久提交后，才会报告该命令已排队。
3. 命令 completion/failure、有效状态变更和受影响的投影会原子化更新。
4. 同步进度绝不会超出已提交的更改或已持久记录的必要工作。
5. 旧的响应、过期的工作进程和已移除的 hlbsogtd 都无法覆盖较新的状态。
6. Missed/duplicate webhook 和重放的页面不会永久丢失或重复邮箱更改。
7. 只要凭据、存储、网络和 provider API 恢复可用，提供方恢复和定期对账就会使本地副本收敛。
8. 失败和不确定的命令仍可检查和操作；不会出现永久不可见的乐观成功。
9. 部分本地覆盖范围会明确显示。本地结果为空绝不证明 provider 邮箱为空。
10. 删除符合条件的诊断历史不会影响上述任何保证。

本地修订号用于对单个安装中的提交进行排序，不能对不同设备上的事件进行排序。提供方游标和版本仅根据相关的 provider contract 来解释，绝不会被当作通用的可排序时间戳。

### 3. 包边界

使用以下三个可移植引擎依赖边界，并采用直接的模块子路径导出，而不是汇总导出文件。仅建立首个切片所需的最小包；只有在出现具体使用方时才扩充其内容：

| 包 | 职责 | 禁止依赖 |
| --- | --- | --- |
| `@inboxzero/mail-core` | 可移植的 schemas/models、查询语义、命令状态机、provider 对账策略、同步调度、引擎 API、适配器端口 | React、DOM、IndexedDB、Electron、Expo、Next、Prisma、Redis、仅限 Node 的 API |
| `@inboxzero/mail-sqlite` | Schema/migrations、参数化查询、FTS、持久化 command/job 存储、引擎状态转换的事务性应用、coverage/retention | React、Next、provider 凭据、可移植入口点中的平台数据库导入 |
| `@inboxzero/mail-react` | Thin `useSyncExternalStore` bindings and engine context shared by React DOM and React Native | React DOM、React Native UI 组件、provider 调用、独立的邮箱持久化 |

依赖 direction：apps/platform 适配器依赖这些包；`mail-react`和`mail-sqlite`依赖`mail-core`；`mail-core`不依赖其中任何一个。装配发生在应用组合根中，由它向引擎传入端口。

在各自所属的应用中启动平台驱动程序和传输层。不要为每个小型适配器都创建包。如果未来的直接访问为可移植的 provider HTTP/mapping 逻辑带来了实际的桌面端和移动端使用方，届时再考虑`@inboxzero/mail-providers`。凭据获取和服务器 Redis/Prisma 策略仍留在该包之外。

Shared backend wire encoding/decoding lives in the core protocol modules behind an injected request function; actual authenticated HTTP remains in platform transports. At UI integration, add `@inboxzero/mail-ui` for the two concrete React DOM consumers: the Next mail route and the locally bootable Electron renderer. It depends on `mail-react` and the web email editor, without importing Next/server code. This presentation package is intentionally separate from the portable mobile boundaries; its proposed structure and host integration are in the implementation map.

在适用处使用`@inboxzero/email-editor/core`现有的可移植 draft/HTML 约定。不要将其 Web UI 入口点导入 mobile/core。现有的`packages/api`是一个外部 API CLI，而不是邮件 SDK；保持其职责不变。

直接导入示例：

```ts
import { createMailEngine } from "@inboxzero/mail-core/engine";
import { mailCommandSchema } from "@inboxzero/mail-core/commands";
import { createSqliteMailStore } from "@inboxzero/mail-sqlite/store";
import { useMailboxView } from "@inboxzero/mail-react/use-mailbox-view";
```

所有平台都必须使用同一份 command/reconciliation/query 实现，而不是仅仅共享 TypeScript 类型的复制实现。平台执行策略可以不同，但不得改变结果。A 未来的 Swift 客户端可以消费稳定的 protocol 约定；TypeScript 共享并不保证在 Swift 中零成本复用。

For a future consumer outside the monorepo, build versioned JS/declaration artifacts and consume exact versions. Validate an actual package tarball in a minimal Expo/Metro harness before locking exports/build conventions; this does not require integrating the current mobile application. Do not depend on a developer-specific sibling path or import server source files. Publishing is a later authorized release step, not part of drafting this plan.

创建 workspace 包时，将软件包清单的 COPY 条目添加到两个 Dockerfile 中。让原生驱动不进入 web/server 的安装依赖图。向 CI 添加导入边界检查和可移植包测试命令。

### 4. 本地数据模型与单一所有者

为每个已认证的配置文件使用一个数据库，使统一收件箱查询能够跨 accounts 读取一致的本地修订版本。移除账户时只清除该账户的数据。跨配置文件访问必须通过数据库所有权和已认证的 IPC/session 绑定来禁止，不能只依赖调用方提供的 ID。

完整产品必须考虑这些数据概念。但它们不一定都要成为表或子系统。先实现首个切片的精简架构，再根据 contract 测试数据或实测查询添加有充分依据的结构：

| 概念 | 所有权与用途 |
| --- | --- |
| 账户与 provider 身份 | 以账户限定的 provider ID、能力、连接代次 |
| 已确认的消息与成员关系 | 提供商元数据、message/conversation ID、folders/labels/categories、版本证据、删除状态 |
| 消息内容 | 正文 availability/version 和有界正文存储，与频繁查询的元数据分开 |
| 有效消息状态 | 由引擎维护的已确认状态与待处理命令的结果；作为可变邮箱 flags/membership 的唯一查询来源 |
| 会话摘要 | 派生的索引聚合结果；绝不由 UI 独立编辑 |
| FTS 索引 | 与有效成员关系关联的派生文本索引；索引内容变化时在事务中更新 |
| 命令与各目标的结果 | 持久且不可变的意图、attempts、权限、依赖关系、回执、状态、受保护的 attachment/draft 引用 |
| 草稿与附件引用 | 持久保存的用户工作；草稿具有修订版本，以支持比较并设置式保存 |
| 同步 streams/jobs | 按流的检查点、代次、所有权栅栏、continuation、重试、待处理的数据水合 |
| 覆盖范围与协调扫描 | 精确的同步范围与完整性、扫描代次和进度 |
| App/assistant 元数据 | 将权限和修订版本与 provider 邮箱事实分开 |
| 诊断历史 | 解释状态转换的有界元数据；在运营依赖过期后可删除 |

已确认状态和有效状态是有意设计的两类表示，各自只有一个所有者，并采用确定性派生。可变邮箱事实不得同时存在于具有独立更新规则的线程载荷、按分片记录、SWR 缓存或 FTS 筛选令牌中。

A 拆分是一种持久化的查询定义。查询从有效消息生成会话 IDs/summaries。计数使用同一谓词以及明确的“消息与会话”计数规则。明确做出定义并测试线程匹配：必须应用于同一条消息的条件，不得意外跨线程内的不同消息匹配。应有意保留产品语义，而不是继承实现中偶然产生的行为。

使用带索引的键集分页、确定性的并列排序规则和有界结果大小。不要在 JavaScript 中加载整个账户再对其进行 group/filter。避免使用固定的扫描上限，导致大型邮箱的结果在无提示的情况下不完整。连接和摘要需要针对受支持查询的`EXPLAIN QUERY PLAN`和语料库基准测试。

每个配置文件由单一所有者串行化写入。视图仅在提交后接收变更。A 组合的 list/count/selection 查询在单一快照中读取。A 返回的过期查询不能替换更新的已交付修订。不同窗口可能在不同时刻渲染；subscriptions/focus 追赶保证它们最终收敛到同一已提交模型。

### 5. 命令执行与 provider 权限

公共 UI 提交领域命令。它不会修补数组，也不会直接调用 provider 操作。

命令携带稳定的客户端生成 ID、账户 identity 和不可变负载。使用不同负载复用 ID 会被拒绝。批量命令按目标存储进度；某个目标成功不得导致失败目标消失。尚未发送的兼容元数据命令只有在顺序、撤销和依赖语义保持不变时才能合并。

A 会话操作会在引擎事务中冻结其消息目标。引擎会针对当前已知成员关系进行解析，并报告该会话对于请求的语义是否足够完整。它绝不会将已加载的 partially 页面静默解释为会话中的全部消息。如果需要更多 provider 解析，该操作会保持准备中状态，并通过后端分页`MailboxSource.readConversationMembership`。候选 IDs/continuations 是持久化的；受防护的事务会在执行前冻结已完成的目标集合。拟定的操作边界就是这次冻结提交，因此在准备期间到达的消息 observed 可能被包含，而更晚的消息会被排除。请在 Stage 0 期间确认该时序规则，并在 UI 中如实呈现准备过程。A 完成的 provider 遍历并不保证瞬间获得全局邮箱快照。

接纳不完整会话意图时，仅持久化其 identity/hash 和准备工作。它不会隐藏已缓存的子集，也不会创建可执行负载。冻结事务使整个已解析命令效果原子可见。Exact-target/already-complete 命令可以在接纳期间冻结并推导效果，无需单独的准备阶段。

归档以已知消息为目标；之后收到的消息可以合理地使会话重新回到收件箱。提供商适配器必须执行这些确切语义。不设置永久性的会话隐藏标记。成功归档后，A 后续的外部取消归档会被接受为新的 provider 事实；已完成命令不是会永远重复应用的目标状态规则。

状态推进：

```text
preparing -> queued -> executing -> verifying -> succeeded
                       |             |
                       +-> retry_wait / blocked_auth
                       +-> uncertain -> verifying / needs_attention
                       +-> failed
queued -> cancelled or superseded (only before dispatch)
```

状态名称可在实现期间合并，但分发确定性必须保持明确。`retry_wait`并不表示每一项操作都可以安全重发。过期租约会围栏隔离旧的本地写入者；它们无法撤回已经发送的 HTTP 请求。分发后崩溃的 A 除非已为该操作确定安全重复方式，否则会变成 verification/uncertainty。

使用 provider 响应、后续观察结果和持久化操作回执作为证据。成功命令之后可能发生 A 较新的外部变更；应将成功保留为结果，而不坚持其效果永远存在。模糊的不匹配既不是失败证明，也不是覆盖用户后续操作的许可。

可安全重复的元数据操作仍需要替代检查。发送、伴随 identity 变更的移动以及草稿创建需要针对具体操作的恢复方式。当 provider 不提供幂等性保证时，绝不要声称 provider 副作用恰好执行一次。不确定的发送不得仅仅因为定时器或本地租约到期就重新提交。

为每条命令持久化其执行权限。A 直接客户端和后端不得同时执行同一操作。本地账户工作进程串行执行冲突命令；后端持久化回执对受支持的服务端执行命令去重。与外部客户端的跨设备冲突依据 provider 证据解决，而不是依据设备时钟。不承诺全局全序。

撤销是基于当前状态的新操作，或是在分发前取消。失败仅移除失败的待处理效果，并根据已确认状态加剩余命令重新计算。切勿用旧的整条记录快照覆盖较新的编辑。

在引入新客户端引擎的同时，保留现有的服务端发送账本和定时执行。只有在获得持久化确认后，才将定时操作明确转移给服务端所有权。此后客户端观察该操作；它不再保留另一份可独立执行的副本。保持草稿编辑、待发送项、附件以及已接收的已发送消息身份之间的关联，避免在旧发送完成时覆盖新草稿。

### 6. 同步与修复

将推送视为触发同步的提示。决定进度的是最后提交的检查点，而非最新的 webhook token。在启动、重新连接、恢复、收到通知以及有界的周期性兜底时运行同步。服务端 webhook 确认要在持久化调度或处理提交之后才发出。续订订阅并处理 missing/removed 订阅事件。

每个同步响应都绑定到账户 generation、流、输入检查点、请求 identity 和所有者 fence。检查这些值后，在一个事务中应用变更和进度。重放的工作无害；来自已过期的 sync/reset/account 的响应必须被拒绝。不要吞掉格式错误的必需记录却仍声称覆盖完整。

如果元数据可以先于正文填充提交，则在同一提交中持久化填充任务，并保持内容覆盖不完整。只有在剩余必需工作已持久化且有记录表示时，才允许推进变更发现。在完全同步的覆盖完成之前，不要推进它。

Gmail 的账户历史和 Outlook 的文件夹增量仍是不同的 provider 策略，位于归一化的批量 contract 之后。Outlook 中移除文件夹不会自动删除整个账户中的内容。要显式处理移动、文件夹发现、分类、不可变 ID、重复实体和不透明的增量链接。消息 identity 在所有位置都带账户限定，包括附件和助手元数据关联。

引导和重建使用 provider 专属的 capture/enumerate/catch-up 算法。枚举可能与传入的变更重叠，因此仅凭分页结束并不代表得到一致的快照。持久化扫描 generation 和进度，将扫描前后的变更进行核对，并且只移除已完整枚举范围内未见的成员。A 文件夹扫描不能删除其他位置的邮件。在每次重建过程中保留本地草稿和命令。

A 有效游标可恢复增量工作。Expired/invalid provider 游标会触发限定范围的引导；暂时的 auth/network/storage 失败则不会。填充响应有自己的过期请求防护：获取正文时不得用较新的 label/folder 状态覆盖与旧响应关联的状态。

修复分为三个层级：

1. 读取特定实体，以解决命令不确定性或可疑的本地状态。
2. 在配额预算内定期核对活跃收件箱及其他高价值范围。
3. 当 progress/coverage 无效或不一致持续存在时，重建受影响的同步范围。

将 provider 元数据复制与 body/attachment 保留策略分开。先围绕当前工作定义初始覆盖范围，再逐步回填历史。本地覆盖范围之外的消息仍可通过 provider 搜索发现。本地 deletion/eviction 绝不意味着 provider 已删除。

### 7. 查询、搜索和通知行为

接口规范定义了可观察的查询。A 查询快照携带本地修订版本、行、分页、覆盖范围和 freshness/error 状态。通知使用 invalidate/recompute 查询；它们不携带第二份可变的邮箱副本。

使用一种可移植的查询 AST 来处理拆分、收件箱过滤器和支持的搜索表达式。参数化的 SQL 编译与简单的语义参考求值器必须得到一致结果。保留文件夹与 label/category 之间的差异，同时不把 provider 专属的分支逻辑泄漏到组件中。相对日期查询会记录求值时间，并在相关边界安排刷新，即使邮箱没有发生变更。

全文匹配结果会与当前有效邮箱状态进行关联。新内容的索引与其内容记录一同提交，或者明确标记为不完整，直到后续有界的提交完成。在必需的索引尚未完成时，搜索绝不能声称覆盖完整。提供方搜索回退具有明确的 unsupported/partial 状态；它不得假装每个 provider 查询都具有相同的本地语义。

提供方搜索结果可以将查询作用域的 IDs/ranks 作为派生的发现证据保留，但消息记录始终进入规范的摄取路径。诸如收件箱成员资格这类可变的本地谓词会针对有效状态重新检查。远程搜索无法在仅限收件箱的查询中使已归档消息重新出现。

A 单一查询注册拥有其当前不可变快照。React 绑定读取该`useSyncExternalStore`缓存快照；它们不会在渲染期间执行异步数据库读取。导航和选择保持在 UI 状态中。刷新视图会请求引擎执行工作；它不会重新获取到独立的、具有权威性的 React 缓存中。

### 8. 平台宿主与移动端复用

#### Electron

- 在一个专用实用进程或 worker 中有一个原生 SQLite 所有者；通过异步且经过校验的 IPC 提供给渲染进程。
- 预加载 API 不暴露 SQL、provider token、任意文件系统访问或任意网络请求。
- 所有窗口共享所有权、修订和命令处理。关闭窗口不会销毁持久进度。
- Mail UI/assets 在安装后启动时必须在本地启动，不得下载托管在 Next 的文档。使用共享视图组件提取客户端入口点；不要试图把所有 Next 服务器路由打包进桌面渲染器。
- 将 auth/system-browser 重定向和 account/session 管理保留在 host/backend 边界处。为 IPC 握手添加版本控制，使 hosted/updated UI 无法在无提示的情况下调用不兼容的引擎。
- 在选定最终原生驱动前，在 macOS、Windows 和 Linux 上验证已签名的原生依赖和打包。

#### 浏览器

- 在 worker 中使用 SQLite WASM/OPFS，并跨标签页进行独占所有权协调，基于搜索已在使用的、经验证的 patterns 构建。
- 对受支持的浏览器、持久化、无痕模式、存储压力和 worker 所有权进行明确的能力检查。不要将第二套完整邮箱实现作为隐式的 IndexedDB 回退引入。
- 所有者 failure/freeze 设有有界超时；在旧写入者仍可能运行时，不得窃取锁。A 新所有者从持久化的 fences/checkpoints 恢复。
- 缓存的应用程序资产支持在成功激活后离线重新打开邮件。身份验证、仅服务器端功能以及首次激活具有明确的网络要求。
- 浏览器存储可能被清除或驱逐。在可用处请求持久化，在准入策略中保护用户工作，并明确提示无法保存。若 user/browser 删除整个源，任何绝对保证都无法维持。

#### React Native

- 同一个引擎和 SQL schema/repository 通过原生 SQLite 驱动执行。不要复用浏览器 WASM 运行时。
- 原生适配器提供凭据、文件系统流、唤醒原因、后台时间预算和应用前台状态。
- A 被挂起的应用恢复持久任务；正确性绝不依赖在挂起期间运行的 JS 间隔。
- 前台和后台入口点必须共享独占的 writer/worker protocol，而不仅仅是一个内存中的布尔值。
- 渲染、导航、手势、通知和编辑器集成仍保持原生平台特定。仅在其语义真正与平台无关时才共享 hooks。
- 用一个最小的 Expo 测试装置证明依赖边界，而不是实现完整的移动端收件箱或迁移。生产环境的移动端界面、生命周期集成和当前应用清理属于后续项目。移动端实现细节不得仅为避免清理而改变目标契约。

#### 后端与助手

- 后端边界会验证共享的传输模式定义和已认证的账户范围。它们会转换到现有的`EmailProvider`集成，而不暴露仅服务器端类型。
- 引入可供已安装客户端使用的、带版本的 HTTP contract。Native/shared-client 变更证明了仓库中稳定的 HTTP 例外是合理的；仅限 Web 的设置可以继续使用服务器操作。
- Account/session 授权、令牌刷新、Redis 配额协调、Webhook、调度以及 AI 执行仍在适当情况下由服务器端负责。
- 助手结果引用按账户限定的 provider 身份，并拥有各自的 revision/cursor。A 建议不是已确认的邮箱 mutation。邮箱只能通过命令证据或 provider 观察结果发生变化。
- 用户正在编辑的草稿绝不会被迟到的助手草稿静默 replaced。草稿保存使用预期修订版本；助手内容作为提案到达，直到被明确应用。
- 此架构不要求更改 AI 提示词、工具或工具参数。任何后续此类更改必须单独披露，并遵循仓库要求。

### 9. 登录、传输方案与验证

在大规模实施前，与产品负责人商定提议的 existing-login/backend-mediated baseline。清点双方 provider 模拟器，并用确定性的摄取、命令和重启场景验证此路线。开始验证 baseline 无需实现直接获取。需要时，使用授权的代表性 accounts 进行实时 provider 检查；不要将凭据或私人邮件放入产物中。

测量冷启动元数据引导、增量追赶、正文水合、provider 搜索、附件传输、多账户活动，以及第二台设备的追赶。包含大规模 accounts 和远离后端区域的用户。记录 p50/p95 延迟、provider call/quota 用量、经由后端的字节量、设备 CPU/memory/battery 影响、节流和恢复行为。同时评估 Gmail 和 Outlook，不要只根据其中一种推断。

使用有界批处理、选择性字段和适当的并发。模拟响应丢失、sessions/grants 被撤销、服务器中断和应用重启。复用登录并不意味着保留旧邮箱缓存，也不意味着把服务器操作的返回类型暴露为新的 protocol。桌面宿主必须证明其本地可启动的 engine/UI 安排能够发出已认证请求；将会话处理保留在可移植引擎之外。

如果证据表明存在显著的延迟、带宽、配额或可用性限制，请提出实测问题及备选方案以供共同决定。届时，A 有界直连原生对比可能有用。基准测试结果用于为此次讨论提供依据；代理不会自行替换已商定的生产路由。即使后续设计将读取改为直连，每条命令仍保持单一固定的执行器。

对于 baseline，保留现有账户 identity、登录、已连接的授权和后端刷新所有权。验证会话 expiry/reconnection、账户授权、撤销和自托管行为。A 未来的原生路由必须分别验证 provider 注册、作用域、同意、安全存储、刷新和配额协调。共享产品登录并不意味着 provider 令牌可以直接复制到设备上。A 由服务器签发的短期 provider 令牌仍依赖后端续期，并不自动具备只读性或不受中断影响。

在进行大规模重写之前，记录共同商定的路由和具体契约。包含具有代表性的 requests/responses、认证和故障行为，以及每个验证关口可获得的证据。明确标注未解决的问题和模拟器局限。只维护选定的生产传输方式；source/executor 边界提供了未来的替换接缝。

模拟器 latency/quota 代理测试的是受控假设和恢复行为，而不是真实的 provider/geographic 性能。在决策中区分实测的本地行为、建模场景和 provider 实测证据。结果还必须表明，在选定的协调策略下，客户端回填不会让常驻助手工作长时间得不到执行。

### 10. 存储生命周期、历史与用户工作

为 metadata/content、已下载附件和诊断历史设置有限预算。初始诊断方案为每个配置文件最多保留七天且大约 10 MiB 的符合条件的记录历史，以先触发者为准；再根据实际 encoded/index 开销进行调整。这不限制待处理操作或完整数据库文件。

常规诊断条目中不保留邮件 bodies/attachments 全文。导出诊断时清除私密内容。将未解决的操作、去重回执、必需的 deletion/version 防护标记以及被引用的 draft/attachment 数据作为操作状态保留，直到其明确的安全期限结束。A 基于时间的日志清理不能间接使其过期。

命令准入限制和压力处理可防止无限增长的离线队列。如果持久化准入失败，要说明该命令未入队，不要假装成功。回执过期后，拒绝足够旧的重复提交，而不是将其当作新操作处理。在后端和客户端一致地定义这一期限。

以小型维护批次删除符合条件的行，并复用空闲页。在支持的情况下配置增量回收；不要在每次清理时都执行整个数据库的 VACUUM。SQLite WAL/checkpoint 文件是内部的崩溃恢复存储，与我们的诊断日志不同；请使用适合运行时的持久性设置，并测量其物理占用。

附件使用 blob 端口、有界分块、持久化暂存和 DB 引用。由于文件系统和 SQLite 的提交不在同一个事务中，请先写入持久化的暂存文件，再提交其引用；宽限期后清理未被引用的文件。在草稿或待处理命令仍引用某个 blob 时，绝不删除它。发送草稿会冻结其内容修订；之后的编辑会形成新修订。

数据库损坏恢复必须区分可替换的 provider 数据与不可替代的本地草稿和命令。不要对每个 open/migration 错误都以删除数据库来应对。Preserve/export 可恢复的用户内容，隔离受损存储，并重新同步可替换状态。Encryption/key 管理按威胁 model/platform 决定；仅凭 SQLite 本身并不能提供加密存储。

### 11. 实施顺序与审查关口

每个阶段只有一个负责人和一个验收边界。此顺序并非要求在该计划仍处于审查期间就开始实施。

#### 阶段 0 —— 候选契约、不变量、传输证据

- 使用 archive/new-message、过期水合、遗漏 webhook、不确定发送、部分搜索和并发草稿场景，审查实现方案与接口章节。将签名视为可在工作切片中简化的候选项。
- 将现有的 UI 行为映射为明确的查询和命令语义，包括 provider 差异。
- 与产品负责人就 existing-login/backend-mediated 提案达成一致；明确各平台的会话集成和后端执行归属，然后使用两个 provider 模拟器验证 baseline。
- 选择最低限度的 SQL/FTS 功能配置和驱动候选项；验证事务、取消行为、迁移锁定和打包运行时加载。
- 在测量实现之前，定义参考设备、语料库和拟议的性能预算。

退出标准：已达成一致的不变量、候选契约、由可用的 Gmail 和 Outlook 模拟器切片支撑的正式 ingestion/routing 决策记录、平台能力矩阵，以及书面的失败状态示例。下一个切片会先验证更广泛的本地契约，再扩展其 API 界面。任何未决决策都不得隐藏在适配器的实现中。

#### 阶段 1 — 共享包和跨平台垂直切片

- Scaffold `mail-core`, `mail-sqlite`, and `mail-react`; add Docker/CI/package boundaries.
- 实现一个全新的最小规范化架构、SQL 驱动契约、两个带计数且可观察的拆分查询，以及一个使用确定性 provider 测试夹具的持久归档命令。不要为了获得此切片而包装旧的 mailbox/cache 模块。
- 演练成功、明确失败、不确定结果、重启、新邮件到达和延迟旧响应等场景。如果这些流程需要零散的特殊情况，请在扩展功能之前简化契约和状态模型。
- 包含一个未完全缓存的会话：持久成员资格准备、分页、新到达 before/after 目标冻结、cancelled/restarted 准备，以及冻结后拒绝延迟到达的解析结果。
- 在桌面端和浏览器 SQLite 上运行完全相同的 archive/new-message/restart contract 测试夹具。使用一个最小的 Expo 脚手架检查包加载和 transaction/query/command 冒烟检查；未来的完整移动端适配器必须在发布前通过完整测试套件。
- 在该脚手架中安装打包构建，以便尽早发现 Metro/export/type 不兼容问题，而不集成当前移动应用。

退出标准：归档后两个视图和两个 windows/tabs 保持一致；新消息会返回该会话；重启后保留待处理意图；便携包在 Expo 中加载并运行冒烟场景，且不依赖 web/server。

#### 阶段 2 — provider 复制与修复

- 在所选传输层之后实现 Gmail/Outlook provider 适配器。
- 添加可恢复引导、持久水合、各流检查点提交、过期响应拒绝、folder/identity 处理和 reset/reconciliation 扫描。
- 添加遗漏推送回退和订阅生命周期处理。将发现进度与 content/index 完整性分开。

退出标准：provider 模拟器和实时 contract 检查表明，在 lost/duplicate 通知、游标过期、崩溃和并发邮箱变更之后仍能收敛。旧响应不能错误地恢复已删除或已归档的状态。

#### 阶段 3 — 完整的命令和草稿行为

- 添加 read/star/labels/folders、trash/spam、批量结果、cancellation/undo、身份认证阻塞、不确定结果和按实体串行化。
- 整合持久发送、草稿、附件、稍后提醒和服务器调度操作，并明确转移权限。
- 添加助手元数据摄取，并保护正在进行的编辑。

退出标准：不丢失草稿，不盲目重试重复发送，不遗留乐观成功状态，不让回滚覆盖较新的意图。后端回执保留期限与已安装客户端的重放时间范围必须一致。

#### 阶段 4 — 替换 UI 邮箱状态所有者

- 将列表、拆分视图、组合收件箱、计数、阅读器、搜索和操作消费者迁移到引擎外立面。
- 在每个完整流程切换时，移除各视图的 mutation 覆盖层和独立持久化的邮箱查询载荷。
- 保持非邮件 SWR/settings 流程不变；这不是对无关应用数据获取的重写。
- 使用相同的门面和绑定来记录未来原生集成的接入点；在此工作流中不要扩展或迁移当前的移动收件箱。

退出标准：所报告的 archive-in-one-split/stale-in-another 类缺陷在列表、计数、搜索、阅读器、标签页和账户切换中均已覆盖。UI 组件绝不会在 remote/cache/synced 邮箱副本之间做选择。

#### 阶段 5 — 平台完善与大邮箱 verification

- 完成本地桌面启动、进程恢复、通知、打包依赖、更新兼容性和浏览器离线资源。
- 验证桌面端 process/background-window 恢复和有界引擎 run/resume 行为。完整的移动端 OS 生命周期 verification 推迟到移动收件箱项目。
- 在大型邮箱下演练存储压力、blob 清理、查询计划、公平性、保留策略和限定范围的修复。

退出标准：在受支持的运行时矩阵上，实测性能目标和故障场景均通过；后台工作不会挤压交互，也不会导致无界增长。

#### 阶段 6 — 切换与发布门槛

- 在实施迁移前，先盘点不可替代的本地用户工作。若不存在此类工作，则跳过导入器并重新同步可丢弃的 provider 缓存。否则，冻结旧邮箱写入器，并保留命令 ID、草稿 revisions/content、发送状态不确定的情况以及附件引用。
- 在需要导入器的地方，将其保留在核心之外，并让 make 它在 durable/restartable 中具备源 identity、逐项去重、verification 和切换标记。IndexedDB 与 SQLite 无法共享原子事务，因此要以幂等方式导入，且绝不同时运行两个调度器。
- 在验证用户工作之前，不要清除旧存储。回滚时不要重新启用旧调度器；保留可恢复数据并发布兼容性修复。
- 在受支持的升级窗口结束后，移除过时缓存、代码路径和仅用于导入的逻辑。不要保留无限期的双写层。
- 如有帮助，可使用只读影子比对；绝不要对真实 writes/sends 做影子写入。

退出标准：Web 端和桌面端使用共享核心，其迁移保留用户工作，回归矩阵通过，诊断信息能够在无私有内容的情况下解释 pending/blocked/uncertain 操作。A 生产移动端迁移不是发布前提。

### 12. 受影响的现有 web/desktop 代码

这些是 replacement/reference 位置，而非提取目标。它们指明需要考虑的行为以及要淘汰的机制。现有源文件不得决定新模块或模式结构：

| 当前区域 | 目标 |
| --- | --- |
| `apps/web/utils/email-cache/database.ts`, `local-mail-*`, `mailbox*.ts` | 共享的规范化 SQL 模式、存储、同步任务、保留策略 |
| `search-query.ts`,`search-index*.ts`拆分谓词 | 可移植的查询语义；共享 SQL/FTS 实现；移除单独的 source/index 投递 protocol |
| `mail-mutations.ts`, `mail-mutation-*.ts`, `useMailMutationOverlay.ts` | 共享的命令状态机与有效状态投影；移除特定于视图的调和逻辑 |
| 邮件`use-mail-threads`, 组合列表、阅读器和计数钩子 | 轻量的引擎查询订阅 |
| `utils/email/local-mail-sync-types.ts`及操作校验 | 明确的可移植契约；停止从服务端实现函数推断传输类型 |
| `utils/gmail/local-mail-sync.ts`, `utils/outlook/local-mail-sync.ts` | 所选传输背后的提供方语义；保留服务端 auth/budget 边界 |
| `utils/email/types.ts` | 为服务端工作流保留服务端抽象；引入窄范围的可移植邮箱契约，而不是导出 Node/Prisma-coupled 类型 |
| `utils/email/durable-email-send.ts`, 计划操作 | 保留服务端 receipt/authority 语义；暴露可移植的操作结果 |
| `apps/desktop/src/main.ts`, `preload.ts` | 托管一个引擎进程和一个窄范围、经验证的门面 |
| `utils/offline/mail-cache.ts` | 仅浏览器使用离线外壳；桌面端使用本地应用资源 |

生产原生调用方的集成属于后续工作流。其当前的存储或钩子结构不是目标设计的约束条件。请勿在本公开仓库的计划和 GitHub 元数据中保留私有调用方的实现细节。

### 13. 验证与验收证据

运行 creating/updating 测试前，请先查阅仓库的测试说明。如果尚未安装依赖，请在测试前安装。除非有明确的请求，否则不要运行 dev/build 或应用`build:ci`。仅做计划的变更不需要应用测试。

实施期间必需的行为测试套件：

- **模型与 SQL 一致性**：针对简单参考模型生成序列；每次提交转换后，所有 views/counts 都与有效消息一致；随机页面顺序、重复投递、失败和重启点。
- **持久性**：在 before/after 命令准入、调度、provider 成功、本地提交、同步检查点、迁移导入和 blob 引用提交过程中崩溃。使用真实数据库事务验证每个 SQLite 驱动，而不仅是模拟。
- **竞态情形**：新邮件到达时归档；成功后外部取消归档；过期的 body/list 响应；乱序的 read/unread；批量部分成功；所有者替换； hydration 期间账户登出；assistant/send 响应到达时编辑草稿。
- **提供商情形**：Gmail 历史记录缺口；Graph 重复实体、文件夹 move/removal、不可变 ID 与重置；遗漏 webhook；throttle/auth 恢复；范围扫描在完成前被中断。模拟器是必要的，但模拟器未建模的行为仍必须进行真实的 provider contract 检查。
- **UI 情形**：两个 tabs/windows、split/account 开关、搜索到阅读器、合并收件箱与计数、离线重新打开以及失败操作。检查生成的浏览器截图，确认面向浏览器的变更。原生挂起和完整的移动端交互检查属于后续的移动端收件箱发布。
- **存储情形**：quota/disk 已满、保留策略变更、日志清理、受保护的 drafts/commands、迁移失败、不支持的 FTS 功能、部分内容、损坏隔离。
- **打包**：浏览器 WASM 资源解析、原生桌面 ABI/signing、Metro 依赖图、实际使用包 tarball、拒绝旧客户端 protocol、自托管配置。

#### 使用两个 provider 模拟器执行强制的智能体自测

实施智能体负责运行、检查和修复其测试。编写测试、完成实现或报告模拟单元测试全部通过，并不算完成。每个里程碑都必须留下可复现的命令和证据，证明其所声称的行为。

复用现有的`@inbox-zero/emulate`Google/Microsoft 服务、集成辅助工具、模拟 Playwright 运行器和 quota/latency 模拟基础设施。不要在邮件引擎内创建与之竞争的模拟 Gmail/Graph 实现。保留用于模型测试的小型确定性 provider 夹具；集成验收使用真实的 HTTP provider 模拟器。

准备此计划时已验证的现有基础设施：

| 现有入口点 | 它所确立的内容 / 需要扩展的内容 |
| --- | --- |
| `apps/web/package.json`: `emulate:google`, `emulate:microsoft` | 可以使用生成的种子启动两个 provider 服务 |
| `docker-compose.dev.yml`: Google 和 Microsoft 模拟器配置 | 两个提供商的本地服务接线 |
| `apps/web/__tests__/integration/helpers.ts` | 共享的 Gmail 和 Outlook 测试装置；酌情 reuse/refactor 其测试设置 |
| `apps/web/__tests__/integration/outlook-mail-view-parity.test.ts` | 现有的 Outlook emulator/provider 集成覆盖 |
| `apps/web/playwright.config.mjs` | 当前主要的浏览器测试装置启动 Google；它本身不能证明 Outlook 在浏览器中具有对等表现 |
| `apps/web/__tests__/playwright/mail-simulation/` | 现有的 Gmail quota/latency 代理和 UI 工作负载；扩展 provider 覆盖范围，或在此测试装置内添加一个小型 provider 专用扩展 |

要求使用一套通用的语义场景套件，针对 Gmail 和 Outlook 参数化运行，并明确列出 provider 特有的预期差异。将 Outlook setup/auth/browser 接线添加到现有测试装置；不要只是给 Gmail 夹具换标签。运行真实的 SQLite 和生产 engine/adapter 代码。在选定的由后端介导的流程中，使用一次性真实本地 DB/queue 依赖进行验收，以验证服务器 receipt/webhook 持久性；模拟持久化无法证明这一保证。

对每个适用场景断言三个可独立观测的结果：

1. 通过其 provider API 或文档化控制接口读取提供商模拟器状态，独立于生产 normalization/query 函数。
2. 通过有边界的只读测试检查接口查看本地已提交的 mailbox/command/checkpoint 状态。
3. Visible UI behavior across views/tabs, including counts, operation failures, and content rendering.

在网络完成前断言预期的临时待处理状态，以及完成后最终达成的 provider/local/UI 一致。不要期望 provider 状态立即反映离线意图。通过 provider/emulator 控件为 provider 侧状态预置并变更接收邮件、外部 archive/unarchive、文件夹移动和类助手操作；不要通过直接编辑 SQLite 来伪造这些事件。

两个提供商所需的场景矩阵：

- 全新账户 -> 实际元数据摄入 -> list/counts -> 按需正文 -> 搜索 -> 从持久化存储重新打开。
- 从 UI 归档 -> provider 状态 -> 所有受影响的 splits/counts/readers；然后向同一会话发送新邮件。
- Read/unread、labels/categories/folders、trash/restore、多账户隔离，以及部分批量操作失败。
- 外部 provider 发生变更但通知被抑制 -> 定时追赶 -> 正确更新 UI。还包括 duplicate/out-of-order 提示和已过期的同步位置。
- Slow/failed 获取、限流、认证过期、明确的 mutation 拒绝，以及响应被故意丢失时 provider 成功的情况。
- 在存在待处理命令或未提交同步工作时重启 engine/browser/desktop 进程；验证恢复情况以及不存在盲目重复发送。
- history/content/search 部分覆盖、回填中断、存储故障和日志清理，同时保护必需的操作状态。
- 草稿编辑和附件在重启后保留、编辑期间发生 assistant/provider 更新，以及新编辑之后延迟到达的发送确认。
- 与助手共存：客户端已停止，而后端正在处理预置的确定性规则；确认 provider 效果及客户端稍后的追赶。测试重写所影响的共享 helpers/endpoints，以检查助手回归。

在将某个场景用作验收证据前，先清点模拟器缺少的能力。必要时扩展仅用于测试的故障代理或现有模拟器 fixture/control 层。区分调度前失败与模拟器已执行操作后响应丢失。不要向生产领域接口添加故障标志。不要为了 make 测试通过而削弱预期或教会模拟器接受错误请求。将针对真实 provider 不支持的测试明确分类，并报告其覆盖缺口。

使用现有本地 LLM 模拟器进行确定性的助手集成测试；它可以在不引入模型随机性的情况下演练真实的 request/tool 管道。它不能确立真实模型质量。如果实现会改变实际的 prompts/tool 行为，请遵循独立的评估要求；默认情况下这些改动不属于本计划。

智能体必须执行的循环是：预置隔离场景、运行实际流程、检查 provider/local/UI 状态和产物、诊断失败、修复所属模块，然后重新运行该场景及受影响的回归测试。检查截图、浏览器错误、跟踪记录、网络证据和结构化模拟结果。重点检查通过后，在里程碑边界运行完整且必需的 Gmail/Outlook 回归矩阵。A 跳过、超时、流程阻塞、依赖不可用或仅作提示的加载失败结果都不算通过。保留失败的 attempts 作为证据，而不是用无限重试来掩盖不稳定性。

适用时可复用的现有命令：

```sh
pnpm install
pnpm test-integration
pnpm -F inbox-zero-ai test:playwright:emulated mail
pnpm -F inbox-zero-ai test:playwright:emulated automation
pnpm -F inbox-zero-ai test:mail-loading
```

Focused spec paths are preferred while iterating. The implementing agent must add documented provider selection and desktop engine/UI runs to the harness before claiming dual-provider/desktop coverage; the commands above do not currently prove every matrix cell. Use synthetic accounts and disposable local infrastructure. Follow repository requirements for build/dev authorization and bounded harness execution; do not start tests during plan-only work.

当前加载模拟可能成功结束，但同时记录`loaded: false`或受阻的交互。其 README 明确区分了发现的问题与通过的行为。对于启动验收，应将必需的结果提升为断言，或添加一个在这些结果未满足时失败的结果校验器。绝不能仅凭其退出状态就将其作为产品 correctness/performance 证据。

每个里程碑都报告确切命令、provider/runtime、种子或场景 identity、pass/fail/skip 计数、产物路径和遗留限制。大型 SQLite 语料库测试本地 query/storage 扩展性；provider 模拟器测试摄入和 API 行为。两者都不能替代真实的 provider 认证、地理、投递或未文档化的语义。实时检查仅限于这些缺口，而不是避免基于模拟器自测的理由。

使用约 10k、100k 和 1M 条邮件元数据行的语料库，包含真实的 body/attachment 分布、长会话、多语言搜索、多个 accounts 和混合的 Gmail/Outlook 成员关系。不要将重复的仅 worker 索引基准标记为产品验收。

拟按已声明的参考硬件批准以下目标：持久化 metadata-action 反馈的 p95 在 100 ms 内，缓存对话导航在 100 ms 内，受支持的已索引本地查询第一页在 150 ms 内，交互式回访用户桌面收件箱在 1 秒内。衡量端到端呈现，而不只是 SQL 时间。报告 cold/warm 运行、p99 停顿、内存、物理存储、后台 CPU/battery 和同步延迟。New-account/provider 延迟有单独的预算和如实反映状态的 loading/coverage 状态。A 未达目标会触发性能剖析和明确的权衡评审，而不是悄无声息地放宽目标。

提供隐私安全的诊断信息，包括账户代次、本地修订、上次完成的同步、游标年龄、覆盖范围、待处理作业、命令 age/status、修复次数、查询耗时和存储压力。常规诊断输出中不得包含 provider 令牌、原始不透明游标、正文、地址和主题。

### 14. 参考资料

- [SQLite 原子提交](https://www.sqlite.org/atomiccommit.html)— 本地事务保证与假设。
- [SQLite FTS5](https://www.sqlite.org/fts5.html)— content/index 一致性与受支持的查询特性。
- [SQLite 浏览器持久化](https://www.sqlite.org/wasm/doc/trunk/persistence.md)— OPFS 所有权与持久化 constraints。
- [SQLite 清理选项](https://www.sqlite.org/pragma.html#pragma_auto_vacuum)— 行删除与物理空间回收。
- [Gmail 同步](https://developers.google.com/workspace/gmail/api/guides/sync)和[推送可靠性](https://developers.google.com/workspace/gmail/api/guides/push)— 检查点、过期历史与遗漏通知。
- [Graph 增量概览](https://learn.microsoft.com/en-us/graph/delta-query-overview),[邮件文件夹增量](https://learn.microsoft.com/en-us/graph/delta-query-messages), 以及[不可变 ID](https://learn.microsoft.com/en-us/graph/outlook-immutable-id)— 针对 provider 的特定 identity 与变更语义。
- [Electron 实用进程](https://www.electronjs.org/docs/latest/api/utility-process)— 桌面宿主机制。
- [Expo SQLite](https://docs.expo.dev/versions/v55.0.0/sdk/sqlite/)— 原生适配器候选；需对照使用方应用实际支持的运行时进行验证。
- [React 外部存储](https://react.dev/reference/react/useSyncExternalStore)— 稳定的 snapshot/subscription 绑定。

<a id="interfaces"></a>

## 接口

这些是候选应用契约，并非生产声明，也不是已完成的 SDK。TypeScript 代码块表达预期结构。请通过首个可用切片进行验证和简化，再扩展 API。不要预先为本文件中的所有 interface/status 搭建脚手架，也不要为了让它们适配而保留旧的缓存架构。在实现中，使用 Zod 定义可序列化的 domain/wire 载荷并推断其类型；不要维护相互匹配的手写接口和模式。即使实现变得更小，必需的行为保证仍须保持。

Web 和 Electron 是首批生产环境使用方。React Native/Expo 的可移植性是包边界要求，并配有最小兼容性测试工具。完整的移动端迁移暂缓；未来对 Swift 的支持意味着可复用的 semantics/protocols，并不承诺 Swift 能直接运行 TypeScript 核心。

### 1. 边界图

```mermaid
flowchart TD
  UI[Web or desktop UI] --> Facade[MailClient facade]
  Future[Future native UI] -.-> Facade
  Facade --> Engine[Shared TypeScript engine]
  Engine --> Store[Shared SQLite repository and queries]
  Store --> Driver[Platform SQLite driver]
  Engine --> Mailbox[MailboxSource port]
  Engine --> Commands[OperationExecutor port]
  Engine --> Assistant[AssistantStateSource port]
  Engine --> Blobs[BlobStore port]
  Mailbox --> Transport[Proposed authenticated backend transport]
  Commands --> Authority[Explicit execution authority]
```

门面可以是一个进程内对象，也可以是具有相同可观察行为的 IPC/worker 代理。它绝不是通用的 SQL 或 HTTP 隧道。只有引擎宿主才能构造特权端口。

待共同确认的工作提案将`MailboxSource`绑定到通过现有产品会话认证的带版本后端邮件资源，并将`OperationExecutor`绑定到 Web 和 Electron 的后端命令执行。现有的已连接账户凭据仍由服务器拥有。请使用一个包含 Gmail 和 Outlook 模拟器的 ingestion/command 切片验证此具体路线。A 未来的直接原生源必须产生相同的观察结果并通过相同的行为契约；它不需要第二个引擎，也不需要转移写入权限。现在不要实现未使用的源。

### 2. 身份、修订与领域所有权

```ts
type AccountId = string;
type MessageKey = { accountId: AccountId; messageId: string };
type ConversationKey = { accountId: AccountId; conversationId: string };
type OperationKey = { accountId: AccountId; operationId: string };
type DraftKey = { accountId: AccountId; draftId: string };

type LocalRevision = {
  databaseEpoch: string;
  sequence: number;
};

type AccountSession = {
  accountId: AccountId;
  generation: string;
};

type ProviderReference = {
  provider: "google" | "microsoft";
  messageId: string;
  conversationId: string;
  version: string | null;
};
```

- 当数据库被 replaced 时，数据库纪元会改变。序列是在一个纪元内单调递增的安全整数。IPC/wire 边界不要求 JavaScript`bigint`或`Date`序列化。
- 账户代次会在 disconnect/reconnect 或权限变更型重置时改变。每个在途响应都会由该代次围栏保护。
- 除非某个 provider 适配器记录了排序规则，否则提供程序版本是不透明的。Graph 变更 keys/delta 链接不按字典序或时间戳进行比较。
- A 原始 provider ID 绝不会被用作跨账户全局键。Outlook 适配器会在支持时请求不可变身份，并明确处理已记录的 identity 例外。
- 缺失的元数据与已知为空的元数据不同。A 部分水合响应不能仅因省略了某个字段就清除该字段。
- 保持 provider 文件夹、Gmail 标签和 Outlook 类别可区分。规范化可查询的角色，如 inbox/trash，而不要假装所有 provider 概念都是相同的。

### 3. 查询 contract：统一的生效邮箱模型

```ts
type MailPredicate =
  | { kind: "all"; predicates: MailPredicate[] }
  | { kind: "any"; predicates: MailPredicate[] }
  | { kind: "not"; predicate: MailPredicate }
  | { kind: "role"; role: "inbox" | "sent" | "draft" | "trash" | "spam" }
  | { kind: "read"; value: boolean }
  | { kind: "starred"; value: boolean }
  | { kind: "membership"; membership: "folder" | "label" | "category"; id: string }
  | { kind: "address"; field: "from" | "to" | "cc"; value: string; match: "address" | "domain" }
  | { kind: "received"; afterMs: number | null; beforeMs: number | null }
  | { kind: "has_attachment"; value: boolean }
  | { kind: "text"; field: "any" | "subject" | "body"; value: string; match: "term" | "phrase" };

type ConversationQuery = {
  accountIds: AccountId[];
  predicate: MailPredicate;
  order: "newest_first";
  pageSize: number;
  after: string | null;
};

type Coverage = {
  accountId: AccountId;
  scopeId: string;
  metadata: "partial" | "complete";
  content: "partial" | "complete" | "not_requested";
  indexedContent: "partial" | "complete" | "not_requested";
  lastCompletedSyncAtMs: number | null;
};

type ConversationSummary = {
  key: ConversationKey;
  subject: string;
  preview: string;
  latestMessageAtMs: number;
  unread: boolean;
  starred: boolean;
  pendingOperationIds: string[];
};

type MailboxView = {
  conversations: ConversationSummary[];
  counts: {
    matchingConversations: number;
    unreadConversations: number;
    extent: "local_coverage" | "complete_scope";
  };
  nextPage: string | null;
  coverage: Coverage[];
};

type QuerySnapshot<T> = {
  status: "loading" | "ready" | "unavailable" | "error";
  revision: LocalRevision | null;
  data: T | null;
  refreshing: boolean;
  error: { code: string; retryable: boolean } | null;
};

type QueryHandle<T> = {
  getSnapshot(): QuerySnapshot<T>;
  subscribe(listener: () => void): () => void;
  close(): void;
};
```

`getSnapshot`在新快照发布前返回同一不可变对象。它不执行 I/O。引擎异步读取 SQLite，然后发布。绑定使用`useSyncExternalStore`；IPC 代理保持相同的有限本地快照行为。

`observeMailbox(query)`返回`QueryHandle<MailboxView>`。结果和请求的计数共享一次读取 transaction/revision。重复订阅按规范化查询键共享工作。取消订阅会释放资源。A 刷新请求会调度同步；它不会在组件中引入网络结果所有权。

键集游标绑定查询指纹、排序键和数据库纪元。实时分页不是冻结的历史快照：引擎管理的页面组合会对身份去重、使受影响的页面失效，并防止过时的页面响应替换较新的结果。更改谓词会创建新的查询 identity。不要在用户交互期间保持读事务打开。

谓词针对生效消息求值。将会话纳入定义为明确的 message-match/aggregation 策略；计数和列表使用相同的语义。当组合收件箱使用 provider 特定的成员关系时，账户本地成员关系 ID 需要账户范围的谓词。拆分定义会被编译进此 AST；不支持的搜索语法会返回明确的不支持结果，而不是扩大查询范围。

覆盖范围是按范围限定的，而不是整个账户的单一布尔值。A 已完成的 30 天窗口并不意味着整个邮箱都在本地。完整计数要求所请求的谓词具有完整的成员关系覆盖。文本 counts/search 完整性还要求相应的 content/index 覆盖。

读取器和附件查询遵循相同的快照包络，返回规范消息记录以及明确的内容可用性。A 读取器绝不接受单独的线程响应缓存作为与之竞争的事实来源。查询实现只选择请求的字段和限定大小的页面。

### 4. 公共命令和草稿

```ts
type MetadataChange =
  | { kind: "archive" }
  | { kind: "unarchive" }
  | { kind: "set_read"; read: boolean }
  | { kind: "set_starred"; starred: boolean }
  | { kind: "trash" }
  | { kind: "restore_from_trash" }
  | { kind: "set_spam"; spam: boolean }
  | { kind: "move"; folderId: string }
  | { kind: "set_membership"; membership: "label" | "category"; id: string; present: boolean };

type SubmitMetadataCommand = {
  accountId: AccountId;
  commandId: string;
  targets: MessageKey[];
  change: MetadataChange;
};

type SubmitConversationCommand = {
  accountId: AccountId;
  commandId: string;
  conversations: ConversationKey[];
  change: MetadataChange;
  observedRevision: LocalRevision;
};

type Admission =
  | { status: "queued" | "preparing" | "already_recorded"; operation: OperationKey; revision: LocalRevision }
  | { status: "rejected"; code: "invalid" | "unsupported" | "storage_unavailable" | "stale_selection" | "queue_full" };

type DraftContent = {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  editableHtml: string;
  quotedHtml: string;
  attachmentIds: string[];
  providerDraftId?: string;
};

type SaveDraft = {
  key: DraftKey;
  expectedRevision: number | null;
  content: DraftContent;
};

type SubmitSend = {
  commandId: string;
  draft: DraftKey;
  draftRevision: number;
  replyTo: MessageKey | null;
};

type OperationState = {
  key: OperationKey;
  status: "preparing" | "queued" | "executing" | "verifying" | "retry_wait"
    | "blocked_auth" | "uncertain" | "needs_attention" | "succeeded"
    | "failed" | "cancelled" | "superseded";
  authority: "backend" | "client";
  attempts: number;
  nextAttemptAtMs: number | null;
  error: { code: string; retryable: boolean } | null;
};
```

公共门面方法：

| 方法 | 约定 |
| --- | --- |
| `observeMailbox(query)` | 可观察的生效 list/count 快照 |
| `observeConversation(key, page)` | 来自同一模型的可观察有限 message/content 视图 |
| `observeOperation(key)` | 可观察的持久状态；不承诺每次网络尝试都有可知的结果 |
| `submitMetadata(input)` | 验证范围，并在返回准入前提交不可变的精确定目标命令 |
| `submitConversations(input)` | 集中确定 Resolves/freezes 目标；对不完整或过时的选择显式指定 preparing/rejection |
| `saveDraft(input)` | 比较并设置的修订版本；返回新修订版本，或返回包含当前修订版本的冲突 |
| `submitSend(input)` | 在命令准入时原子地冻结草稿修订版本和受保护的 blob 引用 |
| `cancelOperation(key)` | 仅在尚未派发时取消；否则报告为时已晚，或提供一个新的补偿命令 |
| `requestSync(accountIds)` | Schedules/coalesces 引擎工作；不承诺 provider 可用性 |
| `ensureMessageContent(key)` | Coalesces/schedules 限定大小的正文水合；内容通过规范摄取路径和读取器订阅到达，而不是第二个返回的邮箱对象 |
| `getDiagnostics(accountId)` | 脱敏状态、覆盖范围、工作的 counts/ages、本地修订版本；不包含令牌或内容 |

初始 read/metadata/draft/send 范围的候选类型化外观：

```ts
type ConversationPageRequest = {
  after: string | null;
  pageSize: number;
};

type MessageContent =
  | { status: "not_requested" | "queued" | "unavailable" }
  | { status: "available"; html: string | null; text: string | null };

type ConversationView = {
  key: ConversationKey;
  messages: {
    key: MessageKey;
    metadata: MessageMetadata;
    content: MessageContent;
    pendingOperationIds: string[];
  }[];
  nextPage: string | null;
  coverage: Coverage[];
};

type DraftSaveResult =
  | { status: "saved"; draftRevision: number; revision: LocalRevision }
  | { status: "conflict"; currentDraftRevision: number | null }
  | { status: "rejected"; code: "invalid" | "storage_unavailable" };

type WorkAdmission =
  | { status: "scheduled" | "already_satisfied" }
  | { status: "rejected"; code: "invalid_account" | "storage_unavailable" };

type MailDiagnostics = {
  accountId: AccountId;
  revision: LocalRevision;
  connection: "ready" | "offline" | "blocked_auth";
  coverage: Coverage[];
  pendingOperations: number;
  uncertainOperations: number;
  pendingJobs: number;
  oldestPendingAtMs: number | null;
};

interface MailClient {
  observeMailbox(query: ConversationQuery): QueryHandle<MailboxView>;
  observeConversation(key: ConversationKey, page: ConversationPageRequest): QueryHandle<ConversationView>;
  observeOperation(key: OperationKey): QueryHandle<OperationState>;
  submitMetadata(input: SubmitMetadataCommand): Promise<Admission>;
  submitConversations(input: SubmitConversationCommand): Promise<Admission>;
  saveDraft(input: SaveDraft): Promise<DraftSaveResult>;
  submitSend(input: SubmitSend): Promise<Admission>;
  cancelOperation(key: OperationKey): Promise<
    | { status: "cancelled"; revision: LocalRevision }
    | { status: "too_late" | "not_found" }
  >;
  requestSync(accountIds: AccountId[]): Promise<WorkAdmission>;
  ensureMessageContent(key: MessageKey): Promise<WorkAdmission>;
  getDiagnostics(accountId: AccountId): Promise<MailDiagnostics>;
}
```

读取器元数据是来自同一查询模型的生效状态，而不是原始的 provider 元数据。HTML 仍是不受信任的内容，必须使用现有的 sanitized/sandboxed 渲染边界。A 内容调度确认并不等于内容已下载。调度工作的请求只有在记录其 durable/coalesced 状态后才返回；`already_satisfied`要求所请求的本地条件成立。命令取消必须在重启后仍然有效，并且在后端准入之后，需要权威确认派发已被阻止；否则报告`too_late`。

这些初始读取器字段并不是 attachment/calendar/compose 功能的完整清单。在替换那些产品功能之前，先扩展相关领域模式；不要将不支持的功能隐藏在任意的记录字段后面。引擎生命周期和配置文件关闭由主机而非屏幕负责。关闭查询句柄只会释放该订阅。Worker/process 丢失属于传输故障，不能表示为成功的准入或取消。

在 Stage 3 之前，完整的命令清单必须为延后提醒、计划发送、folder/label 创建以及 provider 草稿同步制定同样明确的契约。应复用现有产品语义，不要将它们硬塞进通用的任意操作载荷。服务端调度的工作会返回持久的操作引用，并转移执行所有权。

草稿内容结构仅作示例：当现有可移植的邮件编辑器契约能表达相同信息时，应使用这些契约。不要重复 sanitization/HTML 规则。草稿 ID 支持尚无 provider 会话的新消息。A 较晚返回的 save/send 结果不得覆盖更新草稿修订版本中的编辑。

永远不要信任 UI 提供的操作者、用户 ID、操作权限、可重试性或能力声明。由经过身份验证的主机提供 actor/account 作用域与权限策略。客户端命令 ID 在重试之间保持稳定；若载荷在不同含义下被复用，则每个去重边界都应拒绝。

对于会话命令，`observedRevision`是选择守卫，而不是针对所有账户变更的全局比较并设置。应在准入事务中重新验证目标会话和所请求的语义。A 过期选择可以被拒绝；不完整的成员关系会进入可观察的`preparing`，并通过下文的`readConversationMembership`解决。拟议的操作边界是原子性的目标冻结提交：准备期间发现的消息可以纳入，但冻结之后到达的消息不能添加到可执行载荷中。请在 Stage 0 中确认这一对产品可见的时序规则。切勿将准备阶段呈现为已完成的归档，也切勿在 execution/retry 期间扩大目标。

### 5. 提供方观察与同步

```ts
type SyncPosition = {
  streamId: string;
  generation: string;
  checkpoint: string | null;
};

type MessageMetadata = {
  subject: string;
  preview: string;
  from: string;
  to: string[];
  cc: string[];
  receivedAtMs: number;
  read: boolean;
  starred: boolean;
  folderId: string | null;
  labelIds: string[];
  categoryIds: string[];
  roles: ("inbox" | "sent" | "draft" | "trash" | "spam")[];
  hasAttachments: boolean;
};

type ProviderChange =
  | { kind: "message_patch"; key: MessageKey; reference: ProviderReference; fields: Partial<MessageMetadata> }
  | { kind: "removed_from_scope"; key: MessageKey; scopeId: string }
  | { kind: "message_deleted"; key: MessageKey; evidence: string }
  | { kind: "container_upsert"; id: string; container: "folder" | "label" | "category"; name: string; parentId: string | null }
  | { kind: "container_removed"; id: string; container: "folder" | "label" | "category" };

type SyncPage = {
  session: AccountSession;
  requestId: string;
  from: SyncPosition;
  to: SyncPosition;
  changes: ProviderChange[];
  requiredHydration: MessageKey[];
  roundComplete: boolean;
};

type SyncReadResult =
  | { status: "page"; page: SyncPage }
  | { status: "reset_required"; scopeId: string }
  | { status: "paused"; retryAfterMs: number; reason: "throttled" | "unavailable" }
  | { status: "blocked_auth" };

type SourceContext = {
  session: AccountSession;
  requestId: string;
  signal: AbortSignal;
};

type ReadResult<T> =
  | { status: "ok"; value: T }
  | { status: "paused"; retryAfterMs: number; reason: "throttled" | "unavailable" }
  | { status: "blocked_auth" };

type ScopeDescriptor = {
  id: string;
  kind: "account" | "folder";
  folderId: string | null;
};

type EnumerationPage = {
  bootstrapId: string;
  scopeId: string;
  changes: ProviderChange[];
  requiredHydration: MessageKey[];
} & (
  | { nextPage: string; catchUpFrom: null }
  | { nextPage: null; catchUpFrom: SyncPosition }
);

type BodyObservation = {
  key: MessageKey;
  version: string | null;
  html: string | null;
  text: string | null;
};

type ConversationMembershipPage = {
  conversation: ConversationKey;
  resolutionId: string;
  keys: MessageKey[];
  changes: ProviderChange[];
  nextPage: string | null;
  evidence: string | null;
};

interface MailboxSource {
  describe(input: SourceContext): Promise<ReadResult<{
    strategy: "account_history" | "folder_delta";
    supportedChanges: MetadataChange["kind"][];
    maxPageSize: number;
    maxHydrationBatch: number;
  }>>;

  discoverScopes(input: SourceContext & {
    page: string | null;
  }): Promise<ReadResult<{ scopes: ScopeDescriptor[]; nextPage: string | null }>>;

  beginBootstrap(input: SourceContext & {
    scope: ScopeDescriptor;
    afterMs: number | null;
  }): Promise<ReadResult<{
    bootstrapId: string;
    enumerationToken: string;
    catchUpFrom: SyncPosition | null;
  }>>;

  enumerate(input: SourceContext & {
    bootstrapId: string;
    page: string;
    pageSize: number;
  }): Promise<ReadResult<EnumerationPage> | { status: "reset_required"; scopeId: string }>;

  readChanges(input: {
    session: AccountSession;
    requestId: string;
    position: SyncPosition;
    pageSize: number;
    signal: AbortSignal;
  }): Promise<SyncReadResult>;

  hydrate(input: SourceContext & {
    keys: MessageKey[];
    purpose: "metadata" | "body";
  }): Promise<ReadResult<{
    changes: ProviderChange[];
    bodies: BodyObservation[];
    unresolved: { key: MessageKey; reason: "not_found" | "unavailable" }[];
  }>>;

  readConversationMembership(input: SourceContext & {
    conversation: ConversationKey;
    resolutionId: string;
    page: string | null;
    pageSize: number;
  }): Promise<ReadResult<
    | { status: "page"; page: ConversationMembershipPage }
    | { status: "not_found" }
    | { status: "restart_required" }
    | { status: "unsupported" }
  >>;

  search(input: SourceContext & {
    predicate: MailPredicate;
    page: string | null;
    pageSize: number;
  }): Promise<ReadResult<{
    matches: MessageKey[];
    nextPage: string | null;
    semantics: "exact" | "candidates_require_local_filter";
  }> | { status: "unsupported" }>;

  readAttachment(input: SourceContext & {
    key: MessageKey;
    attachmentId: string;
  }): Promise<ReadResult<{
    bytes: AsyncIterable<Uint8Array>;
    sizeBytes: number | null;
  }>>;
}
```

此端口分别表达能力发现、枚举、增量变更、精确键补全、会话成员关系、搜索和二进制传输。每项操作只有一个目的；它们都不写入本地数据库。即使具体的增量结构直接列出了字段，引擎也会一致地应用请求上下文。`AbortSignal`和字节迭代器属于运行时接口，而非 JSON 线路字段；HTTP/IPC 适配器应显式实现取消与背压。

`readConversationMembership`为限定到某个账户的会话解析一页有界的消息 ID，其中包括未缓存的消息。`resolutionId`由引擎为这次准备尝试生成并持久化；continuation 令牌必须能在进程重启后保留，并绑定同一账户、会话和解析过程。后端实现 provider 特定的成员关系查找，而不是邮箱文本搜索或 provider 会话 mutation。`keys`可以先于完整元数据出现；所需的补全与覆盖范围仍须明确。返回的每个键都必须属于该 account/conversation。观察结果通过正常的围栏摄取流程传递，而不是直接替换读取器记录。

在每次页面提交中持久化去重后的候选键、observations/required 作业以及 continuation。A 非空的`nextPage`不能授权分派。A 终止页表示此 provider 成员关系遍历已按文档所述的 provider 语义完成；它并不声明已获得 historical/global 快照。如果适配器无法建立所需完整性，就必须重新开始或报告不支持，绝不能将截断的响应作为终止页返回。`evidence`是可选的不透明 provider 证据，而不是可排序的通用版本。`not_found`不得删除整个会话，也不得悄悄将不完整的归档变为成功。

当所有目标会话都解析完成时，`finishPreparation`会原子性地检查 account/owner/preparation 围栏，最终确定准确的目标集和可执行载荷哈希，并将其连同有效状态变更转换为排队状态。候选收集期间，原始准入意图及其去重哈希保持不可变；可执行的 payload/hash 在冻结时变为不可变。A 过期解析在此之后不能追加目标。无法解析的成员关系会让操作显式保持 blocked/needs-attention，或带原因失败。同一成员关系来源可以发现读取器缺失的消息，而不会授予读取器自己的缓存或命令权限。

`beginBootstrap`建立 provider 特定的 enumeration/catch-up 状态。其令牌必须能在没有隐藏服务端进程内存的情况下重启。Graph 适配器可以通过其增量序列实现初始枚举；`catchUpFrom`在获得最终的初始增量检查点之前为空。最后一个枚举页提供可用的位置。Gmail 在枚举之前捕获其历史 baseline，并在后续追赶时返回相同的 baseline。适配器不得仅因返回了最后一个枚举页就声称获得了一致快照；限定作用域的 reconciliation/catch-up 规则仍然适用。

补全具有按每个键分别记录的结果；暂时缺失不能推进完整内容覆盖范围。A`not_found`响应须先依据 account/permission/provider 语义进行调查，然后才能成为账户范围的删除。流创建后仍可能发生字节传输失败，且必须留下 resumable/retryable blob 作业，绝不能留下完整的附件记录。在替换当前的 reader/compose 行为之前，元数据和附件描述符架构也必须能够表达内联内容 ID 及 provider 引用。

适配器负责 provider history/delta 的解释；引擎负责持久任务调度、准入和执行。服务器配额准入是一种传输策略，并不是把 Redis 引入引擎。A 直连适配器也必须实现约定的 quota/coordination 策略。

`fields`是补丁掩码：省略某个属性表示无观测；在允许的情况下，空 arrays/null 表示明确已知为空。仅当 provider 响应提供完整字段时，数组才会替换已知集合。A 正文响应单独携带正文 version/availability，不能隐式替换可变邮箱元数据。实际 schema 会拒绝无效字段，并限制 array/string/page 大小。

`roundComplete`表示 provider 变更轮次已完成；并不意味着 body/index 水合或全部历史覆盖已完成。提供方流拓扑可能是账户历史或多个文件夹流。流位置保持不透明，并绑定 query/scope 参数。文件夹拓扑变更本身就是持久工作。

从 Graph 文件夹中移除必须保持为作用域内移除，直到确定是账户级删除为止。A 全量扫描只有在枚举和该作用域的并发变更追赶都完成后，才会移除未见到的成员关系。提供方适配器必须规定如何解析重复实体和顺序；到达顺序和挂钟时间并非通用证据。

### 6. 操作执行与证据

```ts
type PreparedOperation = {
  key: OperationKey;
  session: AccountSession;
  authority: "backend" | "client";
  payloadHash: string;
  intent:
    | { kind: "metadata"; targets: MessageKey[]; change: MetadataChange }
    | { kind: "send"; frozenDraftId: string; frozenDraftRevision: number };
};

type TargetOutcome = {
  key: MessageKey;
  outcome: "applied" | "rejected" | "uncertain";
  code: string | null;
};

type ExecutionResult =
  | { status: "confirmed"; receiptId: string | null; observations: ProviderChange[]; targets: TargetOutcome[] }
  | { status: "accepted"; receiptId: string; retryAfterMs: number }
  | { status: "not_dispatched"; reason: "throttled" | "blocked_auth" | "unavailable"; retryAfterMs: number | null }
  | { status: "rejected"; code: string; targets: TargetOutcome[] }
  | { status: "uncertain"; receiptId: string | null };

interface OperationExecutor {
  execute(input: {
    operation: PreparedOperation;
    attemptId: string;
    signal: AbortSignal;
  }): Promise<ExecutionResult>;

  inspect(input: {
    operation: PreparedOperation;
    receiptId: string | null;
    signal: AbortSignal;
  }): Promise<ExecutionResult>;
}
```

`PreparedOperation`是引擎内部的。它由已准入的持久意图生成；渲染器无法伪造。传输序列化会将冻结的草稿引用解析为不可变的发送载荷和 staged/uploaded 附件引用。A 设备本地的 blob/draft ID 本身对后端没有意义。

`confirmed`是操作完成的证据，并不表示之后没有发生外部变更。部分批次会结算单个目标并保留未解决的子项；父项据此得出聚合状态。observed 期望状态可以成为结算某个期望状态命令的依据，而无需证明是此次请求导致了该状态。不要将其呈现为因果性的 provider 确认。

`accepted`表示持久权威已承担责任，并不一定表示邮件已发送。`not_dispatched`要求有证据表明此操作不可能到达 provider；派发后的通用网络异常属于不确定情况。`inspect`可以合理地保持不确定；没有搜索结果并不能证明发送从未发生。

引擎会在派发前记录一次尝试。Restarted/expired attempts 会接受针对具体操作的恢复处理。A 重复操作必须在当前 supersession/dependency 规则和 provider 的语义下是安全的。租约可防止本地并发执行，但无法保证外部效果恰好一次。切勿将不确定的写入故障转移到其他权威。

后端回执键包含经过身份验证的账户和命令 ID；服务器会验证载荷哈希，并拒绝已过期但未知的命令。已安装的旧版客户端在回执清理后绝不能意外重发命令。上传、发送、定时发送和通知确认都需要兼容的 retention/idempotency 策略。

### 7. 存储与事务边界

引擎负责策略和纯转换函数。SQL 仓库负责这些转换和索引的原子 loading/application。不要在 SQL 触发器、React hooks 和 provider 适配器中运行相互竞争的 reducer。

该仓库公开的是有意义的原子操作，而不是通用的公共 CRUD 仓库：

| 存储操作 | 必需的原子行为 |
| --- | --- |
| `admitCommand` | Validate selection/draft revision and deduplicate immutable admission intent/hash. Exact-target or already-complete commands freeze executable targets/hash and derive effects immediately; incomplete conversation commands persist preparation state/references only, with no executable payload/hash or command mailbox effects until `finishPreparation`. Increment revision for committed state |
| `applyPreparationPage` | 验证 resolution/account/owner/continuation，暂存精确候选键和带进度的 observations/required 任务；不允许部分目标集可执行 |
| `finishPreparation` | 要求每个目标对话均已建立完整成员关系，冻结 targets/executable 载荷哈希，并在同一提交中排队命令、派生效果 |
| `claimWork` | 仅认领符合条件的依赖安全工作，持久化 attempt/owner 栅栏（fence），并返回有界的工作描述 |
| `applySyncPage` | 检查 generation/fence/input 位置；应用 provider 观测；持久化所需任务和进度；重新计算受影响的生效状态 |
| `settleAttempt` | 检查尝试归属；记录逐目标证据；更新 confirmed/pending 状态和投影，同时不回退较新的意图 |
| `saveDraft` | 比较并设置草稿修订版本，并提交持久化 blob 引用 |
| `applyAssistantPage` | 应用单独进行版本管理的助手状态；更新其游标；绝不修改已确认的 provider 事实 |
| `readMailboxView` | List/count/coverage 自同一个读取快照 |
| `maintainStorage` | 保留操作依赖的有界 deletion/reclamation |

在相关情况下，生成、认领围栏、预期流位置和命令尝试都是显式输入。仓库会在事务内对加载的行调用共享的纯转换逻辑。它在持有事务时绝不执行 provider 请求。失败的前置条件会返回 stale/conflict 结果，并且不会 partially 修改状态。

```ts
type SqlValue = null | string | number | Uint8Array;
type SqlRow = Record<string, SqlValue>;

interface SqlTransaction {
  query(sql: string, bindings: readonly SqlValue[]): Promise<SqlRow[]>;
  execute(sql: string, bindings: readonly SqlValue[]): Promise<{ changedRows: number }>;
}

interface SqliteDriver {
  read<T>(work: (tx: SqlTransaction) => Promise<T>): Promise<T>;
  write<T>(work: (tx: SqlTransaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
```

这是一个内部驱动端口，绝不通过 UI IPC 暴露。SQL 由包所有并已参数化；用户输入不能提供 SQL identifiers/fragments。类型化行解码器会在仓库边界验证驱动结果。查询结果是有界的；大量传输使用 pages/chunks。

`write` serializes access to one actual connection/transaction until the callback resolves. It commits only on success and rolls back on any error. Unrelated driver calls cannot accidentally join the transaction during an `await`. `read` provides a consistent read snapshot. No nested writes or provider/file I/O inside callbacks. The driver rejects use after close and finalizes statements. Native synchronous SQLite can implement this facade in a dedicated owner process; the caller-facing promises do not make synchronous main-thread work acceptable.

迁移是独占的、有序的、支持安全重启的，并会对照受支持的架构版本进行检查。应明确定义通用的 SQL/FTS/tokenizer 功能集；驱动兼容意味着语义等价，而不仅仅是方法名相同。在 VFS 支持要求的情况下，平台日志模式可以不同。持久性设置必须保护已提交的用户工作，并针对每个驱动进行测试。

### 8. 平台、助手和二进制移植

让这些组件保持小巧，并专司特定职责：

| 端口 | 必需的 contract |
| --- | --- |
| 宿主运行时 | 提供时间、安全 ID、connectivity/wake 提示和有界的运行预算；引擎在让出前持久化剩余工作 |
| 引擎所有者 | 独占配置所有权和持久化隔离；替换后的所有者不能提交过期工作；wake/focus 可捕获遗漏的订阅通知 |
| 受凭据约束的 HTTP 传输 | 经过身份验证的允许端点、取消和有界响应；面向 UI 的方法绝不返回凭据 provider |
| Blob 存储 | Stage/read 有界 chunks/finalize/delete 不透明引用；声明持久性；查询快照中不包含 base64 附件 |
| 助手状态源 | 基于游标的应用元数据变更和具有独立权限的重置语义；推送仅作为提示 |
| 诊断接收端 | 已脱敏的 timings/status/counters；故障绝不会影响正确性，也不会泄露内容 |

引擎向其宿主提供一个有界的`runUntil(deadline, signal)`等量工作泵。它在历史回填之前运行 commands/current 变更，公平地让出执行权，并保留持久化的重试时间。OS 决定它何时可以再次运行。没有任何可移植包会直接读取`document`、`navigator`、`window`或原生 AppState。

助手的修订版本不与 provider 同步游标共享。A 结果可能早于其关联消息；保留引用，并在邮件到达时进行关联。移除账户会隔离两个流。助手发起的邮箱操作遵循现有的服务器端 execution/confirmation 要求；其确认后的影响通过 provider 同步或按正确顺序排列的回执到达，而不是通过伪装成 provider 真实状态的乐观元数据。

提议的 baseline 复用现有产品登录和服务器所有的 provider grants/refresh。平台传输提供经过身份验证的后端访问，同时不向引擎消费方暴露凭据。未来的直接原生访问可能需要不同的 provider 注册、同意和凭据处理方式，同时保持相同的产品 identity。共享引擎并不意味着跨 processes/devices 共享刷新令牌。原生凭据存储、浏览器会话和后端密钥仍然是不同的信任边界。

### 9. IPC 和 HTTP 契约

定义带版本号、大小受限的信封，包含 protocol 版本、请求 ID、方法、经校验的负载和结构化错误代码。响应会回显请求 identity；订阅消息包含查询 ID、数据库 epoch 和 revision。在任何查找之前，都会将账户 identity 与已认证的 host/session 进行核对。原始 provider errors/cursors 不会作为用户可见诊断信息转发。

IPC 查询注册会返回订阅 identity 和初始快照；后续快照在背压下会合并。重新连接会获取新快照，而不是假定每条通知都已送达。数据库 epoch 变化会使所有缓存的 snapshots/cursors 失效。限制活动订阅数量，并在 navigation/window 被销毁时将其分离。

将取消操作置于 JSON 负载之外：取消消息引用一个请求 ID。取消会尽可能停止 waiting/work；但它不能证明某个 provider mutation 未被派发。A UI 超时不得为同一个待处理操作创建第二个命令 ID。

For backend mediation, implement explicit stable HTTP resources for synchronization, entity hydration/search discovery, operation admission/status, and app metadata. The implementation map proposes concrete resources under `/api/mail/v1/accounts/[accountId]`; finalize their schemas and limits in the first slice. Expose no arbitrary provider URL proxy. The same schema package defines wire payloads on both sides. Backend installed-client endpoints follow the existing native HTTP exception; avoid serializing Next server actions as a cross-platform protocol.

传输契约的版本与数据库迁移分开管理。已安装客户端需要声明的支持窗口、能力协商和可恢复的需要升级响应。这是必要的发布兼容性，而不是为内部代码提供无限期的兼容层。在受支持的升级过程中保留操作 identity 和状态查询。当某个 protocol 版本不再受支持时，不得静默重置尚未发送的工作。

### 10. 契约审查清单

在实现完整引擎之前，请审查可执行测试夹具，证明：

1. 在一次拆分中归档会更新所有收件箱 splits/counts/readers；其他包含已归档内容且无关的视图在语义上仍然正确。
2. A 返回已归档的会话；延迟到达的旧响应无法让旧成员身份复活。
3. 重复的 ID 返回最初的准入结果；负载发生变化则会被拒绝；重试会保留标识。
4. A 在 provider 成功后、本地保存前崩溃，会导致 verification，其中也包括状态不确定的发送。
5. 丢失 webhook 后，周期性同步会赶上；过期游标重建会保留用户的工作。
6. 游标与必需的 changes/jobs 会一并提交；格式错误的必需输入不能被静默跳过。
7. A 文件夹 move/removal 不会被误认为是对整个账户的删除。
8. List/count/search 谓词的结果一致，包括部分覆盖、多语言文本和相对时间边界。
9. 所有者替换、账户移除、过期查询以及 protocol 不匹配，都不会暴露或修改错误的 profile/account。
10. 日志裁剪既不改变邮箱状态，也不改变 retry/deduplication 行为。
11. 草稿修订冲突和助手更新会保留用户较新的编辑。
12. 同一套可移植代码可通过浏览器和桌面驱动程序运行；最小的 Expo 测试装置可以导入它，且不会泄露平台信息。
13. 生产 ingestion/command 路径会针对两个 provider 模拟器运行，并独立校验 provider 状态、已提交的本地状态和实际的 UI 证据；即使客户端关闭，共享助手处理仍然可以工作。

最终 schema 应当足够精简，使每个字段都能通过其中一种行为或现有的受支持邮件功能来解释。避免添加通用插件系统、任意命令总线、全局事件日志，或没有具体消费者的参数。

<a id="implementation-map"></a>

## 实现映射

### 1. 如何使用本计划

实现方式决定简洁性和替换理念。架构定义范围、权威、保证和里程碑。接口定义共享类型和行为。本实现映射将它们分配到文件、后端资源、事务和验收场景中。随着实现验证候选方案，请保持这些部分一致。

现有的登录方式，加上由后端中转的 reads/writes，就是执行目标提示词时选定的启动方案 baseline。直接原生读取以及完整的服务器邮箱副本都不是实现要求。凡是重大的 routing/authority 变更，都要先与产品负责人达成一致。只要边界与行为保持不变，内部命名和文件拆分可以简化。

### 2. 目标源码布局

除非明确描述为现有路径，否则以下路径均为建议的新位置。按各阶段需要创建文件，不要为整棵树创建空脚手架。将聚焦的单元测试与所属源文件放在一起。使用直接的子路径导出；不要使用汇总导出文件。

```text
packages/
  mail-core/
    src/
      identities.ts                # Account-qualified keys and local revisions
      messages.ts                  # Observations, canonical metadata/content schemas
      commands.ts                  # Public command schemas and admission outcomes
      drafts.ts                    # Draft revisions, frozen-send contracts
      queries.ts                   # Query AST and snapshot contracts
      query-semantics.ts           # Message/conversation matching rules
      operations.ts                # Durable operation/evidence types and transitions
      effective-state.ts           # Pure confirmed + pending derivation
      sync.ts                      # Sync scheduling and generation/position rules
      engine.ts                    # createMailEngine; work pump and UI facade
      subscriptions.ts             # Query identity, lifecycle, committed publication
      ports/
        mailbox-source.ts          # MailboxSource
        operation-executor.ts      # OperationExecutor
        mail-store.ts              # Domain store operations, no SQL driver types
        assistant-source.ts        # Separately versioned app metadata
        blob-store.ts              # Opaque durable binary references
        runtime.ts                 # Clock, IDs and lifecycle inputs
      protocol/
        mail-http.ts               # Shared versioned request/response Zod schemas
        backend-adapter.ts         # Pure encoding/mapping to an injected request port
        mail-ipc.ts                # Allowed facade requests/subscriptions/cancellation
    test-support/
      reference-model.ts           # Independent semantic oracle, not production reducer
      scenarios.ts                 # Reproducible commands/observations/fault sequences
  mail-sqlite/
    src/
      driver.ts                    # Internal SqliteDriver contract
      migrations.ts                # Ordered migration manifest and exclusive runner
      migrations/0001-mailbox.sql  # First slice only; extend through later migrations
      store.ts                     # Construct typed domain store from driver
      rows.ts                      # SQL row decoding at this boundary
      commands.ts                  # Admission/claim/settlement transactions
      observations.ts              # Sync/metadata/content commit transactions
      queries.ts                   # Parameterized SQL compilation and snapshot reads
      drafts.ts                    # Draft CAS, frozen send and protected references
      maintenance.ts               # Retention, recovery and bounded cleanup
    test-support/
      driver-contract.ts           # Reusable real-driver transaction/restart suite
  mail-react/
    src/
      MailEngineProvider.tsx       # Inject facade; does not construct privileged ports
      use-mailbox-view.ts          # useSyncExternalStore binding
      use-conversation.ts          # Reader subscription
      use-operation.ts             # Durable status subscription
  mail-ui/                         # Add at UI integration, two actual DOM consumers
    src/
      MailApp.tsx                  # Shared web/Electron mail entry point
      host.ts                      # Narrow navigation/account/settings host callbacks
      MailList.tsx
      MailReader.tsx
      MailComposer.tsx
      primitives/                  # Only primitives required by shared mail UI
      styles.css
apps/
  web/
    utils/mail-engine/
      browser-host.ts              # Profile lifecycle and owner selection
      browser-worker.ts            # Construct engine, store and browser adapters
      browser-sqlite.ts            # WASM/OPFS driver implementation
      browser-transport.ts         # Existing app-session HTTP, allowed backend resources
      browser-blobs.ts              # Binary storage implementation
      browser-client.ts            # UI-facing worker proxy
    utils/mail-api/
      authorization.ts             # Existing session/account checks at new boundary
      source.ts                    # Construct backend provider source
      gmail-source.ts              # Gmail observations/history/bootstrap mapping
      outlook-source.ts            # Graph observations/folder-delta/bootstrap mapping
      operations.ts                # Admission/status; existing durable server authority
      uploads.ts                   # Account-owned durable attachment staging
      assistant-state.ts           # App-owned metadata paging
    app/api/mail/v1/               # Resource routes specified below
    app/(app)/[emailAccountId]/mail/
      page.tsx                     # Existing Next route wraps shared MailApp
      layout.tsx                   # Existing web-specific shell
    __tests__/integration/mail-engine/
    __tests__/playwright/emulated/mail/
  desktop/
    src/
      main.ts                      # Existing window/auth lifecycle; spawn engine host
      preload.ts                   # Existing narrow bridge, versioned facade only
      mail-engine/
        host.ts                    # Utility-process composition and profile lifecycle
        sqlite.ts                  # Native SQLite driver
        transport.ts               # Authenticated backend requests via session boundary
        blobs.ts                   # Durable native file storage
        ipc.ts                     # Validate sender, profile, schema and allowed methods
      renderer/
        index.html                 # Packaged local entry
        main.tsx                   # React DOM + shared MailApp + IPC client
        host.ts                    # Desktop navigation/settings/auth callbacks
    __tests__/mail-engine/
```

每个工作区包还需要自己的 manifest、TypeScript/build 配置、README 其公共边界，以及针对性的测试脚本。在合适的情况下，沿用现有的可移植 email-editor 包的打包约定。把每个 manifest 都加入两个 Dockerfile。包级类型检查有用；根目录下的`tsc --noEmit`仍不受支持。执行 build/dev 命令时，要遵循仓库的授权要求。

`mail-ui`是一个附加的展示包，而不是第四个可移植引擎层。它依赖于 React DOM、`mail-react`和现有的网页邮件编辑器。移动端使用`mail-core`、`mail-sqlite`以及合适的`mail-react`hooks；它不导入`mail-ui`。只将邮件所需的 DOM primitives/styles 移入共享包；不要进行通用的设计系统迁移。仅限 Web 的 Next 路由、cookie、服务器组件、计费和设置仍留在 Web 应用中。在分离这些依赖关系时，保留可见功能。

`protocol/backend-adapter.ts`包含共享的 wire encoding/decoding 与端口映射，并注入一个已认证的请求函数。它不访问全局 fetch、cookie、令牌存储、Node、Electron 或 Next。实际的 network/session 行为由各应用传输层负责。这样既避免了在 Web 和桌面端之间复制对正确性敏感的规范化逻辑，又无需创建一个推测性的传输框架。

### 3. 构造与导入规则

浏览器 worker 和桌面端引擎宿主都为每个活动配置文件恰好构造一个 engine/store 所有者。概念上：

```text
application host
  opens driver and blob store
  constructs SQL store
  constructs authenticated backend source/executor/assistant adapters
  constructs engine with store + adapters + runtime inputs
  exposes facade through validated worker/IPC proxy
  starts bounded work pump and forwards wake/connectivity events
```

任何渲染进程都不能构造第二个特权引擎、打开邮箱数据库、调用 provider，或提交预授权的执行器载荷。React 只接收公共门面。应用外壳拥有账号 identity 并选择配置文件；渲染进程提供的账号 ID 会先对照该配置文件校验，再由后端会话再次校验。

允许的依赖 direction：

| 调用方 | 可以导入 | 不得导入 |
| --- | --- | --- |
| `mail-core` | 其自身的模块、可移植的 schema/text 辅助函数 | SQL 实现、应用源代码、framework/platform 全局对象 |
| `mail-sqlite` | 核心 domain/store 契约、SQL 驱动 contract | 提供方 SDK、认证、React、平台原生驱动包 |
| `mail-react` | 核心 facade/query 契约、React | SQL、React DOM、Expo UI、网络或认证 |
| `mail-ui` | React DOM、邮件绑定、编辑器、邮件必需的 UI 辅助函数 | Next 服务器代码、SQL、提供方、会话密钥 |
| Browser/desktop 宿主 | 核心、SQL 存储、平台驱动、protocol 适配器 | 其他应用的实现源代码 |
| 后端处理器 | 共享的 wire/domain 契约、服务器端 provider/auth/receipt 辅助函数 | 客户端 SQLite 或渲染进程状态 |

用导入边界检查和打包后包加载测试来强制实施这些规则。让平台入口点不出现在可移植导出的依赖图中。A 注释里声称某个依赖是浏览器安全的，并不算证据。

### 4. 拟议中的 HTTP 资源映射

Base path: `/api/mail/v1/accounts/[accountId]`. Each resource has its own Next `route.ts`; these are installed-client HTTP contracts under the repository's native HTTP exception. Reuse existing account/session middleware where it fits. The account path is an identifier, never authorization by itself.

| 资源 | 方法 | 端口操作与响应 |
| --- | --- | --- |
| `/capabilities` | GET | `describe`；支持的语义和有界请求大小 |
| `/scopes` | GET | `discoverScopes`；分页的 containers/stream 作用域 |
| `/bootstrap` | POST | `beginBootstrap`；durable/resumable 引导描述符 |
| `/enumeration` | POST | `enumerate`；有界观察结果、continuation、追赶位置 |
| `/changes` | POST | `readChanges`；限定的 page/reset/throttle/auth 结果 |
| `/hydration` | POST | `hydrate`；有界精确键、patches/bodies、逐键失败 |
| `/conversation-membership` | POST | `readConversationMembership`；为准备命令和不完整读取器提供有界的对话到消息发现 |
| `/search` | POST | `search`；候选对象和已声明的查询语义 |
| `/attachment-content` | GET | `readAttachment`；已验证的 message/attachment 引用的流式内容 |
| `/operations/[commandId]` | PUT | 按账户 + 命令 ID + 负载哈希实现幂等持久准入 |
| `/operations/[commandId]` | GET | 检查持久化的 status/evidence；未知绝不意味着可以安全重发 |
| `/uploads` | POST | 允许有界的账户自有附件暂存 |
| `/uploads/[uploadId]/content` | PUT | 在声明的 size/checksum constraints 下将字节流式写入暂存上传 |
| `/uploads/[uploadId]` | GET / DELETE | 验证就绪状态或取消符合条件的未引用暂存 |
| `/assistant-state` | GET | 单独进行版本管理的应用元数据 page/reset |

POST 读取资源携带有限制的结构化负载和不透明位置，而不强制将它们放入 URL。它们不是任意的 RPC/provider-URL 隧道。JSON 内容使用共享的 Zod schema。二进制资源在背压下流式传输；不使用 JSON/base64 附件传输。二进制传输的身份验证方式与邮件元数据相同。使用 Cookie 身份验证的 mutation 路由必须执行现有的 session/CSRF/origin 策略；应对本地桌面 origin/session 桥接进行测试，而不是绕过该策略。

在首个 endpoint 发布前，定义确切的限制、上传过期时间和已安装客户端版本支持。账户、命令和上传 ID 绑定所有引用；拒绝跨账户引用和负载不匹配。协议 schema 区分格式错误的请求、访问被拒绝、不支持的 versions/semantics、限流、位置已过期以及 provider 不可用。适配器将 HTTP 结果映射到现有的 source/executor 联合类型。在 mutation 准入之后发生的通用超时不能变成`not_dispatched`。

HTTP`PUT`允许一项持久化的服务器操作。服务器基于该权限分派 provider 工作并记录结果。重复相同的`PUT`不能创建新的服务器操作。必要时扩展单个持久化的元数据操作账本；保留现有的发送 ledger/executor 用于发送，并引用其稳定回执。不要用第二个可独立执行的发送队列将其包装。客户端 attempts 在重试期间引用同一个命令 identity。

后端必须接收到不可变的发送负载和经验证的上传引用。本地 draft/blob ID 由客户端适配器解析；它们绝不会被解释为服务器文件路径。冻结的发送内容、账户所有权和负载 identity 必须在准入响应丢失后仍然保留。客户端命令不会仅仅因为字节已上传就被标记为已传输。

最初，所有资源都基于现有的已连接账户授权来实现。源适配器可以复用正确的 provider 辅助函数；它们的输出是新的共享 contract。不要从服务器函数推断共享传输类型，也不要让旧版缓存负载决定 contract。

### 5. SQLite 模型与事务所有权

始终使用带账户限定的 primary/foreign 键。在每个连接上启用外键约束。布尔字段使用受限整数；时间戳使用有明确文档说明的整数单位；不透明 provider 版本保持为文本，不假定其顺序。将可查询字段存储在 columns/relations 中，而不是仅存储在 JSON blob 内。JSON 适合存储已验证的不可变命令负载和诊断详情，但需有明确的大小限制。

建议的表分组，仅在实现阶段需要时添加：

| Table/group | 键与用途 | 完整性规则 |
| --- | --- | --- |
| `profile_state` | 单行：数据库纪元、修订号、schema/owner 状态 | 修订号仅在已提交的领域写入中更改 |
| `accounts` | `account_id`；provider 与连接代次 | 在调用方输入之外强制执行配置所有权 |
| `messages` | `(account_id, message_id)`；已确认的元数据、对话、provider 证据 | 缺失字段不能清除已知值 |
| `containers`, `message_memberships` | 账户 + 容器类型 + ID；消息成员关系 | Folder/label/category 标识不能冲突 |
| `message_content` | 消息键 + 已接受内容 generation/version | 成员关系更新绝不会覆盖较新的成员关系 |
| `effective_messages`, `effective_memberships` | 同一组身份，由已确认事实和待处理意图推导 | 只有调用共享推导的存储事务才会写入这些内容 |
| `operations`, `operation_targets` | 账户 + 命令 ID；不可变载荷哈希、精确目标、每个目标的 outcomes/attempts | 稳定去重；任何可执行子项都不会失去其授权 |
| `sync_streams`, `sync_jobs` | 账户 + stream/job identity；代次、检查点、continuation、retry/claim | 位置无法越过已提交数据或持久化的必需工作 |
| `coverage`, `scan_members` | 账户 + 范围 + 扫描代次 | 枚举不完整绝不意味着 absence/deletion |
| `drafts`, `blobs`, `draft_blobs` | 账户所有的 ID 和草稿修订 | 有效的 draft/pending-send 引用保护二进制数据 |
| `assistant_state` | 账户 + 应用元数据 identity 和修订 | 独立授权；绝不写入 provider 事实 |
| FTS 虚拟表 | 消息行到索引文本的稳定映射 | 成员关系筛选联接当前有效状态 |
| `diagnostics` | 有界的 sequence/time 元数据 | 不依赖保留的历史记录开展操作 |

如果带索引的 SQL 视图满足实测查询预算，并且只保留一个推导所有者，则可以替代物化的有效状态表。在初始切片阶段选择一种策略并记录该策略；绝不能维护两套独立定义的有效状态规则。只有在性能分析证明有必要时才持久化对话摘要；否则通过有界的带索引 SQL 推导摘要。任何物化摘要都应在所属事务中更新，并对照参考求值器进行测试。

At minimum evaluate indexes for account/conversation/message lookups, effective inbox/read membership, conversation ordering with deterministic ties, eligible operations/jobs by account/state/retry time, and referenced blobs. Record actual `EXPLAIN QUERY PLAN` output for list/count/search queries at 10k/100k/1M metadata rows. Merely adding an index does not meet the performance gate.

The `MailStore` port is declared in core and implemented by `mail-sqlite`. Its domain methods are the operations in the contracts document. Every mutating method returns a discriminated committed/stale/conflict/rejected result as appropriate. Committed results carry local revision and affected account/entity/query domains for invalidation, not another independently cached mailbox. Read methods return snapshots and revision from the same read transaction. The store never publishes before commit.

事务边界：

| 事务 | 原子内容 | 事务之外 |
| --- | --- | --- |
| 命令接纳 | 校验 selection/deduplication 并持久化不可变的 intent/hash/references。精确目标命令或完整命令会冻结可执行的 targets/hash 并推导效果；不完整的对话只持久化准备结果，不产生可执行的 payload/hash 或命令邮箱效果。递增修订号 | 需要时解析提供方目标 |
| 准备 page/finalization | 锁定 resolution/account/owner，将候选 ID 和 continuation 连同 observations/jobs 一起持久化；完成遍历后冻结可执行的 targets/hash，并结合有效变更将其加入队列 | 对话成员关系请求；部分完成时不派发 |
| 工作认领 | 检查 eligibility/dependencies、隔离所有者、持久化 attempt/claim | Backend/provider 派发 |
| 同步提交 | 检查 account/stream/request 隔离边界，应用观察结果，持久化 hydration/jobs 和进度，重新计算受影响状态，递增修订号 | 所有网络读取 |
| 操作结算 | 校验 attempt/evidence，结算目标，仅移除已结算的效果，重新计算状态，递增修订号 | 状态 inspection/provider verification |
| 草稿 save/send 接纳 | 提交 CAS 修订草稿，保护 blobs/frozen 内容，按需持久化发送意图 | 文件系统暂存与上传 |
| 查询读取 | 来自同一快照的行、计数、覆盖范围和修订版本 | React rendering/subscriber 回调 |

回滚时，这些效果或修订版本均不会发布。SQLite 回调事务仅适用于本地驱动；仓库对动态 Prisma 事务的禁令仍然有效。后端账本更新使用受支持的原子数据库 operations/conditional 更新和唯一 constraints，并配有真实持久化测试。

### 6. 实现流程示例

#### 从两个收件箱拆分中的一个归档

1. UI 通过外观层提交会话 identity、稳定命令 ID 以及 observed 选择修订版本。它不会移除本地数组项。
2. 存储准入会校验账户和选择。通过持久的准备作业解析不完整的会话成员关系，该作业调用`readConversationMembership`，经由`/conversation-membership`；提交每页的候选 ID 和 continuation。要求完成对所有目标会话的遍历，然后原子地冻结精确的 targets/executable 哈希和队列。全程保留原始准入 intent/hash。准备过程可观测；拟定的目标边界是冻结提交，而不是最初的点击。后续重试时不得向已冻结的目标添加消息。
3. 对于 complete/exact 目标，准入会在一个事务中存储命令并推导出待处理的收件箱成员关系。对于不完整的会话，准入仅持久化准备工作；`finishPreparation`稍后在一个事务中冻结目标并推导完整的待处理效果。绝不能在准备工作尚未完成时只隐藏缓存中的子集。若无法持久化，则不存在已准入的乐观成功。
4. 提交后使受影响的订阅失效。两个拆分视图和计数都会查询有效状态；包含已归档内容的视图仍可能包含该会话。
5. 引擎会持久认领工作，然后执行器在事务外将其提交给后端。提供商适配器作用于已冻结的消息；它不得使用语义涵盖新到达的非目标消息的整个线程 endpoint。
6. 以事务方式结算每个目标的证据和待处理效果。拒绝仅移除被拒绝的效果。响应丢失会导致状态变为 inspection/verification，同时保留命令 identity。
7. A 新到达的传入消息不具有先前的归档效果。摄取可能使该会话重新回到收件箱。A 之后的外部取消归档也会成为 provider 事实；已完成的命令并不是持续执行的规则。

验收项：两个模拟器、真实 SQLite、两个视图和计数、partially cached/paginated 会话、在 before/after 冻结时新到达的消息、cancelled/restarted 准备过程、冻结后延迟解析、拒绝、应用后响应丢失、派发期间新邮件、重启，以及成功后的外部取消归档。独立检查 provider 状态。提供商适配器绝不能悄悄截断成员关系，或声称自己并不具备的跨页快照保证。

#### 引导与增量追赶

1. 加载持久的账户代次、能力、作用域拓扑和进度；仅创建缺失的作业。
2. 将当前收件箱元数据和可见读者需求排在历史回填之前调度。覆盖范围与游标分开持久化。
3. Gmail 源会捕获一个历史 baseline，枚举所选作用域，然后从该 baseline 追赶。Outlook 源遵循每个受支持文件夹的增量序列，并存储 continuation/checkpoint，而不会臆造一个账户级游标。
4. 在一个存储事务中应用每个有界页面及其 jobs/progress。重复页面无害。A 提交前崩溃会重试旧检查点；提交后崩溃则从新检查点继续，所需作业仍然存在。
5. 只有当该作用域的 provider 特定条件 enumeration/catch-up 与对账条件均满足后，才完成作用域覆盖。不要根据文件夹移除或有限时间窗口推断整个账户中不存在某对象。
6. 启动、恢复、提示和周期性兜底都会合并为基于已提交位置的工作。游标过期会启动限定作用域的重建；临时性 auth/network 错误会保留进度并暂停工作。

验收项：通知被抑制、重复的 pages/entities、位置过期、扫描期间出现新的 mail/moves、提交边界处崩溃，以及不会过早标记为完全覆盖。将 Outlook 文件夹 discovery/removal 与 Gmail 历史分开测试。

#### 过期响应与不确定的发送

仅凭读取请求 identity 不足以确定 provider 真值的顺序。开始水合时记录本地 account/stream 代次及相关实体元数据修订。独立于可变元数据应用正文观测。如果另一个已接受的变更取代了该元数据读取，则丢弃冲突补丁，并视需要安排定向重新验证。切勿比较不透明的 provider 版本或挂钟时间来臆造全局顺序。记录针对 provider 的顺序证据，并刻意测试延迟响应。如果结果无法得知，就保留明确的不确定性并进行对账，而不是声称存在全局已验证的状态。

发送时，冻结草稿内容与附件，持久化命令 identity，上传受保护的 blob，并提交到持久化服务器执行器。如果确认丢失，请检查同一个操作。A 租约超时或已发送搜索缺少结果都不会授权再次发送。重启后，状态恢复会先于考虑另一次派发运行。A 延迟的成功回执会更新已发送操作，而不会替换较新的草稿编辑。测试在 provider 接受之后、回执持久化之前发生崩溃的情况；如果 provider 无法提供解决该问题的方式，则如实呈现不确定状态才是正确结果。

### 7. 替换界面前需锁定的查询语义

使用当前产品清点必需行为，然后在可执行的测试夹具中明确陈述所选规则。建议默认值：

- 会话纳入：至少一条有效消息满足整个谓词。不要让`inbox AND unread`由两条不同消息分别满足。需要不同聚合方式的条件必须明确表示，而不能隐藏在 SQL 中。
- 计数：统计满足同一谓词的账户限定去重会话。未读计数使用匹配的未读消息。合并 accounts 时使用稳定的 account/conversation 并列决胜规则。
- 排序：按最新匹配消息时间戳，再按稳定的 identity 排序。阅读器显示该会话的可用消息（包括不匹配的消息），并明确标出 loading/coverage。如果当前产品要求按任意消息的最新时间排序，应在查询切换前确定，并同步修改 list/count 测试夹具。
- Account-specific membership filters stay account-scoped. A folder ID from account A never matches the same string in account B.
- 远程搜索返回发现候选，这些候选进入规范摄取流程，并按当前有效状态进行筛选。不受支持的查询语义仍应明确表示。绝不要将仅限本地的结果标记为全局完整。
- 查询页游标绑定 predicate/order/database epoch。引擎负责的页面组合会对键去重，并在变更后重新读取受影响窗口；UI 不会追加过期的远程数组。
- 拆分定义和 UI 选择不同于邮箱事实。拆分设置应随明确的应用程序所有权持久化；更改拆分不会将其消息复制到另一个存储中。

并发到达时的归档选择语义、count/order 规则、稍后提醒行为以及支持的搜索语法都会影响产品。请在 Stage 0 用具体示例确认这些内容；实现模型在选择 SQL 查询时不得悄悄改变它们。

### 8. 工作包与所需证据

按顺序执行，并保持工作树始终可审查。此顺序并不授权派生代理。每个包都应以针对性测试结束，并报告变更、移除的旧路径和未决关卡。

| 工作包 | Files/responsibility | 所需完成证据 |
| --- | --- | --- |
| A：约定的行为 + 摄取切片 | 协议架构、后端 source/resources、最小 engine/store | 现有登录 -> 两个提供方 -> SQLite -> 两个查询；归档 -> provider -> 对账；记录在案的 authority/session 处理 |
| B：持久化核心 | 核心 transitions/queries、SQL commands/observations、最小迁移 | 以种子数据验证的参考模型一致性、真实事务 rollback/restart、不确定结果、无拆分差异 |
| C：主机 | 浏览器 owner/driver 与桌面实用工具 process/driver/IPC | 在两个驱动上使用相同的 contract 测试夹具；两个 tabs/windows、所有者崩溃、注销围栏、打包驱动可行性；最小化的打包 Expo 导入冒烟测试 |
| D：复制与修复 | Gmail/Outlook 来源、jobs/coverage、body/search 摄入 | 两套模拟器测试均覆盖遗漏提示、游标重置、文件夹变更、陈旧读取、节流和有界回填 |
| E：完整操作与草稿 | 命令清单、服务器回执、draft/blob 存储、上传 | 元数据部分失败、持久发送与歧义、使用 drafts/attachments 重启、保护活跃编辑、客户端关闭时助理仍可工作 |
| F：产品集成 | `mail-ui`、Next wrapper、本地桌面渲染器、React hooks | 已清点现有功能；针对两个提供方的实际共享核心 UI 场景；已检查 screenshots/traces；已移除旧的视图专用缓存 |
| G：性能与切换 | 查询索引、保留策略、离线外壳、打包、必要时使用专门的导入器 | 语料预算、物理存储上限、本地桌面离线启动、受支持的 platform/browser 证据、安全保留不可替代的用户工作 |

这些工作包细化了架构阶段 0–6；它们不会构成第二个启动顺序。A 刻意保持最小范围，并非要求在试运行一个归档之前完成每项 HTTP 资源。C 可以在开展更广泛的功能工作之前暴露驱动限制。只有在下一项待测行为需要时，才扩展模式。

对于每个工作包，请在实现任务的外部工作日志中保留：确切命令、provider/runtime、种子、pass/fail/skip 计数、产物位置和未解决的限制。将智能体进度日志保留在产品仓库之外。将拟议决策与已验证行为分开记录。不要将 blocked/skipped/platform-unavailable 单元格标记为通过。

Before implementation writes tests, read `.claude/skills/testing/SKILL.md` and relevant integration guidance. Extend existing emulator and Playwright harnesses. Proposed new spec locations include `integration/mail-engine/replication.test.ts`, `integration/mail-engine/operations.test.ts`, `playwright/emulated/mail/engine-consistency.spec.ts`, and desktop `__tests__/mail-engine/recovery.test.ts`. These are future files, not claims of existing commands/coverage. Choose focused existing script entry points and document any new script when adding it.

使用仅限测试的故障代理来模拟派发前失败、应用后响应丢失、delayed/reordered 读取、节流和通知抑制。对于持久性用例，使用真实的进程 termination/reopen。不要仅用同一仍然打开的连接中抛出的异常来证明崩溃恢复。测试检查为只读，且不可通过生产 renderer/HTTP 接口访问。

### 9. 不可臆测的决策

以下内容是刻意显现的关卡，而不是隐藏的适配器 TODO：

| 决策 | 解决时机 | Evidence/owner |
| --- | --- | --- |
| 接受初始 existing-login/backend 路由 | 在广泛实现之前 | 联合 product/design 决策；在此提出 |
| 受支持的 browsers/OS 版本和 SQLite 驱动 | 在承诺托管之前 | 实际运行时 capability/packaging 测试与产品支持策略 |
| 对话 matching/order 与操作目标边界 | 在 query/command 切换之前 | 与产品负责人商定的明确示例和可执行夹具 |
| 完整命令清单，包括 snooze/scheduling/provider 草稿 | 在完整实现操作之前 | 现有功能审计；每项操作的确切语义和权限 |
| 不透明的 cursor/bootstrap 表示与排序规则 | 在 provider 适配器验收之前 | 提供方特定的 tests/documentation；有界线路协议模式 |
| 后端操作保留与 unknown/expired 命令处理 | 在写入功能发布之前 | 现有的发送保证、持久 DB 测试、无安全隐患的重放窗口 |
| 邮件 UI 宿主回调和不受支持的离线目标 | 切换到本地桌面外壳之前 | 清点当前 Next/server 依赖并保留必需行为 |
| Storage/performance/support 预算 | 验收运行之前 | 声明的参考硬件、实测语料及明确的权衡 |
| beta 安装中是否含有不可替代的本地工作 | 切换实施之前 | 只读清点；仅在需要时进行针对性导入 |

常规内部选择由实施模型负责。行为变更、security/authority 变更以及未能满足必需验收门槛的情况，应写入简明决策报告。在解决门槛问题期间，应继续开展有用的独立工作；不要围绕未决问题构建推测性的兼容层。

### 10. “可实施”的定义

一旦传输方案、目标语义、临时 schema 和驱动候选方案达成一致，第一个切片即可开始实施。更广泛的阶段会在各自明确的准入门槛关闭后就绪。不能仅因为该树状方案足够详细，就宣称整个产品已完成规格定义。

A 未来的实施模型应能针对每个用户操作回答：由哪个 facade 方法处理、哪个模块负责策略、哪个事务使其持久化、哪个权威组件执行它、崩溃后如何恢复、所有视图如何观察它，以及哪个测试能证明所声称的行为。如果缺少任何答案，应在所属阶段补齐该 contract，而不是在 React hook 中补齐 guessing。

<a id="review-notes"></a>

## 审查记录

于 2026-09-18 实施前完成审查。一名独立审查子代理在依据仓库 code/infrastructure 整合本计划前，阅读了架构、契约、实施映射、目标提示词和任务台账。主代理另行检查了交接编排与验收一致性。未修改任何应用代码，也未运行应用验收测试。

### 发现与处置

| 发现 | 纠正 | 审查结果 |
| --- | --- | --- |
| 不完整的会话命令缺少用于发现所有消息目标的来源方法或后端资源 | 添加了`readConversationMembership`，即有界的分页结果，`/conversation-membership`，持久化的准备页面和原子`finishPreparation`；并添加了 partial-membership/race/restart 验收用例 | 独立审查者确认缺失的能力已得到处理 |
| 旧版准入措辞可能允许在成员关系仍在解析时应用部分归档效果 | 不完整的准入只会持久化意图和准备；可执行的 targets/hash 和完整的待处理效果会在冻结时一并提交。Exact/complete 命令可在初始准入期间执行此操作 | 独立后续审查者确认剩余矛盾已得到处理 |
| 平台验证可能要求提供 PR，但提示词要求在开始前完成验证 | Allow an early reviewed draft PR for CI-only gates; retain every final acceptance requirement and repeat final full-diff review | 已更新目标提示词和台账 |
| 映射可能创建第二份进度文档，而非使用台账 | 将现有任务台账链接为唯一的恢复检查点 | 已更新实施映射 |
| 仅限规划的措辞可能会在执行实施提示词时再次触发审批请求 | 明确说明执行即授权实施并选定初始的 existing-login/backend 路径；真正未决的产品决策仍作为门槛 | 已更新目标提示词 |
| A PR 摘要即使存在 skipped/neutral 任务或后续有可执行的跟进事项，也可能显示为绿色 | 除技能门槛外，还要求实际执行必需测试、审查后续事项、确保没有合并冲突，并如实报告必需的 approval/protection 阻塞项 | 已更新目标提示词和台账 |

### 验证与限制

- 接口文档中的所有 TypeScript 示例均已汇总，并使用独立的 strict/no-emit 设置通过仓库的 TypeScript 编译器进行检查。这只会检查示例的一致性，并不代表已完成仓库构建，也不能证明运行时正确性。
- 已检查交接文档中的本地 Markdown 链接、代码围栏是否成对以及行尾空白。
- 独立审查员在其 document/repository 检查中未发现其他实质性阻塞问题，随后在针对性的后续确认中确认了两项技术修正。这只是有限的审查证据，不能保证已预见所有实现问题。
- 实现记录尚未启动。本次审查未将任何应用、provider、打包、性能或 CI 验收项标记为通过。

实现地图中的 Stage 0 决策关口仍然适用。特别是，拟议的会话操作边界采用目标冻结：准备期间发现的到达邮件可以纳入，而冻结后到达的邮件不得扩大操作范围。在提交实现前，请按指示确认该规则在产品层面的可见时间，以及受支持的运行时策略和其余功能语义。

Use this design and the implementation task’s external work log for handoff. Record remaining work and verification evidence outside the product repository.

该交接内容随后已整合到本计划、目标提示和任务记录中。已审查的要求和 TypeScript contract 示例均予以保留；原先独立的 design/review 文件已移除。
