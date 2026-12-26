# 形式化模型

用于客户端行为的小型[Quint](https://quint-lang.org)模型，在这些场景中，并发会使基于示例的测试变得不可靠：多个请求同时进行、撤销、重试，以及标签页可能随时关闭。A 模型说明产品承诺的属性，并让检查器探索所建模步骤的每一种交错情况。

模型检查的是设计，而不是代码。当你修改模型所描述的代码时，请在同一个变更中更新该模型。

## `compose-send.qnt`：在草稿保存进行期间发送

编辑器每隔几秒会把文本同步到邮箱草稿。过去发送时会等待所有正在进行的草稿保存，因此编辑器会因一到两次 provider 往返而保持打开。该模型比较了四种设计：

| 设计 | 发送是否等待网络 | 结果 |
| --- | --- | --- |
| `waitForSave`：等待保存完成，通过草稿发送 | 是 | 所有属性成立 |
| `naiveSend`：立即排队，通过已知草稿发送 | 否 | 发送过期文本；留下草稿 |
| `reconcileSend`：立即排队；如果有正在进行的保存，则发送编辑器自身的内容；保存完成且 provider 确认送达后，设备移除草稿 | 否 | 标签页保持打开时成立；如果在保存响应前关闭标签页，会留下草稿 |
| `serverSend`：类似 `reconcileSend`，但由服务器移除草稿 | 否 | 所有属性成立，即使标签页在任意时刻关闭 |

`useComposeSend.ts`、`compose-draft.ts` 和 `compose-session-draft.ts`
实现了 `serverSend`。每次草稿保存都会记录编辑会话的草稿，然后检查该会话是否已发送；每次送达的发送操作如果 replaced 正在保存的草稿，就会将会话标记为已发送，然后移除已记录的草稿。两者中后完成的一方都能看到另一方的记录，因此即使保存响应晚于发送到达，或者因为标签页关闭而永远没有响应，草稿也会被移除。在 Redis 中，每一方的写入和读取都在同一个脚本中运行，其保证至少与模型检查的独立步骤同样强。

属性（参见 `safety`）：

- 回复最多送达一次；
- 送达的内容就是按下发送按钮时编辑器中的内容；
- 已送达的发送完成之后，不会留下它的草稿；
- 通过撤销恢复的编辑器会保留一份可以继续保存的草稿；
- 被 provider 拒绝的发送会保留用户的草稿；
- 一个会话永远不会有两份草稿；
- 发送时永远不会发现用于发送的草稿已经消失。

这些是安全属性。模型不检查进展（即每次发送最终都会到达），也没有对 provider 重试或不确定结果建模；跨重试的重复保护来自引擎的操作 ID，模型将其视为已经具备。

在保存进行期间通过草稿发送是不安全的，因为
`sendComposeDraft` 会先用 `drafts.update` 写入最终文本，然后调用
`drafts.send`。已经发出的保存可能在这两步之间完成，随后 provider 会发送较早的文本。`naiveSend` 复现了这个问题。

## 运行

```sh
# Random simulation of every design. Part of `pnpm test`; checks that the
# chosen designs hold and that the model still finds the known bugs.
pnpm test specs/compose-send.test.ts

# Exhaustive bounded check of the shipped design with Apalache (Java 17+).
pnpm -F inbox-zero-ai test:specs:verify
```

该脚本会在允许标签页关闭的情况下，最多检查到 16 步。这个深度足以触及 `naiveSend`
中的过期文本问题（`--main=naiveSend --invariant=deliversWhatWasSent`），以及保存端跳过检查时遗留的草稿，因此足以覆盖模型所关注的各种竞态。
