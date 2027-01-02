# 邮件工作流检查

在根目录使用 Node 24 并安装依赖后运行 `pnpm verify:models`。第二个 Web 测试分片会运行此命令。检查器在临时目录中运行，最多两个进程，每个模型超时 90 秒。Web 应用只会导入决策函数。应用中不会运行检查器。

每个 TypeScript 模型都会导出操作和不变量。TLA-ts 会探索可达状态，直到队列为空。运行器会检查最小状态数量，还会要求生产策略的临时变更产生特定的反例。在丢弃过程中移除锁必须违反
`exclusive`。选择最旧的可用草稿必须违反 `oneEditor`。下方描述了其他反例。

每夜的邮件检查会再次运行模型、完整的 SQLite 测试套件和
`node scripts/mail-models/deep.mjs`。最后一项检查会在 500 次轮换和所有可能的打开位置中比较投递 ID 与参考队列，包括同步移除该副本的情况。它在应用之外运行。

| Model | 有界输入与保证 | 已验证实现 |
| --- | --- | --- |
| visibility | 另一个标签页保存后一次被拒绝的清除，可能伴随本地替换。如果原始空槽仍然存在，下一次读取必须看到已存储的回复。移除 identity 防护会使后续丢弃失效。假设本地条目不可变。 | invalidateDiscardedSlot |
| resume | 丢弃丢失或撤销保存冲突后的空行只能由匹配的清除 ID 重用。将外部清除视为自身清除会复活已丢弃的文本。写入者在清除结果不确定并重新加载后重试。它可能会采用自己原本未变动的版本，或采用自己的重放。忽略所有权会阻止重放，并接受具有相同版本的竞争写入者。 | canResumeReplyWriter 和 ownsClearedReply |
| deferred | 在已持有的发送被取消或投递前后发生一次重启，并在 `wait`上安排操作订阅。待处理的清理不能删除已取消的草稿或重新打开尚未解决的发送，并且必须在处理完成后定为清除或恢复。将取消视为投递，或总是返回 `wait`，会违反 `clearOnlyDelivered`。 | deferredCleanupAction |
| sentClear | 一次已持有的发送失败、被取消或 succeeds。在此模型中，只有成功才会进入清理。一次失败的清理和重新加载，可能发生在选择之前，或在选择与条件清理之间出现后续编辑或重建请求。冲突的清理必须读取幸存者。假设浏览器存储持久，且引擎写入带条件，则只能隐藏并清除最初发送的版本。将冲突视为成功会违反 `hideOnlySentRevision`。 | shouldClearAfterDelivery、retrySentClear 和 afterSentClearRetry |
| clearAck | 一次失败的清除或丢失的响应，随后在下个版本或更晚版本进行一次读取。只有当账号仍处于活动状态时，确认失败才能恢复原始本地条目。既丢失确认又丢失读取结果时，需要重新查找。排队的备份只能在其清除前的版本重放。确认需要此清除的 ID。后续丢弃不能授权此写入者重用其版本。已接受的发送绝不会回滚为可编辑回复。移除精确版本检查会违反 `onlyConfirmNextClear`。 | confirmedClear 和 afterClearFailure |
| saveConflict | 一个活动客户端，最多三次保存尝试。每次冲突都可能报告缺失或竞争的行。缺失的行需要条件创建，存在的行需要比较，耗尽后必须拒绝保存。将缺失的行视为存在会违反 `boundedRetry`。 | replySaveConflict |
| editRetry | 时间 2 的一个排队编辑读取到时间为 1、2 或 3 的冲突版本。只有同一写入者可以打破平局。实时重试会保留排队的邮箱更改，而页面退出备份会合并之后的邮箱引用。忽略所有权会覆盖另一个标签页的同时保存，并违反 `preserveConcurrentEdit`。假设时钟可比较，且重试时版本检查是原子的。 | replyEditRetry |
| readback | 撤销丢失响应。另一个写入者可以在撤销提交前取得版本 2，或在版本 3 重新保存。可以显示匹配的文本，但排队的丢弃需要恢复写入 ID 和精确版本。假设 SQLite 将每个草稿版本递增 1，并在清除时原子检查。 | reconcileUndoSave |
| recovery | 一次迟到的撤销保存、一个排队编辑或丢弃、离线失败、响应丢失但回读成功、竞争标签页、客户端变更和退出登录。覆盖排队的写入者会违反 `preserveOwnership`。 | afterUndoSave 和 reconcileUndoSave |
| backup | 相对于恢复快照的三个编辑时间。在平局时替换不同的编辑会违反 `preserveNewest`。 | keepDraftBackup |
| backupOwnership | 时间 1 的一个已接受离线写入者和时间 2 的一个陈旧写入者，跨越页面隐藏、拒绝和提交。选择未接受的编辑而非已接受的写入者，或让被拒绝的保存清除较旧的备份，会违反 `preserveOwnerBackup`。 | selectBackupToPersist 和 shouldForgetKeptBackup |
| outbox | 一个匹配的尝试 ID。接受、丢失响应、重试、确认或取消。释放工作者声明后接受另一个结果会违反 `settleOnce`。 | canSettleAttempt |
| delivery | 最多 52 次自动保存和一个打开的条目。在将投递限制为 50 份时丢弃已打开 ID 会违反 `preserveOpenedCopy`。 | draftMessageIdsForDelivery |
| compose | 一个所有者、一次发送、丢弃、弹出和完成。只有空闲状态接受声明。 | claimComposeAction |
| copies | 一个原始版本和两个替换版本。同步可以乱序添加和删除副本。选择最新的可用版本。 | newestAvailableCopy |
| handoff | 两个文本值、一次进行中的保存、关闭、重新打开、再次关闭、发送。发送屏障必须能看到未完成的写入。 | closeDraftSession 和一个抽象会话注册表 |
| undo | A 取消操作可能在失败前丢失其提议或到达截止期限。重试需要有效的提议。 | canRetryUndo |
| sync | 一个排队发送、一个已清除的回复槽、一个新回复和一个迟到保存回调。撤销或失败会保留副本可见。禁用会话匹配时，清除槽并在回调前开始另一个回复会违反 `hideOnlySendingCopies`。 | lateDraftCopiesToHide |
| projection | 一个消息 ID 由两个条目共享、一次归档后一次恢复、同步和停用。只有匹配的活动更改会按顺序应用。 | deriveEffectiveMessage |
| preview | 一次已完成的阅读器交接、一个竞争预览、重复同步。除非导航取消，否则在覆盖层空闲后恢复被移出的回复。清除 B 以显示搜索结果时不得重新打开 A。反例：打开 B、移出 A、关闭 B。在 B 打开时消耗恢复会搁置 A。 | shouldRestorePreview |
| read | 一次未读预览交接、同步移出、恢复和恢复过程。如果同步在读取效果之前移出回复，该效果不得排队读取。移除移出防护会允许先同步后读取，从而违反 `refusedStaysUnread`。 | canAutoReadPreview |
| downloads | 一次由对话拥有的草稿下载、一次页面切换或折叠、一次替换和一次完成。仅移出页面必须保留传输。A 发送或本地编辑器抑制草稿会取消它。A 替换必须在完成前既被记录又可用，才能取消旧下载。同步和记录可以按任意顺序到达。假定有共享的副本历史或已记录的会话链接。独立草稿不能仅通过线程匹配。 | draftDownloadInvalidated |
| tabHandover | 两个标签页所有者、一个跟随者、交接、释放、退役所有者延迟提供的快照，以及面向新所有者的调用。移除快照或调用上的所有者防护会违反 `fencedOwnerTraffic`。 | shouldOwnerHandleTabMessage、shouldFollowerAcceptTabMessage 和 tabFollowerOnOwner |
| workerSession | 一个工作者宿主跨 `idle`、`starting`、`running`和 `closing`，包含两个条目、观察句柄和延迟快照发送。允许不匹配的账号启动，或为已关闭的句柄发送快照，会违反 `fencedWorkerSession`。 | workerStartAction、shouldWorkerHandleRequest 和 shouldWorkerPostSnapshot |
| optimisticArchive | 一个已归档会话跨越 IPC 接收、推送的邮箱快照、拒绝和撤销。在接收时将覆盖层降为 `visible`，而源快照仍包含该会话，会违反 `noFlashBackAndUndoVisible`。 | nextOptimisticArchivePhase |
| readerAdvance | 归档打开的线程`A`时，在准入请求进行中推进到`B`，并与以下过程交错：`B`在屏幕上结算、缓慢的 IPC 延迟、导航到`C`，以及延迟失败。在`A`已结算后或回滚延迟结束后回滚到`B`会违反`neverHijackSettledReader`。 | shouldRollbackReaderAfterFailedRemoval |
| listSelectionFocus | 在聚焦并锚定的会话 `b`上方插入和移除行，以及移除 `b`。当 `b` 仍然存在时回退到位置索引会违反 `focusAndAnchorStable`。 | reconcileFocusedIndex 和 reconcileSelectionAnchors |

