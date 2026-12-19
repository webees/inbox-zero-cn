import { z } from "zod";

const MICROSOFT_GRAPH_PAGE_TOKEN_HOSTS = new Set([
  "graph.microsoft.com",
  "graph.microsoft.us",
  "dod-graph.microsoft.us",
  "graph.microsoft.de",
  "microsoftgraph.chinacloudapi.cn",
  "canary.graph.microsoft.com",
]);

const URL_PAGE_TOKEN_PATTERN = /^(?:[a-z][a-z\d+.-]*:)?\/\//i;
const SDK_EMBEDDED_URL_PATTERN = /https:\/\//i;

export function isAbsoluteUrlPageToken(pageToken?: string | null): boolean {
  return Boolean(
    pageToken &&
      (URL_PAGE_TOKEN_PATTERN.test(pageToken) ||
        SDK_EMBEDDED_URL_PATTERN.test(pageToken)),
  );
}

export function isAllowedMicrosoftGraphPageToken(
  pageToken?: string | null,
): boolean {
  if (!isAbsoluteUrlPageToken(pageToken)) return true;

  try {
    const url = new URL(pageToken!);

    return (
      url.protocol === "https:" &&
      MICROSOFT_GRAPH_PAGE_TOKEN_HOSTS.has(url.hostname.toLowerCase()) &&
      (!url.port || url.port === "443")
    );
  } catch {
    return false;
  }
}

// 如果 `pageToken` 是 @odata.nextLink，则返回要传给 Microsoft Graph 的 URL；
// 如果是不透明的延续令牌，则返回 `null`；如果令牌是绝对 URL
// 且指向 Graph 端点以外的位置，则抛出错误（SSRF 防护）。
export function resolveMicrosoftGraphNextLink(
  pageToken?: string | null,
): string | null {
  if (!isAllowedMicrosoftGraphPageToken(pageToken)) {
    throw new Error("Outlook 页面令牌无效");
  }
  return normalizeGraphLink(pageToken);
}

export const microsoftGraphPageTokenSchema = z
  .string()
  .nullish()
  .refine(isAllowedMicrosoftGraphPageToken, { message: "页面令牌无效" });

export const GRAPH_PAGINATION_ERROR = "Outlook 分页返回了无效或重复的页面";

// 每次枚举保留一个实例。部分搜索可能会在游标停滞时停止，
// 但完整读取必须在基于不完整结果采取行动前失败。
export class GraphPagination {
  private readonly seen = new Set<string>();
  private previousSkip = 0;

  constructor(current?: string) {
    if (current) this.next(current);
  }

  get count() {
    return this.seen.size;
  }

  next(candidate?: string): string | undefined {
    if (!candidate || !isAllowedMicrosoftGraphPageToken(candidate)) return;
    const { key, skip } = graphCursor(candidate);
    if (this.seen.has(key)) return;
    if (skip !== null) {
      if (skip < this.previousSkip) return;
      if (skip === this.previousSkip && !key.startsWith("token:")) return;
    }
    this.seen.add(key);
    if (skip !== null) this.previousSkip = skip;
    return candidate;
  }

  requireNext(candidate?: string): string | undefined {
    if (!candidate) return;
    const link = resolveMicrosoftGraphNextLink(candidate);
    if (!link || !this.next(link)) {
      throw new Error(GRAPH_PAGINATION_ERROR);
    }
    return link;
  }
}

function normalizeGraphLink(pageToken?: string | null) {
  if (pageToken?.startsWith("/v1.0/") || pageToken?.startsWith("/beta/")) {
    return `https://graph.microsoft.com${pageToken}`;
  }
  return isAbsoluteUrlPageToken(pageToken) ? pageToken! : null;
}

const MESSAGE_QUERY_OPTIONS = new Set([
  "$top",
  "$orderby",
  "$filter",
  "$search",
  "$expand",
  "$select",
]);

function graphCursor(candidate: string) {
  const link = normalizeGraphLink(candidate);
  if (!link) return { key: `opaque:${candidate}`, skip: null };
  const url = new URL(link);
  // Graph can advance the opaque token while keeping the same offset.
  const token = url.searchParams.get("$skiptoken");
  const offset = url.searchParams.get("$skip");
  if (offset !== null && Number.isFinite(Number(offset))) {
    const skip = Number(offset);
    return { key: token ? `token:${token}` : `skip:${skip}`, skip };
  }
  if (token) return { key: `token:${token}`, skip: null };
  // A message list URL with only the original query options points back to page one.
  if (
    url.pathname.endsWith("/messages") &&
    [...url.searchParams.keys()].every((key) => MESSAGE_QUERY_OPTIONS.has(key))
  ) {
    return { key: "skip:0", skip: 0 };
  }
  return { key: url.href, skip: null };
}
