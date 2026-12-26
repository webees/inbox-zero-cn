# Inbox Zero for Microsoft Teams • 商店审核

## 包与商品详情的所有权

The [setup guide](setup.mdx) contains a self-hosting manifest example. The release owner needs to locate the actual app project or exported ZIP in the Teams Developer Portal or release workspace. The publisher controls the offer, localized listings, media and certification notes in Partner Center. The production package, listing and named owner are not identified in this repository.

请先部署可为空的 Teams 路由字段、其唯一索引和待处理的内存索引。启用新命令之前，请确认所有 webhook 流量都到达更新后的版本。旧版本在断开连接后可能会回退到其他租户的链接。在任何回滚版本中都应保留租户范围内的查找和稳定的聊天路由。如果无法做到，请在回滚前暂停 webhook 投递。

之前的对话仍可在 Inbox Zero 中访问。旧聊天 ID 无法确定这些历史记录所属的租户和发件人，因此机器人会在首次收到普通助手请求时开始新对话。设置和帮助命令不会开始对话。拥有多个邮箱的用户应在发送请求前用`switch`选择首选账户。请让助手重新准备所有待处理的草稿，然后再确认。旧聊天中未处理的偏好设置缺少已验证的发件人和租户范围。请在新对话中重新说明这些偏好设置。

审核前，请核对已部署的机器人、ZIP 和每个列表区域设置。保留现有的应用和机器人 ID，递增包版本，并检查图标、域、隐私、条款、支持及注册链接。使机器人和命令列表的范围均与`personal`一致。从模板中复制八个纯文本命令标题和说明。从说明、字幕和视频中移除有关发布到 Teams 频道或群聊的表述。在开发者门户中验证 ZIP，并将该确切版本安装到测试租户中。

## 建议的商品详情

**名称**Inbox Zero

**简短说明**在 Microsoft Teams 个人聊天中总结电子邮件和起草回复

**完整描述**

在 Microsoft Teams 个人聊天中与 Inbox Zero AI 助手对话。

- 请求收件箱摘要，并查找需要跟进的消息。
- 为紧急电子邮件准备回复，然后在网页版的 Inbox Zero 中审核并发送草稿。
- 接收你在 Inbox Zero 的“频道”页面中启用的规则通知和会议简报。

