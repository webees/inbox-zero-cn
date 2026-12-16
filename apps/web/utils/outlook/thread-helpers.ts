import type { OutlookClient } from "@/utils/outlook/client";
import type { Logger } from "@/utils/logger";
import { runWithBoundedConcurrency } from "@/utils/async";
import {
  encodeODataFilter,
  escapeODataString,
} from "@/utils/outlook/odata-escape";
import { GraphPagination } from "@/utils/outlook/page-token";
import { withMicrosoftGraphRetry } from "@/utils/outlook/retry";

const OUTLOOK_THREAD_WRITE_CONCURRENCY = 3;
const THREAD_MESSAGE_PAGE_SIZE = 100;
const MAX_THREAD_MESSAGE_PAGES = 50;

// Thrown when a conversation can't be listed past its first page. Callers'
// fallbacks are for Graph rejecting the conversation filter itself; running
// them here would act on part of the thread and report success.
export class OutlookThreadPaginationError extends Error {
  statusCode?: unknown;
  status?: unknown;
  code?: unknown;
  body?: unknown;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "OutlookThreadPaginationError";
    // Keep the Graph error's status and code readable by retry and
    // rate-limit handling, which inspect the thrown error directly.
    const cause = options?.cause;
    if (cause && typeof cause === "object") {
      const { statusCode, status, code, body } = cause as Record<
        string,
        unknown
      >;
      Object.assign(this, { statusCode, status, code, body });
    }
  }
}

/**
 * 列出会话中的每封邮件，可选择限制到单个文件夹。
 *
 * Graph 默认按每页 10 条结果分页返回 /me/messages，因此只读取第一页会遗漏
 * 长会话中的其余邮件。枚举会在调用方执行任何变更前完成，因为移动邮件会改变
 * 分页结果集。
 */
export async function listThreadMessages<TMessage extends { id: string }>({
  client,
  threadId,
  select,
  folderId,
  logger,
}: {
  client: OutlookClient;
  threadId: string;
  select: string;
  folderId?: string;
  logger: Logger;
}): Promise<TMessage[]> {
  const conversationFilter = `conversationId eq '${escapeODataString(threadId)}'`;
  const filter = folderId
    ? `${conversationFilter} and parentFolderId eq '${escapeODataString(folderId)}'`
    : conversationFilter;

  type MessagePage = { value: TMessage[]; "@odata.nextLink"?: string };
  let page: MessagePage = await withMicrosoftGraphRetry(
    () =>
      client
        .getClient()
        .api("/me/messages")
        .filter(encodeODataFilter(filter))
        .select(select)
        .top(THREAD_MESSAGE_PAGE_SIZE)
        .get(),
    logger,
  );

  const messages = new Map<string, TMessage>();
  const pagination = new GraphPagination();
  while (true) {
    for (const message of page.value) {
      if (message.id) messages.set(message.id, message);
    }

    const nextPageToken = page["@odata.nextLink"];
    if (!nextPageToken) break;
    page = await getNextThreadMessagePage<MessagePage>({
      client,
      nextPageToken,
      pagination,
      logger,
    });
  }

  return [...messages.values()];
}

export async function runThreadMessageMutation({
  messageIds,
  threadId,
  logger,
  messageHandler,
  failureMessage,
  continueOnError = false,
  throwIfAllFail = false,
}: {
  messageIds: string[];
  threadId: string;
  logger: Logger;
  messageHandler: (messageId: string) => Promise<unknown>;
  failureMessage: string;
  continueOnError?: boolean;
  throwIfAllFail?: boolean;
}) {
  if (messageIds.length === 0) return;

  const results = await runWithBoundedConcurrency({
    items: messageIds,
    concurrency: OUTLOOK_THREAD_WRITE_CONCURRENCY,
    run: (messageId) => messageHandler(messageId),
  });

  const failures = results.filter(
    (
      entry,
    ): entry is {
      item: string;
      result: PromiseRejectedResult;
    } => entry.result.status === "rejected",
  );

  for (const failure of failures) {
    logger.warn(failureMessage, {
      threadId,
      messageId: failure.item,
      error: failure.result.reason,
    });
  }

  const firstFailure = failures[0];
  if (!firstFailure) return;
  const reason = firstFailure.result.reason;
  const error = reason instanceof Error ? reason : new Error(String(reason));

  if (!continueOnError) {
    throw error;
  }
  if (throwIfAllFail && failures.length === messageIds.length) {
    throw error;
  }
}

/**
 * 按 conversationId 获取邮件并对每封邮件执行操作。
 * 当 OData $filter 方式失败时用作回退方案。
 */
export async function processThreadMessagesFallback({
  client,
  threadId,
  logger,
  messageHandler,
  noMessagesMessage,
  throwIfAllFail = false,
}: {
  client: OutlookClient;
  threadId: string;
  logger: Logger;
  messageHandler: (messageId: string) => Promise<unknown>;
  noMessagesMessage: string;
  throwIfAllFail?: boolean;
}) {
  const messages = await client
    .getClient()
    .api("/me/messages")
    .select("id,conversationId")
    .get();

  const threadMessages = messages.value.filter(
    (message: { conversationId: string }) =>
      message.conversationId === threadId,
  );

  if (threadMessages.length > 0) {
    await runThreadMessageMutation({
      messageIds: threadMessages.map((message: { id: string }) => message.id),
      threadId,
      logger,
      messageHandler,
      failureMessage: "在会话回退流程中处理邮件失败",
      continueOnError: true,
      throwIfAllFail,
    });
  } else {
    logger.warn(noMessagesMessage, { threadId });
  }
}

async function getNextThreadMessagePage<TPage>({
  client,
  nextPageToken,
  pagination,
  logger,
}: {
  client: OutlookClient;
  nextPageToken: string;
  pagination: GraphPagination;
  logger: Logger;
}): Promise<TPage> {
  try {
    const nextLink = pagination.requireNext(nextPageToken);
    if (!nextLink || pagination.count > MAX_THREAD_MESSAGE_PAGES) {
      throw new Error("Unable to complete Outlook thread pagination");
    }
    return await withMicrosoftGraphRetry(
      () => client.getClient().api(nextLink).get(),
      logger,
    );
  } catch (error) {
    throw new OutlookThreadPaginationError(
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  }
}
