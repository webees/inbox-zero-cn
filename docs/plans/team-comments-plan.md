# 邮件团队评论 — 实现计划

在 Web 应用中为现有组织成员构建与共享邮件会话关联的团队私密讨论，包括未收到邮件的队友。

## 产品范围

1. 在邮件阅读器中添加评论和分享功能。共享后显示参与者头像和评论数。
2. 通过对话框进行共享，在对话框中选择队友，并说明他们将看到发布者在该会话中的过去和未来邮件，包括收件人已更改的分支。输入提及或取消操作不会授予访问权限。
3. 在邮件历史记录下方显示讨论。使用独立的内部评论编辑器，支持发布评论、纯文本、链接和结构化提及。显示受众。所有参与者均可看到所有评论；提及用于引起注意，不代表私密消息。
4. 添加“共享给我”和“活动”视图。共享链接需要身份验证和明确参与。A 队友可以在不访问发布者邮箱的情况下阅读和评论。
5. 支持删除自己的评论，由发布者管理参与者，停止和重新开始共享，讨论的未读状态以及静音。邮件的未读状态保持独立。
6. 显示发布中、成功、failure/retry、离线、已撤销和邮件不可用状态。临时失败时保留未发送的文本；重试不得重复发布。离线时禁止发布。

静音会保留历史记录和活动，但会隐藏提醒标记，包括提及。取消静音后会恢复未读指示。

不包括访客、公开访问、评论编辑、回应、嵌套讨论、评论附件、分配、共享草稿、AI 参与，以及独立的桌面端传输方式。

## 访问权限与生命周期

- 发布者的已连接账户提供一封 provider 会话。仅共享已发送和已收到的邮件。排除草稿、Bcc 元数据、邮箱标签、原始标头、助手状态以及无关会话。邮件正文中已有的敏感文本不会自动隐去。
- 共享该 provider 会话中的当前和未来邮件。不要合并参与者邮箱中的其他副本，不要按主题匹配，也不要自动授予邮件收件人访问权限。
- 参与者仅获得读取和评论权限。他们不能通过发布者的账户发送、转发、归档或删除邮件。发布者使用现有的邮箱编辑器回复。
- 验证已通过身份验证的用户对明确所选组织成员身份的所有权。成员身份与某个邮件账户绑定；切勿隐式选择第一个账户。组织管理员不会自动获得会话访问权限。
- 仅发布者可以 add/remove 参与者并 stop/restart 共享。停止操作会撤销所有授权。重新开始需要明确选择参与者、生成新的访问版本，并告知保留的讨论历史将变为可见。旧链接和旧授权不会恢复访问权限。
- 删除成员资格会使授权失效。重新加入将创建新的成员资格 identity，不会恢复任何内容。将历史评论保留为无授权作用的历史记录（显示为前成员），且不保留不必要的个人详细信息。
- 发布者连接失败时，已获授权的评论仍可访问，但电子邮件内容不可用。移除发布者成员资格或删除账户会撤销共享，随后随其讨论一并删除；绝不自动转移所有权。
- 检查对内容、评论、活动、参与者、附件和订阅的访问权限。在缓慢的 provider 获取后重新检查。撤销会清除客户端状态，并拒绝来自已过时身份和代次的延迟响应；已交付或下载的内容无法撤回。
- 将内部评论和协作元数据排除在电子邮件收件人、发出内容 MIME 和助手上下文之外。

## 模块结构

将该功能的服务端保留在现有应用中。路由和操作是薄适配层；功能函数负责授权、持久化以及 provider 访问。使用直接导入和普通函数。避免桶文件、通用 repository/manager 层和空脚手架。

