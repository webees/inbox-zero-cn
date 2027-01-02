# Playwright 测试

Playwright 测试按其依赖边界分开：

- `emulated/`包含自包含的浏览器测试。这些测试使用预置的本地
模拟器和测试基础设施，不得依赖第三方凭据，
并且可以在 CI 中用`pnpm test:playwright:emulated`安全运行。
- 真实的 provider 测试位于此 Playwright 测试框架之外，在`../e2e/`中。
针对 Gmail 或 Outlook 的生产路径场景位于`../e2e/flows/`，
并且不得使用模拟器或数据库捷径。

将可复用的浏览器 QA 作为可执行测试保留在这些测试套件中，而不是
手工 Markdown 流程规范。必要时按依赖边界拆分场景：
将确定性的 UI 状态和校验保留在模拟 Playwright 中，
并将 provider 投递、webhook、标记以及由 provider 托管的草稿保留在
真实 provider 的 E2E 测试套件中。

在`emulated/`中，按产品区域对规范分组，例如`mail/`或`automation/`。将设置文件保留在其支持的边界内，以免真实 provider 测试意外复用模拟认证状态。

`billing/`驱动从注册到付费客户的路径，针对仓库内的 Stripe
模拟器，位于`__tests__/emulators/stripe.ts`。该模拟器提供 Stripe API、
浏览器被重定向到的托管 checkout 页面，以及返回应用的签名 webhook，因此规范可以跟踪一次真实的 checkout 直到`Premium`行。规范通过其控制端点驱动 Stripe 侧事件；请在 Playwright 之外用`pnpm emulate:stripe`运行它。

每个模型角色都指向仓库内的 LLM 模拟器，位于`__tests__/emulators/llm.ts`，这是一个兼容 OpenAI 的服务器，应用会通过真实的 AI SDK 访问它。默认情况下，它会返回满足请求的最小答案：结构化调用返回符合 schema 的对象，强制工具调用返回符合 schema 的参数，其他情况返回一行简短文本。需要特定答案的规范会通过`POST /__emulator/replies`在`PLAYWRIGHT_LLM_BASE_URL`上注册一个答案，按提示词子串匹配，并可从`GET /__emulator/requests`读取
应用的请求内容。请在 Playwright 之外用`pnpm emulate:llm`运行它。

The package-level emulated command runs each spec with a fresh Next process,
emulator, and authenticated mailbox, then merges the reports. Tests inside a
spec remain serial. This avoids state leaking between specs and bounds the
development server's compiled route graph. CI selects the affected specs once
and distributes them across at most 20 matrix jobs. Each job installs dependencies,
browsers, and database services once, then runs its specs sequentially with the
same per-spec isolation. Selections of 20 or fewer specs retain one job per spec.
The selection job lists each batch's specs in its GitHub summary; each test job
reports per-spec durations and exit statuses. A failing spec does not skip the
remaining specs in its batch, and any failure fails the combined `Web E2E` check.
CI bounds each Playwright invocation to eight minutes, including cold web-server
startup and authentication setup. Each job gets four additional minutes for
dependency installation and artifact handling, plus eight minutes per selected spec.
Pass one or more areas or spec paths when iterating on focused flows:

```sh
pnpm -F inbox-zero-ai test:playwright:emulated mail
pnpm -F inbox-zero-ai test:playwright:emulated mail/layout.spec.ts
pnpm -F inbox-zero-ai test:playwright:emulated mail/send-later
pnpm -F inbox-zero-ai test:playwright:emulated automation settings
```

The `mail/send-later` target checks the preset menu, the exact scheduled time
returned after reload, and cancellation. Set `PLAYWRIGHT_MAIL_PROVIDER=microsoft`
to repeat it with the Outlook emulator. Save the first run's `test-results/`
and `playwright-report/` before rerunning because the runner replaces them.

通过但未捕获检查点的模拟产品测试会存储稳定的最终状态 screenshot，每个失败的测试会存储 Playwright 自动生成的失败 screenshot。共享
fixture 还会附加`browser-evidence`JSON，其中包含最终 URL 和
标题、控制台错误、未捕获的页面错误、失败的网络请求以及 HTTP
错误响应。未捕获的页面错误会导致原本通过的测试失败，除非流程明确预期在模拟网络故障期间出现浏览器错误。

