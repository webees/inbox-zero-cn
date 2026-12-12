import { assertCanUseDigestsIfNeeded } from "@/utils/premium/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { getStatsByPeriod } from "@/app/api/user/stats/by-period/controller";
import { getResponseTimeStats } from "@/utils/stats/response-time/controller";
import { toRuleWriteInput } from "@/app/api/v1/rules/request";
import { apiRuleSelect, serializeRule } from "@/app/api/v1/rules/serializers";
import { ruleRequestBodySchema } from "@/app/api/v1/rules/validation";
import { env } from "@/env";
import { BRAND_NAME } from "@/utils/branding";
import { createEmailProvider } from "@/utils/email/provider";
import { createScopedLogger } from "@/utils/logger";
import prisma from "@/utils/prisma";
import { createRule, deleteRule, updateRule } from "@/utils/rule/rule";
import {
  listMcpEmailAccounts,
  resolveMcpEmailAccount,
} from "@/utils/mcp/account-selection";
import { isMcpSendAvailable, type MCP_SCOPES } from "@/utils/mcp/config";
import { isMcpServerEnabledForUser } from "@/utils/mcp/access";
import {
  registerMailClient,
  getMailPermissions,
} from "@/utils/mcp/mail-client-ui";
import {
  createDraftForMcp,
  createDraftInputShape,
  createLabelForMcp,
  createLabelInputShape,
  deleteDraftForMcp,
  deleteDraftInputShape,
  getAttachmentForMcp,
  getAttachmentInputShape,
  listDraftsForMcp,
  listDraftsInputShape,
  listLabelsForMcp,
  listThreadsForMcp,
  listThreadsInputShape,
  mcpAccountSelectorShape,
  readThreadForMcp,
  readThreadInputShape,
  searchContactsForMcp,
  searchContactsInputShape,
  searchInboxForMcp,
  searchInboxInputShape,
  updateDraftForMcp,
  updateDraftInputShape,
  updateThreadsForMcp,
  updateThreadsInputShape,
} from "@/utils/mcp/email-tools";
import {
  cancelScheduledEmailForMcp,
  cancelScheduledEmailInputShape,
  commentOnThreadForMcp,
  commentOnThreadInputShape,
  listSendersForMcp,
  listSendersInputShape,
  listScheduledEmailsForMcp,
  listScheduledEmailsInputShape,
  listSnoozedThreadsForMcp,
  listThreadCommentsForMcp,
  listThreadCommentsInputShape,
  manageSenderForMcp,
  manageSenderInputShape,
  scheduleEmailForMcp,
  scheduleEmailInputShape,
  sendEmailForMcp,
  sendEmailInputShape,
  snoozeThreadsForMcp,
  snoozeThreadsInputShape,
  unsnoozeThreadsForMcp,
  unsnoozeThreadsInputShape,
} from "@/utils/mcp/workflow-tools";

const logger = createScopedLogger("mcp-server");
type ToolResultData = Record<string, unknown>;
const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
};
const ruleWriteAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
};
const destructiveAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
};
const mailboxReadAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: true,
};
const mailboxWriteAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
};

