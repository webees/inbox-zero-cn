# 拆分收件箱 REST API

基础路径：`/api/mail/v1/accounts/{accountId}/splits`。

These installed-client routes use the same `withEmailProvider` middleware as
other account-scoped mail v1 routes. Send the normal authenticated session or
bearer credentials and the `X-Email-Account-ID` header. The header account must
belong to the authenticated user and match `{accountId}`. The path alone does
not authorize access.

| 方法 | 路径后缀 | JSON 请求 |
| --- | --- | --- |
| POST | （基础路径） | `{ "name": "Unread", "filters": [{ "kind": "UNREAD", "value": null }], "matchAll": true }`或`{ "presetId": "Receipts" }` |
| PATCH | `/{splitId}` | `{ "name": "Receipts", "filters": [{ "kind": "LABEL", "value": "provider-label-id" }], "matchAll": true }` |
| DELETE | `/{splitId}` | 无请求体 |
| POST | `/reorder` | `{ "ids": ["split-2", "split-1"] }` |
| GET | `/presets` | 无请求体 |

每次成功的 mutation 都会返回 HTTP 200，
带有`{ "protocolVersion": 1, "requestId": "...", "splits": [...] }`。
每个拆分都有`{ id, name, order, matchAll, filters: [{ kind, value }] }`，
与来自`splits`的`/api/mail/settings`数组完全一致，包括风靡全球的
面向旧版 accounts 的“全部”标签页。使用返回的数组替换本地设置。
现有设置中 endpoint 的响应保持不变。

Create and update use the existing web action schemas in
`apps/web/utils/actions/mail-split.validation.ts`. PATCH replaces the name and
entire filter list; it is not a partial field patch. Its ID comes from the path,
not the body. `matchAll` defaults to true on both create and update. Names are
trimmed and must contain 1–60 characters. There are at most 25 filters per split
and 14 persisted splits per account. Filter kinds are `LABEL`, `CATEGORY`,
`FROM`, `TO` (a recipient address or `@domain` in To or Cc), `UNREAD`,
`STARRED`, and `OLDER_THAN`; value requirements and allowed age values follow
`split-filters.ts` and `split-query.ts`. Multiple distinct senders, multiple
distinct recipients, or both Outlook inbox sections require `matchAll: false`. As on web, the action
schemas allow an empty filter list; such a split cannot later be deleted.

DELETE 使用 Web 操作中按账号范围进行的删除和锁定。无筛选条件的分区（包括
“全部”）会被拒绝，并返回 `Split not found or cannot be removed`。未知 ID
和属于其他账号的 ID 也会收到同样的错误。重新排序接受 1–14 个唯一且非空的
ID。它只会重排该账号已选中的位置，未包含的分区保持原位置；未知或外部 ID
会像在 Web 操作中一样被忽略。重排“全部”的位置时请包含持久化的“全部”ID；
合成的 `all` ID 不会持久化。

## 预设

GET `/presets` 返回
`{ "protocolVersion": 1, "requestId": "...", "presets": [...] }`。
每个预设包含：

```json
{
  "presetId": "Receipts",
  "name": "Receipts",
  "description": "Payments, payouts and invoices.",
  "category": "General",
  "matchAll": true,
  "filters": [{ "kind": "LABEL", "value": "account-label-id" }],
  "createsSystemType": null,
  "added": true,
  "splitId": "existing-split-id"
}
```

`presetId` 是目录条目的名称；请使用 GET 返回的精确值。使用 `presetId` 的
POST 会重新解析当前账号的标签，而不是信任客户端提供的标签 ID。普通预设使用
与 Web 操作相同的创建操作，包括重名和分区数量上限错误。

可用性遵循 Web 端的“从库中添加”：用户标签会排序并按名称不区分大小写匹配
（包括隐藏标签），Gmail 的“重要”标签会显式添加，Microsoft 则隐藏“已加星标”。
缺少标签的预设会被隐藏，选择启用的系统规则预设除外。当前目录中没有原生分类
条件。共享的 Web 匹配器只有在普通预设的名称、连接方式和无序筛选条件均与
现有分区匹配时，才会将其标记为已添加。系统规则预设按不区分大小写的分区名称
匹配。未添加时 `splitId` 为 null。

OTP 具有 `createsSystemType: "OTP"`，在其标签存在之前可能有 `filters: []`。
POST `{ "presetId": "OTP" }` 会调用与
`toggleRuleAction`相同的共享切换函数，
启用或创建该账号的 OTP 规则及其默认分区。它不会单独创建自定义分区，也不会
调用 LLM。现有 Web 端的切换语义保持不变，包括尽力而为的默认分区设置；因此
如果该设置失败或达到分区数量上限，成功的切换可能不会返回新分区。请检查返回
的分区列表。

DELETE 使用与 Web 端移除标签页相同的操作删除分区；它不会停用对应的规则。
对于现有规则，现有的
`POST /api/mobile/rules/{id}/toggle` endpoint accepts `{ "enabled": false }`
(or true). That endpoint requires the rule ID and cannot create a missing system
rule. Use create-from-preset for first-time OTP setup. Clients that also want
the rule disabled must toggle the rule separately from deleting the split.

## 错误与版本控制

发送`X-Request-ID`或`?requestId=...`以进行关联。如果省略，服务器会生成
ID。可选的`protocolVersion`在 POST/PATCH JSON 或查询中
必须为 1；不支持的版本会返回 HTTP 409，并带有`unsupported_version`。

验证错误和安全的 mutation 失败会使用邮件 v1
error envelope 返回 HTTP 400：

```json
{
  "protocolVersion": 1,
  "requestId": "...",
  "error": { "code": "invalid", "retryable": false, "retryAfterMs": null }
}
```

安全失败 mutation 还会包含`error.message`，并提供与网页操作相同的
用户安全消息。账户 path/header 不匹配以及请求体中的`accountId`字段不匹配时，会返回 HTTP 403，并使用相同的
响应包络和`code: "forbidden"`。格式错误的 JSON 视为无效。身份验证、
账户所有权、provider 初始化以及意外错误仍保留
现有的中间件响应（例如 401`{ "error": "Unauthorized", "isKnownError": true }`）；客户端必须同时处理这些响应
以及 protocol 响应包络。无需进行迁移或架构变更。
