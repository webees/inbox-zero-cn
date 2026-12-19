import prisma from "@/utils/prisma";
import type { Logger } from "@/utils/logger";
import { sendReconnectionEmail } from "@inboxzero/transactional-email";
import { env } from "@/env";
import {
  addUserErrorMessageWithNotification,
  ErrorType,
} from "@/utils/error-messages";
import { createUnsubscribeToken } from "@/utils/unsubscribe";
import { skipDraftCleanupForDisconnectedAccount } from "@/utils/ai/draft-cleanup";

const clearedCredentials = {
  access_token: null,
  refresh_token: null,
  expires_at: null,
};

/**
 * Cleans up invalid tokens when authentication fails permanently.
 * Used for:
 * - invalid_grant: User revoked access or tokens expired
 * - insufficientPermissions: User hasn't granted all required scopes
 * - policy_enforced: Provider policy blocks access until user changes settings
 * - mail_service_not_enabled: Gmail is disabled for this Google account
 * - mailbox_unavailable: Outlook mailbox is inactive, deleted, or on-premise
 */
export async function cleanupInvalidTokens({
  emailAccountId,
  reason,
  failedAccessToken,
  failedRefreshToken,
  logger,
}: {
  emailAccountId: string;
  failedAccessToken?: string | null;
  failedRefreshToken?: string | null;
  reason:
    | "invalid_grant"
    | "insufficient_permissions"
    | "policy_enforced"
    | "mail_service_not_enabled"
    | "mailbox_unavailable";
  logger: Logger;
}) {
  if (failedAccessToken === undefined && failedRefreshToken === undefined) {
    logger.info(
      "Skipping credential cleanup without a failed credential snapshot",
    );
    return { status: "skipped" as const };
  }
  logger.info("Cleaning up invalid tokens", { reason });

  const emailAccount = await prisma.emailAccount.findUnique({
    where: { id: emailAccountId },
    select: {
      id: true,
      email: true,
      accountId: true,
      userId: true,
      watchEmailsExpirationDate: true,
      user: {
        select: {
          email: true,
        },
      },
      account: {
        select: {
          updatedAt: true,
          disconnectedAt: true,
          access_token: true,
          refresh_token: true,
          expires_at: true,
        },
      },
    },
  });

  if (!emailAccount) {
    logger.warn("Email account not found");
    return { status: "skipped" as const };
  }

  const account = emailAccount.account;
  if (
    !account ||
    (failedAccessToken !== undefined &&
      account.access_token !== failedAccessToken) ||
    (failedRefreshToken !== undefined &&
      account.refresh_token !== failedRefreshToken)
  ) {
    logger.info("Skipping cleanup of superseded credentials");
    return { status: "skipped" as const };
  }

  if (account?.disconnectedAt) {
    const hasStaleCredentials =
      !!account.access_token || !!account.refresh_token || !!account.expires_at;

    if (hasStaleCredentials) {
      await prisma.account.updateMany({
        where: {
          id: emailAccount.accountId,
          updatedAt: account.updatedAt,
          disconnectedAt: { not: null },
        },
        data: clearedCredentials,
      });
    }

    logger.info("Account already marked as disconnected");
    return;
  }

  const disconnectedAt = new Date();
  const updated = await prisma.account.updateMany({
    where: {
      id: emailAccount.accountId,
      updatedAt: account.updatedAt,
      disconnectedAt: null,
    },
    data: { ...clearedCredentials, disconnectedAt },
  });

  if (updated.count === 0) {
    logger.info("Account changed before credential cleanup");
    return { status: "skipped" as const };
  }

  await skipDraftCleanupForDisconnectedAccount({
    emailAccountId: emailAccount.id,
    logger,
  });

  const errorMessage = getAccountActionRequiredMessage(
    emailAccount.email,
    reason,
  );
  const sentReconnectionEmail =
    reason === "invalid_grant"
      ? await sendWatchedAccountReconnectionEmail({
          emailAccountId: emailAccount.id,
          email: emailAccount.email,
          recipientEmail: emailAccount.email,
          watchEmailsExpirationDate: emailAccount.watchEmailsExpirationDate,
          logger,
        })
      : false;

  await addUserErrorMessageWithNotification({
    userId: emailAccount.userId,
    userEmail: emailAccount.email,
    emailAccountId: emailAccount.id,
    errorType: ErrorType.ACCOUNT_DISCONNECTED,
    errorMessage,
    alreadyNotified: sentReconnectionEmail,
    disconnectedAt,
    logger,
  });

  logger.info("Tokens cleared - user must re-authenticate", { reason });
}

async function sendWatchedAccountReconnectionEmail({
  emailAccountId,
  email,
  recipientEmail,
  watchEmailsExpirationDate,
  logger,
}: {
  emailAccountId: string;
  email: string;
  recipientEmail: string;
  watchEmailsExpirationDate: Date | null;
  logger: Logger;
}) {
  const isWatched =
    !!watchEmailsExpirationDate && watchEmailsExpirationDate > new Date();

  if (!isWatched) {
    logger.info("Skipping reconnection email - account not currently watched");
    return false;
  }

  try {
    const unsubscribeToken = await createUnsubscribeToken({ emailAccountId });

    await sendReconnectionEmail({
      from: env.RESEND_FROM_EMAIL,
      to: recipientEmail,
      emailProps: {
        baseUrl: env.NEXT_PUBLIC_BASE_URL,
        email,
        unsubscribeToken,
      },
    });
    logger.info("Reconnection email sent", { email, recipientEmail });
    return true;
  } catch (error) {
    logger.error("Failed to send reconnection email", {
      email,
      error,
    });
    return false;
  }
}

function getAccountActionRequiredMessage(
  email: string,
  reason:
    | "invalid_grant"
    | "insufficient_permissions"
    | "policy_enforced"
    | "mail_service_not_enabled"
    | "mailbox_unavailable",
) {
  switch (reason) {
    case "insufficient_permissions":
      return `${email} 的连接缺少所需权限。请重新连接邮箱账号并批准请求的权限，以恢复自动化。`;
    case "policy_enforced":
      return `${email} 的连接被你的 Google 账号安全策略阻止。请检查 Google 安全设置并重新连接邮箱账号，以恢复自动化。`;
    case "mail_service_not_enabled":
      return `${email} 尚未启用 Gmail。请为此邮箱账号启用 Gmail 并重新连接，以恢复自动化。`;
    case "mailbox_unavailable":
      return `无法访问 ${email} 的邮箱。它可能已停用、未获得许可，或托管在本地。请在 Microsoft 365 中修复该邮箱并重新连接，以恢复自动化。`;
    default:
      return `${email} 的连接已断开。请重新连接邮箱账号，以恢复自动化。`;
  }
}