你需要一个已连接邮箱的有效 Inbox Zero 账户。[登录或开始使用](https://www.getinboxzero.com/login)，打开“频道”并连接 Teams。部分功能需要付费方案。消息仅会发送到你的个人机器人聊天。输入**help**查看命令，或输入**disconnect**以取消关联你在该 Teams 组织中的所有 accounts。

AI 可能会 make 错误。使用生成的内容前请先检查。请参阅[设置指南](https://www.getinboxzero.com/docs/essentials/channels)，或联系support@getinboxzero.com以获取帮助或举报令人反感的 AI 内容。

## 私有审核员设置

请仅通过合作伙伴中心的认证说明提供可用的测试访问权限。不要将凭据、代码、租户标识符和私有 URL 放入源代码管理或公开媒体中。在整个上架期间保持访问权限有效。请使用干净的浏览器进行测试，确保没有员工会话、审批提示、付款，也不依赖工作人员来 MFA。

- 请提供一个允许安装的 Teams 测试用户、正确的租户、所有必要的同意步骤，以及两个具有助手访问权限的测试邮箱。请确认发布机器人接受审核租户，且 Teams 会显示在“频道”中。
- 请在同一组织中提供第二个 Teams 测试用户，且该用户已关联第三个 synthetic 邮箱。请在私有说明中包含其登录信息和租户选择说明。请在单独的浏览器配置文件中以该用户身份打开机器人，并在第一个用户断开连接前后分别发送`switch`。两次响应都只能识别第三个邮箱。
- 请在邮箱 A 中准备一封未读的紧急请求邮件（涉及示例项目截止日期）、一封较早发出且仍在等待回复的邮件，以及一份新闻通讯。请为 B 安排一份不同的测试行程。加入一条针对唯一主题和 synthetic 发件人的测试规则，使其可触发该规则。请在审核前刷新带日期的测试数据。
- 请让首个 Teams 用户从未关联状态开始。请提供确切的登录 URL、账户选择步骤、测试方案权益、支持联系人和可访问的演练链接。请使用另一个干净的会话检查这些说明。

## 审核员演练与预期结果

1. 请安装个人使用的 Inbox Zero 并打开“聊天”。预期会显示一张欢迎卡片，其中包含设置、支持和 AI 指导。发送`Hello`，然后发送`HELP`。预期会收到关联说明和聊天内的命令列表。请检查是否在两秒内收到响应或显示正在输入的指示。
2. 发送`connect`。应收到设置说明。使用邮箱 A 在网页版登录 Inbox Zero，打开**Channels → Teams → Connect**，复制生成的完整命令，并在十分钟内私下发送给机器人。应收到确认，刷新 Channels 后状态应显示已连接。重新发送同一命令。应被拒绝，并收到获取新代码的说明。
3. 发送`summary`, 然后`draftreply`。摘要中应出现该紧急请求，并附上一份待审核的回复草稿。确认没有发送任何邮件。尝试`followups`和`cleanup`，查看待处理的往来邮件和收件箱整理建议。确认 anything 前，请查看建议的操作。
4. 在 Channels 中，为 Teams 下的测试规则启用**仅通知**。发送一封匹配 synthetic 的邮件。应在个人聊天中收到通知。测试完成后禁用该规则。
5. Send `switch` with only A connected. Expect A. Repeat step 2 with B and a fresh code. Send `switch` and use the displayed number for B, for example `switch 2`. Expect confirmation naming B. Ask for B's itinerary and check the response against B. Try `switch 99` for recovery instructions.
6. 发送`disconnect`。查看警告并发送`disconnect confirm`。该组织中此 Teams 用户的所有链接都应关闭，但 Teams 仍保持登录。刷新两个 Channels 页面。两者都应显示已断开连接。发送`summary`，应收到设置指引，但不应包含邮箱内容。确认另一个测试用户仍保持连接。使用新代码重新连接，确认聊天可用，然后再次断开连接以重置。

## 捕获计划

使用仅含 synthetic 数据的发布版本。截取实际的 Teams 窗口，确保聊天内容、应用 identity 和 Teams 界面清晰可辨。隐藏无关聊天、账户菜单、代码、地址和通知。导出 3–5 张带不同说明文字的 PNG，分辨率为 1366 × 768，每张不超过 1,024 KB。按原始尺寸检查最终裁剪效果。

| 建议说明文字 | 截取画面 |
| --- | --- |
| 查看需要关注的事项 | 展示`summary`以及突出显示测试截止时间的响应。 |
| 准备回复供审核 | 展示紧急请求和`draftreply`的结果，并确保拟议文本可见。 |
| 查找未完成的后续事项 | 展示`followups`和待处理的项目问题。 |
| 在个人聊天中接收规则警报 | 展示已触发的测试通知及其 synthetic 主题。 |
| 在已关联的收件箱之间切换 | 展示包含虚拟身份的编号列表和成功选择的结果，画面中不得出现关联代码。 |

可选的移动端内容可在 iOS 和 Android 的 Teams 中展示相同的摘要和警报。请在真实客户端上验证换行、深色模式和链接行为。请将移动端素材与桌面端图片分开保存。

## 演示与 Partner Center 检查清单

- 准备一段不公开列出的演示视频，涵盖安装、关联、真实机器人响应、切换和断开连接。全程对凭据及包含代码的完整命令进行遮蔽。添加字幕。在隐私窗口中退出登录后检查实际链接，并在租户外的第二台设备上检查。验证无需登录即可播放、跳转进度、收听音频并看清内容，且不会出现访问请求、令牌过期或地理位置 restriction。如果访问受阻，请让所有者安排权限后再进行审核。
- 在 Partner Center 中检查该产品的可用性、定价、先决条件、支持的语言、列表文案、法律链接、支持信息和媒体内容。附加已验证的包，并在相应字段中提供供审核人员使用的私密步骤、访问权限和演示 URL。提交前运行验证并解决所有不一致之处。
- 与 security 所有者一起检查 Publisher Attestation。对照已部署的服务，核实数据流、保留期限、子处理者及 security 的回答。对于现有列表，请先完成该检查再更新。对于首次发布，请在应用于 Store 中可用后安排检查。

发布前请重新检查[Microsoft Teams Store 验证指南](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/deploy-and-publish/appsource/prepare/teams-store-validation-guidelines)。
