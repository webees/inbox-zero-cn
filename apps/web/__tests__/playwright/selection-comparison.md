# 浏览器选择对比

## 最新 main 集成

在合并`d7d998df4`的 main 后重新测量，其中添加了一个邮件主题测试。两个选择器都分析这棵相同的更新后代码树，并且新主题测试已声明其功能覆盖范围。

| 独立变更 | 之前：测试作业 | 之后：测试作业 |
| --- | ---: | ---: |
| 拆分标签页、嵌套拆分选择器、发件人资料、发件人资料 hook 或标签选择器（分别测量） | 17 | 1 |
| 侧边栏 | 17 | 2 |
| 拆分标签页和发件人资料同时更改 | 17 | 2 |
| 邮件外壳 | 17 | 17 |
| 共享按钮或 lockfile（分别测量） | 38 | 38 |

单功能示例现在请求的任务减少了 94.1%。正常功能 PR 的 CI
实际耗时测量仍有待完成；下方的历史时长不包含新增的主题规格。

## 使用历史时长的原始测量

在`0a8a54d7d`的源代码树上测量（2026-09-07），将其原始
选择器与功能覆盖声明进行比较。两个选择器使用相同的变更文件场景和相同的应用源代码树。第一个表格测量单个组件或 hook 修改（明确合并的行除外）；
下方的回放表使用完整的 PR 文件列表。没有移除任何测试或 screenshot
检查点。

| 变更 | 之前：测试作业 | 之后：测试作业 | 减少的任务数 | 历史运行器分钟数：之前 → 之后 |
| --- | ---: | ---: | ---: | ---: |
| 拆分标签页 | 16 | 1 | 93.8% | 61.0 → 3.5 |
| 嵌套拆分选择器 | 16 | 1 | 93.8% | 61.0 → 3.5 |
| 发件人资料 | 16 | 1 | 93.8% | 61.0 → 3.6 |
| 发件人资料 hook | 16 | 1 | 93.8% | 61.0 → 3.6 |
| 标签选择器 | 16 | 1 | 93.8% | 61.0 → 3.6 |
| 侧边栏 | 16 | 2 | 87.5% | 61.0 → 7.0 |
| 拆分标签页和发件人资料 | 16 | 2 | 87.5% | 61.0 → 7.2 |
| 邮件外壳 | 16 | 16 | 0.0% | 61.0 → 61.0 |
| 共享按钮 | 37 | 37 | 0.0% | 129.7 → 129.7 |
| Lockfile | 37 | 37 | 0.0% | 129.7 → 129.7 |

规格计数是测量得到的选择器输出。运行器分钟数是通过累加同一[次成功的完整套件 CI 运行](https://github.com/elie222/inbox-zero/actions/runs/34062589569)中被选中的规格任务时长得出的估算值。
这些任务时长包括运行器设置和测试，不包含排队时间，也不包括共享的 selection/report 任务。它们衡量的是运行器总工作量，
而非 PR 的实际耗时：任务会并发执行。它们不是新选择策略的最新计时。

该参考运行端到端耗时 12m03s，其中等待最后一个运行器用了五分钟。
减少请求的运行器数量应能降低资源争用，但这项比较无法保证五分钟或十分钟的实际耗时。

更改选择器的 PR 会有意运行完整套件，因为选择基础设施的更改需要广泛的兜底覆盖。因此，其自身的工作流时长不能用来衡量正常的一次单功能 PR。

## 复现选中的规格计数

从仓库根目录运行：

```sh
node apps/web/scripts/measure-playwright-selection.mjs > after.json
node apps/web/scripts/measure-playwright-selection.mjs /path/to/baseline/apps/web/utils/playwright/emulated-suite-selection.mjs > before.json
```

可选的模块路径仅会更改选择器实现。两次运行都会分析当前应用的源代码树，因此无关的产品变更不会扭曲比较结果。每个 JSON 行都会记录变更文件、确切选中的规格以及计数。

## 保留的覆盖范围

- 现有邮件规格仍会生成正常的 PR screenshot 图库。
- 组件依赖关系会被追踪：嵌套拆分选择器和发件人资料 hook 会继承其功能的覆盖范围，而无需单独的文件映射。
- 跨功能的变更会选择它们的并集。
- 邮件外壳变更会保留全部 16 个邮件规格；常见的应用依赖和 lockfile 变更会保留全部 37 个规格。
- Invalid manifests, missing feature roots, and new undeclared specs fall back
  to the full area. Other product areas retain their existing routing until
  they declare feature coverage.
- Scheduled and main-branch runs retain the full suite.

## 近期已合并 PR 的回放

Replaying complete PR file lists against this same application tree gives:

| PR | 之前：测试作业 | 之后：测试作业 |
| --- | ---: | ---: |
| [#3558](https://github.com/elie222/inbox-zero/pull/3558)Mail：支持嵌套侧边栏标签 | 16 | 2 |
| [#3560](https://github.com/elie222/inbox-zero/pull/3560)mail：移除多余的拆分快捷键提示 | 16 | 1 |
| [#3551](https://github.com/elie222/inbox-zero/pull/3551)mail：在阅读器旁显示发件人资料 | 16 | 16 |
| [#3559](https://github.com/elie222/inbox-zero/pull/3559)Mail：保留邮件键盘交互 | 16 | 16 |
| [#3554](https://github.com/elie222/inbox-zero/pull/3554)mail：将撰写快捷键提示渲染为每个块一个按键 | 16 | 37 |
| [#3548](https://github.com/elie222/inbox-zero/pull/3548)mail：简化标签选择器 | 16 | 1 |

发件人资料 PR（#3551）还修改了`EmailMessage.tsx`，从而选中全部
16 个 mail 规范；它未修改 mail 外壳。键盘交互 PR
（#3559）同时修改了`EmailMessage.tsx`和`MailShell.tsx`，这两者都保持
完整的 mail 覆盖范围。上方 16 → 1 的发件人资料行适用于对`SenderContextPanel.tsx`或`use-public-contact-context.ts`的孤立修改，而不是这些完整的
PR。快捷键 PR 因修改共享的`lib/shortcuts/registry.ts`而增加，该文件此前被工作流触发条件忽略，
选择器也忽略了它。有意跟踪该共享依赖会增加覆盖范围。这些
是选择器重放，而不是对历史提交的新 CI 运行。