```text
apps/web/utils/team-comments/
  access.ts
  conversations.ts
  comments.ts
  content.ts
  activity.ts
  events.ts
  types.ts
apps/web/utils/actions/
  team-comments.ts
  team-comments.validation.ts
apps/web/components/team-comments/
  ConversationDiscussion.tsx
  CommentComposer.tsx
  ShareConversationDialog.tsx
  ConversationParticipants.tsx
  use-conversation-discussion.ts
apps/web/app/(app)/shared/
  page.tsx
  SharedConversationList.tsx
  activity/page.tsx
  activity/ConversationActivity.tsx
  [conversationId]/page.tsx
  [conversationId]/SharedConversationReader.tsx
apps/web/app/api/team-comments/
  conversations/route.ts
  conversations/[conversationId]/route.ts
  conversations/[conversationId]/messages/route.ts
  conversations/[conversationId]/comments/route.ts
  conversations/[conversationId]/attachments/[attachmentRef]/route.ts
  activity/route.ts
  stream/route.ts
```

将讨论集成到`apps/web/app/(app)/[emailAccountId]/mail/ThreadReader.tsx`。复用来自`MailMessageBody`的共享阅读器中的`packages/mail-ui/src/MailBody.tsx`；默认禁用远程图片。不要使用发布者上下文挂载与账户绑定的`EmailThread`，也不要向共享阅读器添加虚假的邮箱 mutation 处理器。将评论、授权和共享内容排除在个人助手 Chat 表以及本地`mail-core`、`mail-react`和`mail-sqlite`引擎之外。`M`已经打开“更多操作”；请在一个统一位置注册无冲突快捷键。

## 数据与服务契约

| 记录 | 职责 |
| --- | --- |
| 会话 | 组织、发布者成员资格（移除时级联）、provider 线程 ID、状态、修订版本、访问代次。发布者成员资格和线程唯一；通过成员资格访问邮箱。 |
| ConversationParticipant | 确切的成员资格（移除时级联）、代次、授权状态、单调递增的已读修订版本、静音。包括发布者的授权。 |
| ConversationComment | 可为空的作者成员资格（移除时设为 null，显示为前成员）、客户端 mutation ID 在每个会话和作者中唯一以实现幂等发布、正文、已提交修订版本、删除状态。移除成员不得级联删除评论。 |
| 参与者活动 | 每个参与者授权的持久化 invitation/mention/unread 状态；会话由该授权推导得出。从当前已获授权的评论解析预览，而不是将已删除正文复制到通知中。 |

Services: `shareConversation(actor, { source, participantMemberIds })`, `getSharedConversation(actor, conversationId)`, `getSharedMessages(actor, conversationId)`, `postComment(actor, { conversationId, body, mentionedMemberIds, clientMutationId })`, `getComments(actor, { conversationId, cursor, limit })`, `deleteComment(actor, { conversationId, commentId })`, `setParticipantAccess(actor, { conversationId, memberId, access })`, `stopSharing(actor, { conversationId })`, `markConversationRead(actor, { conversationId, throughRevision })`, `setConversationMuted(actor, { conversationId, muted })`, and `getConversationActivity(actor, { cursor, limit })`.

分享操作明确区分创建与重新开始。提及对象为活跃参与者，且绝不授予访问权限。分享和初始评论可以是独立操作；如有必要，显示“已分享但评论失败”的真实状态。对读取使用带功能授权的已认证 GET 路由；对变更使用 next-safe-action、Zod 验证；对读取使用 SWR 与 LoadingContent。将源账户和 provider ID 限制在发布者创建和服务端 provider 访问范围内；参与者使用应用程序的分享 ID 进行寻址。施加有界的正文、提及和分页限制。

通过 EmailProvider 按需获取邮件正文和附件；不存储持久化的服务端邮箱副本。显式构造安全的消息 DTO，其中包含应用范围的引用、sender/To/Cc、subject/time、经过清理的正文和附件描述符。绝不展开 provider 消息对象。验证 Gmail 和 Outlook 的完整枚举与分页；部分数据必须明确标记为不完整。每个附件和 inline/CID 引用都必须在获授权的会话内解析成功。不要暴露通用的发布者邮箱下载 URL。合并 provider 读取请求，遵守速率限制，并将内容失败与访问拒绝区分开。

## 原子写入与同步