export async function handleMcpServerRequest(
  request: Request,
  session: { userId: string; scopes: string[]; clientId?: string },
) {
  const userId = session.userId;
  if (!userId) {
    return new Response(null, { status: 401 });
  }

  if (!(await isMcpServerEnabledForUser(userId))) {
    return new Response(null, { status: 403 });
  }

  const toolLogger = logger.with({
    userId,
    ...(session.clientId ? { clientId: session.clientId } : {}),
  });

  const server = new McpServer(
    { name: `${BRAND_NAME} MCP`, version: "1.0.0" },
    {
      instructions: env.MCP_MAILBOX_TOOLS_ENABLED
        ? "需要定位特定收件箱时，请使用 list_email_accounts。使用 list_threads、search_inbox 和 read_thread 浏览并搜索邮件；使用 update_threads、标签、稍后提醒和发件人工具进行整理；管理草稿时不要发送，除非用户明确确认使用 send_email 或 schedule_email。这些工具接受 emailAccountId 或 emailAddress，默认使用第一个已关联的账号。"
        : "需要定位特定收件箱时，请使用 list_email_accounts。规则和统计工具接受 emailAccountId 或 emailAddress，默认使用第一个已关联的账号。",
    },
  );

  const runTool =
    (
      name: string,
      required: (typeof MCP_SCOPES)[number],
      handler: (args: Record<string, unknown>) => Promise<ToolResultData>,
    ) =>
    async (args: Record<string, unknown>) => {
      try {
        assertMcpScope(session.scopes, required);
        const data = await handler(args);
        toolLogger.info("MCP 工具调用", {
          tool: name,
          ...emailAccountLogFields(data),
        });
        return createToolResult(data);
      } catch (error) {
        toolLogger.warn("MCP 工具调用失败", {
          tool: name,
          error: error instanceof Error ? error.message : error,
        });
        throw error;
      }
    };

  server.registerTool(
    "list_email_accounts",
    {
      title: "列出邮箱账号",
      description: "列出已关联到当前已认证用户的收件箱账号。",
      annotations: { ...readOnlyAnnotations, title: "列出邮箱账号" },
    },
    runTool("list_email_accounts", "mcp:read", async () => ({
      accounts: await listMcpEmailAccounts(userId),
      permissions: getMailPermissions(session.scopes),
    })),
  );

  if (env.MCP_MAILBOX_TOOLS_ENABLED) {
    server.registerTool(
      "search_inbox",
      {
        title: "搜索收件箱",
        description:
          "搜索一个收件箱并返回邮件元数据和摘要片段。不会返回完整邮件正文、发送邮件或更改邮件。",
        inputSchema: searchInboxInputShape,
        annotations: { ...mailboxReadAnnotations, title: "搜索收件箱" },
      },
      runTool("search_inbox", "mcp:read", async (args) =>
        searchInboxForMcp({
          userId,
          query: String(args.query),
          maxResults:
            typeof args.maxResults === "number" ? args.maxResults : undefined,
          pageToken:
            typeof args.pageToken === "string" ? args.pageToken : undefined,
          emailAccountId:
            typeof args.emailAccountId === "string"
              ? args.emailAccountId
              : undefined,
          emailAddress:
            typeof args.emailAddress === "string"
              ? args.emailAddress
              : undefined,
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "read_thread",
      {
        title: "读取会话",
        description:
          "按会话 ID 读取一个收件箱会话中的邮件。返回按邮件截断的纯文本正文。",
        inputSchema: readThreadInputShape,
        annotations: { ...mailboxReadAnnotations, title: "读取会话" },
      },
      runTool("read_thread", "mcp:read", async (args) =>
        readThreadForMcp({
          userId,
          threadId: String(args.threadId),
          maxMessages:
            typeof args.maxMessages === "number" ? args.maxMessages : undefined,
          emailAccountId:
            typeof args.emailAccountId === "string"
              ? args.emailAccountId
              : undefined,
          emailAddress:
            typeof args.emailAddress === "string"
              ? args.emailAddress
              : undefined,
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "create_draft",
      {
        title: "创建草稿",
        description:
          "创建包含收件人、主题和正文的邮箱草稿（可选 cc、bcc，以及用于将回复加入会话的 replyToMessageId）。保存草稿以供审核，不会发送邮件。",
        inputSchema: createDraftInputShape,
        annotations: { ...mailboxWriteAnnotations, title: "创建草稿" },
      },
      runTool("create_draft", "mcp:write", async (args) =>
        createDraftForMcp({
          userId,
          to: String(args.to),
          cc: typeof args.cc === "string" ? args.cc : undefined,
          bcc: typeof args.bcc === "string" ? args.bcc : undefined,
          subject: String(args.subject),
          body: String(args.body),
          replyToMessageId:
            typeof args.replyToMessageId === "string"
              ? args.replyToMessageId
              : undefined,
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "list_threads",
      {
        title: "列出会话",
        description:
          "分页列出某个系统视图（收件箱、未读、已加星标、已发送、草稿、归档、全部、垃圾邮件、回收站）中的邮件会话，或列出 list_labels 返回的提供商标签/文件夹中的会话。",
        inputSchema: listThreadsInputShape,
        annotations: { ...mailboxReadAnnotations, title: "列出会话" },
      },
      runTool("list_threads", "mcp:read", async (args) =>
        listThreadsForMcp({
          userId,
          folder:
            typeof args.folder === "string"
              ? (args.folder as Parameters<
                  typeof listThreadsForMcp
                >[0]["folder"])
              : undefined,
          labelId: typeof args.labelId === "string" ? args.labelId : undefined,
          folderId:
            typeof args.folderId === "string" ? args.folderId : undefined,
          maxResults:
            typeof args.maxResults === "number" ? args.maxResults : undefined,
          pageToken:
            typeof args.pageToken === "string" ? args.pageToken : undefined,
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "update_threads",
      {
        title: "更新会话",
        description:
          "批量整理一个或多个邮件会话：archive、unarchive、mark_read、mark_unread、star、unstar、trash、untrash、spam、not_spam，和/或从 list_labels 添加或移除标签 ID。",
        inputSchema: updateThreadsInputShape,
        annotations: {
          ...mailboxWriteAnnotations,
          destructiveHint: true,
          title: "更新会话",
        },
      },
      runTool("update_threads", "mcp:write", async (args) =>
        updateThreadsForMcp({
          userId,
          threadIds: Array.isArray(args.threadIds)
            ? args.threadIds.map(String)
            : [],
          action:
            typeof args.action === "string"
              ? (args.action as Parameters<
                  typeof updateThreadsForMcp
                >[0]["action"])
              : undefined,
          addLabelIds: Array.isArray(args.addLabelIds)
            ? args.addLabelIds.map(String)
            : undefined,
          removeLabelIds: Array.isArray(args.removeLabelIds)
            ? args.removeLabelIds.map(String)
            : undefined,
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "list_labels",
      {
        title: "列出标签",
        description: "列出某个邮箱账号的提供商标签/文件夹及文件夹数量。",
        inputSchema: mcpAccountSelectorShape,
        annotations: { ...mailboxReadAnnotations, title: "列出标签" },
      },
      runTool("list_labels", "mcp:read", async (args) =>
        listLabelsForMcp({
          userId,
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "create_label",
      {
        title: "创建标签",
        description: "在某个收件箱中创建新的提供商标签或文件夹。",
        inputSchema: createLabelInputShape,
        annotations: { ...mailboxWriteAnnotations, title: "创建标签" },
      },
      runTool("create_label", "mcp:write", async (args) =>
        createLabelForMcp({
          userId,
          name: String(args.name),
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "list_drafts",
      {
        title: "列出草稿",
        description: "列出某个邮箱账号中已保存的邮件草稿。",
        inputSchema: listDraftsInputShape,
        annotations: { ...mailboxReadAnnotations, title: "列出草稿" },
      },
      runTool("list_drafts", "mcp:read", async (args) =>
        listDraftsForMcp({
          userId,
          maxResults:
            typeof args.maxResults === "number" ? args.maxResults : undefined,
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "update_draft",
      {
        title: "更新草稿",
        description: "按 draftId 更新邮箱中已有的草稿，不发送邮件。",
        inputSchema: updateDraftInputShape,
        annotations: { ...mailboxWriteAnnotations, title: "更新草稿" },
      },
      runTool("update_draft", "mcp:write", async (args) =>
        updateDraftForMcp({
          userId,
          draftId: String(args.draftId),
          to: typeof args.to === "string" ? args.to : undefined,
          cc: typeof args.cc === "string" ? args.cc : undefined,
          bcc: typeof args.bcc === "string" ? args.bcc : undefined,
          subject: typeof args.subject === "string" ? args.subject : undefined,
          body: typeof args.body === "string" ? args.body : undefined,
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "delete_draft",
      {
        title: "删除草稿",
        description: "按 draftId 永久删除已保存的邮箱草稿。",
        inputSchema: deleteDraftInputShape,
        annotations: { ...ruleWriteAnnotations, title: "删除草稿" },
      },
      runTool("delete_draft", "mcp:write", async (args) =>
        deleteDraftForMcp({
          userId,
          draftId: String(args.draftId),
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    if (env.NEXT_PUBLIC_CONTACTS_ENABLED) {
      server.registerTool(
        "search_contacts",
        {
          title: "搜索联系人",
          description: "按姓名或邮箱地址在某个收件箱中搜索联系人。",
          inputSchema: searchContactsInputShape,
          annotations: { ...mailboxReadAnnotations, title: "搜索联系人" },
        },
        runTool("search_contacts", "mcp:read", async (args) =>
          searchContactsForMcp({
            userId,
            query: String(args.query),
            ...accountSelector(args),
            logger: toolLogger,
          }),
        ),
      );
    }

    server.registerTool(
      "get_attachment",
      {
        title: "获取附件",
        description:
          "读取 PDF 或纯文本邮件附件的文本内容（最大 5 MB）。通过 read_thread 获取 messageId 和 attachmentId。",
        inputSchema: getAttachmentInputShape,
        annotations: { ...mailboxReadAnnotations, title: "获取附件" },
      },
      runTool("get_attachment", "mcp:read", async (args) =>
        getAttachmentForMcp({
          userId,
          messageId: String(args.messageId),
          attachmentId: String(args.attachmentId),
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "list_snoozed_threads",
      {
        title: "列出已稍后提醒的会话",
        description: "列出当前已稍后提醒的会话及其恢复时间。",
        inputSchema: mcpAccountSelectorShape,
        annotations: { ...readOnlyAnnotations, title: "列出已稍后提醒的会话" },
      },
      runTool("list_snoozed_threads", "mcp:read", async (args) =>
        listSnoozedThreadsForMcp({
          userId,
          ...accountSelector(args),
        }),
      ),
    );

    server.registerTool(
      "snooze_threads",
      {
        title: "稍后提醒会话",
        description:
          "将一个或多个会话稍后提醒到未来的 ISO-8601 时间戳（在此之前归档）。",
        inputSchema: snoozeThreadsInputShape,
        annotations: { ...mailboxWriteAnnotations, title: "稍后提醒会话" },
      },
      runTool("snooze_threads", "mcp:write", async (args) =>
        snoozeThreadsForMcp({
          userId,
          threadIds: Array.isArray(args.threadIds)
            ? args.threadIds.map(String)
            : [],
          snoozedUntil: String(args.snoozedUntil),
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "unsnooze_threads",
      {
        title: "取消会话稍后提醒",
        description: "取消稍后提醒，并将已稍后提醒的会话恢复到收件箱。",
        inputSchema: unsnoozeThreadsInputShape,
        annotations: { ...mailboxWriteAnnotations, title: "取消会话稍后提醒" },
      },
      runTool("unsnooze_threads", "mcp:write", async (args) =>
        unsnoozeThreadsForMcp({
          userId,
          threadIds: Array.isArray(args.threadIds)
            ? args.threadIds.map(String)
            : [],
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "list_senders",
      {
        title: "列出发件人",
        description:
          "按邮件数量列出发件人，并显示邮件数、阅读率、退订链接和自动归档状态。可用于查找要退订、自动归档或批量归档的发件人。",
        inputSchema: listSendersInputShape,
        annotations: {
          ...mailboxReadAnnotations,
          title: "列出发件人",
        },
      },
      runTool("list_senders", "mcp:read", async (args) =>
        listSendersForMcp({
          userId,
          limit: typeof args.limit === "number" ? args.limit : undefined,
          cursor: typeof args.cursor === "string" ? args.cursor : undefined,
          search: typeof args.search === "string" ? args.search : undefined,
          orderBy:
            typeof args.orderBy === "string"
              ? (args.orderBy as Parameters<
                  typeof listSendersForMcp
                >[0]["orderBy"])
              : undefined,
          orderDirection:
            args.orderDirection === "asc" || args.orderDirection === "desc"
              ? args.orderDirection
              : undefined,
          fromDate:
            typeof args.fromDate === "number" ? args.fromDate : undefined,
          toDate: typeof args.toDate === "number" ? args.toDate : undefined,
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "manage_sender",
      {
        title: "管理发件人",
        description:
          "退订某个发件人、设置自动归档、批准该发件人，或批量归档该发件人已有的收件箱邮件。",
        inputSchema: manageSenderInputShape,
        annotations: {
          ...ruleWriteAnnotations,
          title: "管理发件人",
        },
      },
      runTool("manage_sender", "mcp:write", async (args) =>
        manageSenderForMcp({
          userId,
          senderEmail: String(args.senderEmail),
          action: String(args.action) as Parameters<
            typeof manageSenderForMcp
          >[0]["action"],
          unsubscribeLink:
            typeof args.unsubscribeLink === "string"
              ? args.unsubscribeLink
              : undefined,
          listUnsubscribeHeader:
            typeof args.listUnsubscribeHeader === "string"
              ? args.listUnsubscribeHeader
              : undefined,
          labelId: typeof args.labelId === "string" ? args.labelId : undefined,
          labelName:
            typeof args.labelName === "string" ? args.labelName : undefined,
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "list_thread_comments",
      {
        title: "列出会话评论",
        description:
          "按 conversationId 或 threadId 列出发送共享会话上的内部团队评论。",
        inputSchema: listThreadCommentsInputShape,
        annotations: { ...readOnlyAnnotations, title: "列出会话评论" },
      },
      runTool("list_thread_comments", "mcp:read", async (args) =>
        listThreadCommentsForMcp({
          userId,
          conversationId:
            typeof args.conversationId === "string"
              ? args.conversationId
              : undefined,
          threadId:
            typeof args.threadId === "string" ? args.threadId : undefined,
          limit: typeof args.limit === "number" ? args.limit : undefined,
          beforeRevision:
            typeof args.beforeRevision === "number"
              ? args.beforeRevision
              : undefined,
          ...accountSelector(args),
        }),
      ),
    );

    server.registerTool(
      "comment_on_thread",
      {
        title: "评论会话",
        description:
          "按 conversationId 或 threadId 在共享会话上发布内部团队评论。",
        inputSchema: commentOnThreadInputShape,
        annotations: {
          ...mailboxWriteAnnotations,
          title: "评论会话",
        },
      },
      runTool("comment_on_thread", "mcp:write", async (args) =>
        commentOnThreadForMcp({
          userId,
          conversationId:
            typeof args.conversationId === "string"
              ? args.conversationId
              : undefined,
          threadId:
            typeof args.threadId === "string" ? args.threadId : undefined,
          body: String(args.body),
          mentionedMemberIds: Array.isArray(args.mentionedMemberIds)
            ? args.mentionedMemberIds.map(String)
            : undefined,
          clientMutationId:
            typeof args.clientMutationId === "string"
              ? args.clientMutationId
              : undefined,
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );
  }

  if (isMcpSendAvailable()) {
    server.registerTool(
      "list_scheduled_emails",
      {
        title: "列出定时邮件",
        description:
          "列出一个收件箱账号即将发送的定时邮件（也可按特定 threadId 筛选）。",
        inputSchema: listScheduledEmailsInputShape,
        annotations: { ...readOnlyAnnotations, title: "列出定时邮件" },
      },
      runTool("list_scheduled_emails", "mcp:read", async (args) =>
        listScheduledEmailsForMcp({
          userId,
          threadId:
            typeof args.threadId === "string" ? args.threadId : undefined,
          ...accountSelector(args),
        }),
      ),
    );
    server.registerTool(
      "send_email",
      {
        title: "发送邮件",
        description:
          "使用已关联账号的 mcp:send 权限立即发送邮件。调用前请与用户确认收件人、主题和正文。传入 mutationId，并在重试时使用相同内容复用该 ID，以免重试导致重复发送。",
        inputSchema: sendEmailInputShape,
        annotations: { ...ruleWriteAnnotations, title: "发送邮件" },
      },
      runTool("send_email", "mcp:send", async (args) =>
        sendEmailForMcp({
          userId,
          to: String(args.to),
          cc: typeof args.cc === "string" ? args.cc : undefined,
          bcc: typeof args.bcc === "string" ? args.bcc : undefined,
          subject: String(args.subject),
          body: String(args.body),
          replyToMessageId:
            typeof args.replyToMessageId === "string"
              ? args.replyToMessageId
              : undefined,
          draftId: typeof args.draftId === "string" ? args.draftId : undefined,
          mutationId:
            typeof args.mutationId === "string" ? args.mutationId : undefined,
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "schedule_email",
      {
        title: "定时发送邮件",
        description:
          "安排邮件在未来某个 ISO-8601 时间戳发送（可选后续提醒）。需要 mcp:send 权限。调用前请与用户确认收件人、内容和发送时间。",
        inputSchema: scheduleEmailInputShape,
        annotations: { ...ruleWriteAnnotations, title: "定时发送邮件" },
      },
      runTool("schedule_email", "mcp:send", async (args) =>
        scheduleEmailForMcp({
          userId,
          to: String(args.to),
          cc: typeof args.cc === "string" ? args.cc : undefined,
          bcc: typeof args.bcc === "string" ? args.bcc : undefined,
          subject: String(args.subject),
          body: String(args.body),
          sendAt: String(args.sendAt),
          remindAt:
            typeof args.remindAt === "string" ? args.remindAt : undefined,
          replyToMessageId:
            typeof args.replyToMessageId === "string"
              ? args.replyToMessageId
              : undefined,
          mutationId:
            typeof args.mutationId === "string" ? args.mutationId : undefined,
          ...accountSelector(args),
          logger: toolLogger,
        }),
      ),
    );

    server.registerTool(
      "cancel_scheduled_email",
      {
        title: "取消定时邮件",
        description:
          "在定时邮件发送前按 ID 取消待发送的邮件。需要 mcp:send 权限。",
        inputSchema: cancelScheduledEmailInputShape,
        annotations: {
          ...destructiveAnnotations,
          title: "取消定时邮件",
        },
      },
      runTool("cancel_scheduled_email", "mcp:send", async (args) =>
        cancelScheduledEmailForMcp({
          userId,
          id: String(args.id),
          ...accountSelector(args),
        }),
      ),
    );
  }

  server.registerTool(
    "list_rules",
    {
      title: "列出规则",
      description: "列出一个收件箱账号的自动化规则。",
      inputSchema: mcpAccountSelectorShape,
      annotations: { ...readOnlyAnnotations, title: "列出规则" },
    },
    runTool("list_rules", "mcp:read", async (args) => {
      const emailAccount = await resolveMcpEmailAccount({
        userId,
        ...accountSelector(args),
      });
      const rules = await prisma.rule.findMany({
        where: { emailAccountId: emailAccount.id },
        select: apiRuleSelect,
        orderBy: { createdAt: "asc" },
      });

      return {
        emailAccount,
        rules: rules.map(serializeRule),
      };
    }),
  );

  server.registerTool(
    "get_rule",
    {
      title: "获取规则",
      description: "按 ID 获取一个收件箱账号的自动化规则。",
      inputSchema: {
        ...mcpAccountSelectorShape,
        id: z.string(),
      },
      annotations: { ...readOnlyAnnotations, title: "获取规则" },
    },
    runTool("get_rule", "mcp:read", async (args) => {
      const emailAccount = await resolveMcpEmailAccount({
        userId,
        ...accountSelector(args),
      });
      const rule = await prisma.rule.findFirst({
        where: { id: String(args.id), emailAccountId: emailAccount.id },
        select: apiRuleSelect,
      });

      if (!rule) {
        throw new Error("在所选邮箱账号中未找到该规则。");
      }

      return {
        emailAccount,
        rule: serializeRule(rule),
      };
    }),
  );

  server.registerTool(
    "create_rule",
    {
      title: "创建规则",
      description: "为一个收件箱账号创建自动化规则。",
      inputSchema: {
        ...mcpAccountSelectorShape,
        rule: ruleRequestBodySchema,
      },
      annotations: { ...ruleWriteAnnotations, title: "创建规则" },
    },
    runTool("create_rule", "mcp:write", async (args) => {
      const emailAccount = await resolveMcpEmailAccount({
        userId,
        ...accountSelector(args),
      });
      const ruleInput = toRuleWriteInput(
        ruleRequestBodySchema.parse(args.rule),
      );
      const scopedLogger = toolLogger.with({
        emailAccountId: emailAccount.id,
      });

      await assertCanUseDigestsIfNeeded(userId, ruleInput.actions);

      const createdRule = await createRule({
        result: {
          name: ruleInput.name,
          condition: ruleInput.condition,
          actions: ruleInput.actions,
        },
        emailAccountId: emailAccount.id,
        provider: emailAccount.provider,
        runOnThreads: ruleInput.runOnThreads,
        logger: scopedLogger,
      });

      const storedRule = await prisma.rule.findUnique({
        where: { id: createdRule.id },
        select: apiRuleSelect,
      });

      if (!storedRule) {
        throw new Error("无法加载已创建的规则。");
      }

      return {
        emailAccount,
        rule: serializeRule(storedRule),
      };
    }),
  );

  server.registerTool(
    "update_rule",
    {
      title: "更新规则",
      description: "替换一个收件箱账号的自动化规则。",
      inputSchema: {
        ...mcpAccountSelectorShape,
        id: z.string(),
        rule: ruleRequestBodySchema,
      },
      annotations: { ...ruleWriteAnnotations, title: "更新规则" },
    },
    runTool("update_rule", "mcp:write", async (args) => {
      const emailAccount = await resolveMcpEmailAccount({
        userId,
        ...accountSelector(args),
      });
      const existingRule = await prisma.rule.findFirst({
        where: { id: String(args.id), emailAccountId: emailAccount.id },
        select: { id: true, actions: { select: { type: true } } },
      });

      if (!existingRule) {
        throw new Error("在所选邮箱账号中未找到该规则。");
      }

      const ruleInput = toRuleWriteInput(
        ruleRequestBodySchema.parse(args.rule),
      );
      const scopedLogger = toolLogger.with({
        emailAccountId: emailAccount.id,
        ruleId: String(args.id),
      });

      await assertCanUseDigestsIfNeeded(
        userId,
        ruleInput.actions,
        existingRule.actions,
      );

      await updateRule({
        ruleId: String(args.id),
        result: {
          name: ruleInput.name,
          condition: ruleInput.condition,
          actions: ruleInput.actions,
        },
        emailAccountId: emailAccount.id,
        provider: emailAccount.provider,
        logger: scopedLogger,
        runOnThreads: ruleInput.runOnThreads,
      });

      const updatedRule = await prisma.rule.findFirst({
        where: { id: String(args.id), emailAccountId: emailAccount.id },
        select: apiRuleSelect,
      });

      if (!updatedRule) {
        throw new Error("无法加载已更新的规则。");
      }

      return {
        emailAccount,
        rule: serializeRule(updatedRule),
      };
    }),
  );

  server.registerTool(
    "delete_rule",
    {
      title: "删除规则",
      description: "删除一个收件箱账号的自动化规则。",
      inputSchema: {
        ...mcpAccountSelectorShape,
        id: z.string(),
      },
      annotations: { ...destructiveAnnotations, title: "删除规则" },
    },
    runTool("delete_rule", "mcp:write", async (args) => {
      const emailAccount = await resolveMcpEmailAccount({
        userId,
        ...accountSelector(args),
      });
      const existingRule = await prisma.rule.findFirst({
        where: { id: String(args.id), emailAccountId: emailAccount.id },
        select: { groupId: true },
      });

      if (!existingRule) {
        throw new Error("在所选邮箱账号中未找到该规则。");
      }

      await deleteRule({
        emailAccountId: emailAccount.id,
        ruleId: String(args.id),
        groupId: existingRule.groupId,
      });

      return {
        deleted: true,
        emailAccount,
        id: String(args.id),
      };
    }),
  );

  server.registerTool(
    "get_stats_by_period",
    {
      title: "按时间段获取统计",
      description: "获取按天、周、月或年分组的邮件统计。",
      inputSchema: {
        ...mcpAccountSelectorShape,
        period: z.enum(["day", "week", "month", "year"]).optional(),
        fromDate: z.number().int().optional(),
        toDate: z.number().int().optional(),
      },
      annotations: { ...readOnlyAnnotations, title: "按时间段获取统计" },
    },
    runTool("get_stats_by_period", "mcp:read", async (args) => {
      const emailAccount = await resolveMcpEmailAccount({
        userId,
        ...accountSelector(args),
      });
      const result = await getStatsByPeriod({
        period:
          args.period === "day" ||
          args.period === "week" ||
          args.period === "month" ||
          args.period === "year"
            ? args.period
            : "week",
        fromDate: typeof args.fromDate === "number" ? args.fromDate : undefined,
        toDate: typeof args.toDate === "number" ? args.toDate : undefined,
        emailAccountId: emailAccount.id,
      });

      return {
        emailAccount,
        ...result,
      };
    }),
  );

  server.registerTool(
    "get_response_time_stats",
    {
      title: "获取响应时间统计",
      description: "获取一个收件箱账号的响应时间分析。",
      inputSchema: {
        ...mcpAccountSelectorShape,
        fromDate: z.number().int().optional(),
        toDate: z.number().int().optional(),
      },
      annotations: { ...readOnlyAnnotations, title: "获取响应时间统计" },
    },
    runTool("get_response_time_stats", "mcp:read", async (args) => {
      const emailAccount = await resolveMcpEmailAccount({
        userId,
        ...accountSelector(args),
      });
      const scopedLogger = toolLogger.with({
        emailAccountId: emailAccount.id,
      });
      const emailProvider = await createEmailProvider({
        emailAccountId: emailAccount.id,
        provider: emailAccount.provider,
        logger: scopedLogger,
      });
      const result = await getResponseTimeStats({
        fromDate: typeof args.fromDate === "number" ? args.fromDate : undefined,
        toDate: typeof args.toDate === "number" ? args.toDate : undefined,
        emailAccountId: emailAccount.id,
        emailProvider,
        logger: scopedLogger,
      });

      return {
        emailAccount,
        ...serializeResponseTimeStats(result),
      };
    }),
  );

  registerMailClient(server, session, toolLogger);

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.connect(transport);

  return transport.handleRequest(request);
}

function createToolResult(data: ToolResultData) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function serializeResponseTimeStats(
  result: Awaited<ReturnType<typeof getResponseTimeStats>>,
) {
  return {
    ...result,
    trend: result.trend.map((entry) => ({
      ...entry,
      periodDate: entry.periodDate.toISOString(),
    })),
  };
}

function assertMcpScope(
  scopes: string[],
  required: (typeof MCP_SCOPES)[number],
) {
  if (!scopes.includes(required))
    throw new Error(`Missing required permission: ${required}`);
}

function accountSelector(args: Record<string, unknown>) {
  return {
    emailAccountId:
      typeof args.emailAccountId === "string" ? args.emailAccountId : undefined,
    emailAddress:
      typeof args.emailAddress === "string" ? args.emailAddress : undefined,
  };
}

function emailAccountLogFields(data: ToolResultData) {
  const emailAccount = data.emailAccount;
  if (
    !emailAccount ||
    typeof emailAccount !== "object" ||
    !("id" in emailAccount) ||
    typeof emailAccount.id !== "string"
  ) {
    return {};
  }
  return { emailAccountId: emailAccount.id };
}
