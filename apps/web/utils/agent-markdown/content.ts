import {
  formatPrice,
  getExtraAccountPrice,
  INCLUDED_EMAIL_ACCOUNTS_PER_PERSON,
  tiers,
} from "@/app/(app)/premium/config";

const DOCS_ORIGIN = "https://docs.getinboxzero.com";
const GITHUB_URL = "https://github.com/elie222/inbox-zero";

interface AgentContentBranding {
  brandName: string;
  supportEmail: string;
}

export function getHomepageMarkdown(
  origin: string,
  branding: AgentContentBranding,
): string {
  const base = normalizeOrigin(origin);

  return `# ${branding.brandName}

${branding.brandName} 是一款面向 Gmail 和 Outlook 的开源 AI 邮件助手。它通过 AI 标签和规则整理你的收件箱，以你的语气撰写回复草稿，拦截冷邮件，批量退订新闻邮件，呈现邮件分析，并可在 Slack 或 Telegram 中使用，帮助你更快达到收件箱清零。

## 产品

- [网站](${base}/)：产品概览和注册。
- [定价](${base}/pricing)：套餐、账单和功能。
- [文档](${DOCS_ORIGIN}/)：产品指南和开发者文档。
- [代理资源](${base}/llms.txt)：设置、认证和可用接口。
- [站点地图](${base}/sitemap.xml)：用于发现的公开页面。
- [GitHub](${GITHUB_URL})：源代码和自托管。
${branding.supportEmail ? `- 支持：${branding.supportEmail}\n` : ""}
## 何时使用

使用 ${branding.brandName} 自动化收件箱分诊、撰写回复草稿、清理邮件，或通过聊天管理邮件。

## 开始使用

1. 在 ${base}/login 使用 Google 或 Microsoft 登录，并连接你的邮箱。
2. 按照[入门指南](${DOCS_ORIGIN}/essentials/getting-started)操作。
3. 若要连接代理，请按照[连接 MCP](${DOCS_ORIGIN}/essentials/mcp)操作，并查看[代理资源](${base}/llms.txt)了解此部署可用的接口。

${getPricingMarkdown(origin, branding)}
`;
}

export function getPricingMarkdown(
  origin: string,
  branding: AgentContentBranding,
): string {
  const base = normalizeOrigin(origin);

  return `## ${branding.brandName} 定价

每个套餐都包含邮件应用（网页版、桌面版和 iPhone 版）以及 AI 功能，并提供 7 天免费试用。可随时取消。

${tiers
  .map(
    (tier) => `### ${tier.name}

${tier.description}

- 按月：每位用户每月 $${tier.price.monthly} USD，按月计费。
- 按年：每位用户每月 ${formatPrice(tier.price.annually)} USD，按年计费（每位用户每年 ${formatPrice(tier.price.annually * 12)} USD）。
- 每位用户包含 ${INCLUDED_EMAIL_ACCOUNTS_PER_PERSON} 个邮箱账号。按月计费时，每个额外账号每月 ${formatPrice(getExtraAccountPrice(tier.price.monthly))} USD；按年计费时，每月 ${formatPrice(getExtraAccountPrice(tier.price.annually))} USD。每位团队成员作为单独用户计费。
${tier.features.map((feature) => `- ${feature.text}`).join("\n")}`,
  )
  .join("\n\n")}

### 企业版

联系销售获取 SSO、SCIM、本地部署和专属客户经理。企业版定价为定制价格。

- [定价页面](${base}/pricing)
- [产品主页](${base}/)
- [联系销售](https://www.getinboxzero.com/sales)
- [代理资源](${base}/llms.txt)
- [文档](${DOCS_ORIGIN}/)
${branding.supportEmail ? `- 支持：${branding.supportEmail}\n` : ""}`;
}