在提交时执行授权。对于活跃分享的变更操作，在 Serializable 隔离级别使用有界重试的 Prisma 事务数组。首先按修订版本、代次、活跃状态、发布者成员资格以及调用方所需的归属或授权条件，对分享进行条件更新；递增修订版本。A 不匹配将抛出异常并回滚。以原子方式包含 mutation 和活动写入，并提前准备 ID。不要使用回调式 Prisma 事务。

创建操作会在事务内验证所拥有的发布者和所选参与者的成员资格，插入唯一的分享记录和授权。重启过程会校验发布者所有权、已停止状态以及 observed revision/generation，然后在新的代次下创建全新授权；它不能要求存在旧的活跃授权。移除成员、删除账户、移除参与者和 stop/restart 会在相关生命周期入口处原子性地协同处理。

仅对序列化或修订冲突进行重试，并限制尝试次数。变更会按状态实现幂等：分享已经活跃的会话会直接返回该会话，停止已停止的分享返回 succeeds，参与者变更和评论删除在已经生效时是无操作。发布评论会复用撰写者的 mutation ID；如果复用同一个 ID 但正文不同，则拒绝。返回重复结果前先重新授权，并为已删除的评论返回墓碑记录。读取游标不能向后移动，也不能超出调用者可见的内容范围。针对真实 Postgres 进行验证，必要时调整机制，但不得弱化保证。

先持久化，再发布不含 SSE 的失效通知。由服务端根据已认证的 identity 解析频道。使用按分享区分的修订版本进行讨论恢复；活动列表是持久化的参与者列表。在失效、聚焦和重新连接时刷新当前活动；对更早的条目使用稳定排序分页。定期重新验证订阅访问权限。通过有界且对读者可见的刷新恢复丢失的 SSE。按成员资格、分享和代次缓存客户端数据；当 identity 变更、移除、停止或登出时，中止并丢弃过期请求。提供商变更提示可加速实时邮件刷新，并以有界刷新作为回退；为每个 provider 邮件提供持久的后台通知不属于本次范围。

## 实现顺序

1. 使用针对性测试夹具，验证独立的参与者 identity、完整的 provider retrieval 以及事务行为。
2. 实现模式、grants/lifecycle、安全的内容和附件读取，以及共享读取器。
3. 实现 share/comment UI、提及、删除、重试、共享列表、活动、未读、静音和同步。
4. 运行必需的 verification，检查截图并修复失败项。
5. 让独立子代理进行审查和简化；处理发现的问题并重新运行受影响的检查。创建 PR 并使其通过，但不要合并或部署。

## 必需的 verification

使用一次性迁移的 Postgres、provider 模拟器、实际应用认证、路由和操作以及独立的浏览器上下文。为发布者 A 预置两个邮箱，预置从未收到该邮件的队友 B、同一组织中的非参与者管理员 C，以及外部组织成员 D。包含多页邮件历史、草稿、变更后的 recipient 分支、attachments/CID 内容、无关邮件，以及 accounts 之间发生冲突的 provider ID。浏览器验收测试中不得使用生产环境认证绕过、个人邮箱测试夹具或模拟功能端点。