## 更改工作流

1. 保持决策确定性。传入时间和外部完成状态。将失败和超时等外部完成表示为单独操作。将 I/O 留在调用方。模型类型检查会排除浏览器和 Node 全局对象。Konsistent 会检查 compose 策略的导入边界。
2. 编写与实现无关的不变量。在 `verify.mjs`中注册模型及其最小可达状态数。检查损坏版本并把反例保留为回归测试。
3. 测试真实调用方。EmailThread、useComposeAction、useProviderDraftAutosave、撤销发送和回复草稿的 Web 测试套件覆盖这些模型之外的生命周期与渲染行为。[Quint 发送模型](../../apps/web/specs/README.md)覆盖标签页关闭时的服务端清理。
4. 投影测试夹具枚举了 16 种输入组合。SQLite 会用一次同步更新和一次基于文件的重新启动来重放每种组合。要故意更改该夹具，请运行 `node scripts/mail-models/verify.mjs --write-vectors`，检查 JSON 差异，并将夹具与客户端测试套件同步。

这些检查涵盖所述边界内的安全性。它们不能证明最终投递、服务商行为、React 调度、任意数量的写入者，或每条指令处的进程崩溃。SQLite 重新打开会检查干净关闭后的持久状态。单独的崩溃测试涵盖中断的事务。

The scheduledCompletion model checks both orders of one immediate failure
and the last delayed success on one rule. It assumes an atomic conditional
update. Allowing completion from ERROR erases an earlier failure and violates
preserveFailure. Provider delivery and process crashes are outside this model.