export function getLlmsTxt(
  origin: string,
  branding: AgentContentBranding,
  capabilities: {
    externalApiEnabled: boolean;
    mcpServer: { mailboxTools: boolean; send: boolean } | null;
  },
): string {
  const base = normalizeOrigin(origin);

  return `# ${branding.brandName}

> 面向 Gmail 和 Outlook 的开源 AI 邮件助手。整理邮件、以你的写作风格撰写回复草稿、自动化收件箱规则、拦截冷邮件、批量退订新闻邮件，并查看邮件分析。提供托管产品或自托管应用。

## 何时使用

使用 ${branding.brandName} 进行自然语言规则的收件箱分诊、以用户语气撰写回复草稿、清理新闻邮件、拦截冷邮件、分析邮件量和响应时间、结合日历撰写草稿和提供会议上下文，或通过 Slack 或 Telegram 管理邮件。它可与 Gmail 和 Outlook 配合使用。

大多数用户更适合托管产品。需要数据驻留或私有基础设施时可自托管。通过 MCP 连接助手；启用后，脚本和 HTTP 客户端可使用公共 HTTP API。

## 产品与设置

- [产品概览](${base}/)：功能和注册。
- [定价](${base}/pricing)：套餐、计费周期和功能。
- [入门指南](${DOCS_ORIGIN}/essentials/getting-started)：连接邮箱并配置邮件自动化。
- [文档](${DOCS_ORIGIN}/)：产品指南和集成参考。
- [自托管](${DOCS_ORIGIN}/hosting/self-hosting)：在你自己的基础设施上部署。

## 代理和开发者接口

${capabilities.mcpServer ? `- [邮箱 MCP 服务器](${base}/mcp)：${describeMcpServer(capabilities.mcpServer)}\n` : ""}- [连接 MCP](${DOCS_ORIGIN}/essentials/mcp)：连接助手，并通过 Google 或 Microsoft 登录授权邮箱访问。
- [MCP 参考](${DOCS_ORIGIN}/api-reference/mcp)：OAuth 发现、S256 PKCE、范围和自托管配置。
${capabilities.externalApiEnabled ? `- [OpenAPI 架构](${base}/openapi.json)：用于统计、规则和发件人退订的机器可读公共 HTTP API 契约。\n` : ""}- [API 认证和快速入门](${DOCS_ORIGIN}/api-reference/introduction)：在设置中创建账号范围的 API 密钥，并使用 API-Key 标头及所需范围。
- [文档索引](${DOCS_ORIGIN}/llms.txt)：供代理使用的其他文档页面；文档搜索与邮箱访问相互独立。
- [主页](${base}/)：也可通过 Accept: text/markdown 请求标头以 Markdown 获取。
- [站点地图](${base}/sitemap.xml)：用于发现的公开页面。

## 源代码与支持

- [GitHub](${GITHUB_URL})：源代码和问题跟踪器。
${branding.supportEmail ? `- [支持](mailto:${branding.supportEmail})：产品帮助。\n` : ""}`;
}

export function markdownResponse(
  body: string,
  init?: { status?: number },
): Response {
  return new Response(body, {
    status: init?.status ?? 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      Vary: "Accept",
      "Cache-Control": "public, max-age=0, must-revalidate",
    },
  });
}

export function getMarkdownForPath(
  pathname: string,
  origin: string,
  branding: AgentContentBranding,
): string | null {
  const path =
    pathname.endsWith("/") && pathname !== "/"
      ? pathname.slice(0, -1)
      : pathname;

  if (path === "/" || path === "") {
    return getHomepageMarkdown(origin, branding);
  }
  if (path === "/pricing") return getPricingMarkdown(origin, branding);
  return null;
}

function normalizeOrigin(origin: string): string {
  return origin.replace(/\/$/, "");
}

function describeMcpServer({
  mailboxTools,
  send,
}: {
  mailboxTools: boolean;
  send: boolean;
}) {
  if (!mailboxTools)
    return "Streamable HTTP with OAuth; manage rules and read statistics.";
  const sending = send
    ? "Standard access does not send mail; sending requires separate per-app approval of the mcp:send scope."
    : "Sending mail is not available.";
  return `Streamable HTTP with OAuth; search and read mail, create drafts, manage rules, and read statistics. ${sending}`;
}