`emulated/mail/interaction-latency.spec.ts` holds mail interactions to a
latency budget: every app request, including mailbox sync and draft saves, is
delayed by two seconds, and the final state must show within one second of the
click. Anything that waits on the network fails clearly instead of flakily.
Timings come from the page's own animation frames and are attached as
`latency-*.json`. CI runs without the image proxy; to include its HTML
preparation as production does, run the spec with
`NEXT_PUBLIC_IMAGE_PROXY_USE_APP_ROUTE=true` and an `IMAGE_PROXY_SIGNING_SECRET`
of at least 16 characters.

使用来自`capturePlaywrightCheckpoint`的`emulated/playwright-evidence.ts`记录
审查者应当看到的有意义状态。只捕获不同的 UI 状态，
而不是每一步：带检查点的测试会跳过最终状态 screenshot，因此
当结果值得展示时，请以检查点结束。它会将 screenshot 写入公共
图库可将其与`main`比较的位置，并将同一图像附加到完整的
Playwright 报告。

当拉取请求中面向浏览器的文件发生变化时，或`main`时，模拟项目会运行，此外还有每日计划和手动调度。拉取请求只运行受影响的产品区域和功能。选择器会追踪每个被测 Next.js 路由的导入，并将这些结果与显式的产品边界合并。某个区域的可选`coverage.json`会将每个测试文件名映射到其断言和截图所覆盖的、相对于应用的组件或 hook 入口点。例如，邮件拆分标签页测试拥有`SplitTabs.tsx`；该组件或其导入的拆选择器的变更会选中同一个测试。多个匹配的测试会被合并，包括 PR 直接更改的任何测试。

声明正在测试的功能，而不是整个页面或外壳，并复用现有测试和 screenshot 检查点。共享应用依赖、路由入口点以及没有匹配功能的区域文件会保留整个区域。缺少入口点或测试没有声明也会禁用该区域的缩小范围。没有清单的区域保留其现有选择行为。邮件是第一个带功能声明的区域。`sharedFeatureMappings`中的显式共享功能入口点采用聚焦的跨页面覆盖：命令面板变更会运行其命令、加星标、主题和设置对话框测试。此映射不会扩展到这些入口点导入的基础部分。缺少目标测试时会回退到广泛覆盖，PR 中的其他文件仍会添加各自的测试。

On PRs, UI dependencies under `utils/` and `lib/` also trigger selection; unrelated
utilities with no connection to tested routes are skipped. Unit-test changes
alone do not select browser tests.
Shared Playwright setup and configuration changes use the full suite. Pushes to
`main`, scheduled runs, and manual runs also keep the full suite as a backstop.

从仓库根目录运行`node apps/web/scripts/measure-playwright-selection.mjs`，以记录代表性变更所选中测试的数量。可选的首个参数会加载另一个选择器模块，从而允许在同一源码树上进行 before/after 对比。这些是测试数量的测量值，不是实际耗时预测；参见[初始对比](selection-comparison.md)。

CI 会捕获每个所选测试的检查点；如果没有检查点，则捕获其最终状态。每次
失败还会保留其跟踪记录和视频。

每次拉取请求运行后，受信任的后续工作流都会发布仅含截图的图库，将其检查点与最近一次成功的`main`运行进行比较，并添加或更新带有图库链接的拉取请求评论。
评论还会嵌入最值得一看的帧：失败截图、新增检查点、拉取请求涉及规格中发生变化的检查点，以及与`main`相比差异像素占比最大的已变更检查点。
仅靠哈希比较会把大多数截图标记为已更改，因为时间戳和其他漂移会影响结果，因此像素排名才能发现真正的视觉变化。
拉取请求的完整 HTML 报告仍仅保存在 GitHub Actions artifact 中，因为它是由贡献者控制的代码生成的。成功和失败的`main`运行还会将完整报告和视觉历史发布到公开的 Playwright dashboard。图库最多接受 500 张 PNG，总计 100 MiB；
单个图像验证和 artifact 遍历限制同样适用。这样，超过 100 个检查点的完整套件图库也能生成，而不会导致无限制的 artifact 处理。


<https://izghactions.fsn1.your-objectstorage.com/playwright/index.html>