| 用例 | 必须证明 |
| --- | --- |
| 完整流程 | A 分享；B reads/comments；A 查看评论并在外部回复。提供商输出包含正确的收件人、恰好一条回复，并且不包含内部评论或元数据。发布评论不会发送邮件。 |
| 取消分享 | 选择、提及或取消不会授予访问权限，也不会持久化评论。 |
| 访问隔离 | Wrong account, C, D, anonymous callers, and copied link holders cannot read/mutate protected resources, previews, participants, subscriptions, or attachments. |
| 撤销竞态 | Remove B during delayed reads/posts. Late response does not restore content; new operations fail. Drop SSE and verify clearing. |
| 成员资格生命周期 | Remove/rejoin 作者或被提及的成员。讨论会保留；旧授权、缓存和活动不会重新激活。 |
| Stop/restart | 需要全新授权和代次；未选中的前参与者会被拒绝。重复的旧操作不会泄露任何信息。 |
| 数据库并发 | 真实 Postgres 可证明重复的 create/post、冲突键、创建与移除成员、发布与撤销、重启与停止、读取游标竞态、活动回滚的原子性。强制制造交错执行。 |
| 投递失败 | 发送后响应丢失时重试仅产生一个 comment/activity。失效通知丢失和重新连接后可恢复 ordering/unread。 |
| 提供商行为 | Google 和 Microsoft 支持分页、发布者客户端关闭时接收新邮件、收件人变更、排除草稿、429、凭据过期、源缺失。 |
| Content safety | 附件 substitution/CID 绕过失败，HTML scripts/forms 无效，远程图片关闭，DTO 中不含私有字段。 |
| 用户状态 | 仅作者可删除，移除预览正文，静音语义，评论已读单调递增且独立于邮件未读。 |
| UI 回归 | 快速切换 account/share 不会泄漏过期 content/draft；窄布局、提及的键盘选择、焦点、reply/send 快捷键均正常工作。 |

正常模拟器目标：已提交评论会在五秒内出现在另一个打开的阅读器中。流失的流回退会在 30 秒内重新验证可见阅读器，并在 focus/reconnect 时立即验证。使用有界断言和受控屏障，不要任意休眠。这些是验收目标，不是生产环境测量值。

将单元测试就近放置。在`apps/web/__tests__/db/shared-conversations.test.ts`添加真实数据库测试，在`apps/web/__tests__/integration/shared-conversations.test.ts`添加 provider 测试，在`apps/web/__tests__/playwright/emulated/mail/team-comments.spec.ts`和`team-comments-access.spec.ts`添加两个用户浏览器测试。使用真实日志记录器。包含现有的邮件阅读器、回复、键盘和组织移除回归测试。

创建测试后，在仓库根目录运行：

```bash
pnpm --filter inbox-zero-ai test --run utils/team-comments
pnpm --filter inbox-zero-ai test --run components/team-comments
pnpm --filter inbox-zero-ai test-db __tests__/db/shared-conversations.test.ts
pnpm --filter inbox-zero-ai test-integration __tests__/integration/shared-conversations.test.ts
PLAYWRIGHT_MAIL_PROVIDER=google pnpm -F inbox-zero-ai test:playwright:emulated mail/team-comments.spec.ts mail/team-comments-access.spec.ts
PLAYWRIGHT_MAIL_PROVIDER=microsoft pnpm -F inbox-zero-ai test:playwright:emulated mail/team-comments.spec.ts mail/team-comments-access.spec.ts
pnpm -F inbox-zero-ai check-server-actions
```

运行变更文件的格式化和 lint。添加一个显式的临时 Postgres CI 作业；数据库测试目前在默认 CI 下跳过。更新浏览器变更选择范围，覆盖功能、schema、动作、路由和生命周期文件。验证两个 provider 作业均执行；Microsoft 矩阵选择邮件区域规格。缺失或跳过的测试不算通过。为长时间运行的命令设置时限。让浏览器测试框架管理服务启动；除非有要求，否则不要启动独立的 dev/build。不要使用 root`tsc --noEmit`；仅在明确要求时使用`build:ci`。在整个浏览器测试套件中搜索变更的无障碍功能名称，不要截断。

提供实际运行应用截图，包含 synthetic 数据、actor/provider/environment 标题和测试引用：共享披露与参与者选择；B 的共享阅读器，尽管从未收到邮件；配对 A/B 在同步后显示的同一条已提交评论；新 provider 邮件与独立讨论并列；已撤销访问；窄布局和 light/dark 状态。在两家提供商上捕获核心流程，检查每个 screenshot，包含全分辨率产物并将关键图片内联。保留 failure/retry 截图、追踪、控制台错误、测试报告和 provider 请求证据。静态图片是对断言的补充。将每个 verification 用例报告为通过、失败或未验证，并附上证据。受控的实时 provider 冒烟测试需要指定的测试邮箱和授权；否则标记为待定。不要仅凭模拟器声称可投入生产。
