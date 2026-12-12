import type { MailIpcSnapshotEvent } from "@inboxzero/mail-core/protocol/mail-ipc-client";
export type DesktopAuthProvider = "apple" | "google" | "microsoft";

export const DESKTOP_WEB_UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;
export type InboxZeroDesktopApi = {
  /** 告知外壳此页面已水合完成；否则外壳会重新加载页面。 */
  signalReady?: () => void;
  setUnreadCount?: (count: number) => void;
  openWindow?: (path: string) => Promise<void>;
  /**
   * 为 false 时将导航交给渲染进程。为 true 表示外壳正在加载
   * 收件箱。"current" 保留现有视图，"reused" 显示
   * 已加载的视图。
   */
  switchInbox?: (path: string) => Promise<boolean | "current" | "reused">;
  signalInboxReady?: (accountId: string) => void;
  /** 在后台加载这些收件箱，以便切换到其中一个时立即完成。 */
  warmInboxes?: (paths: string[]) => void;
  /** 请求复用的收件箱以搜索形式显示自身的另一个视图。 */
  onApplyInboxView?: (listener: (search: string) => void) => () => void;
  /**
   * 此页面的收件箱被带到前台；`requestedAt` 是 epoch 毫秒，
   * `fromAccountId` 是此前显示在屏幕上的账号收件箱。
   */
  onInboxShown?: (
    listener: (shown: {
      requestedAt?: number;
      warm?: boolean;
      fromAccountId?: string;
    }) => void,
  ) => () => void;
  onResetCombinedInbox?: (
    listener: (splitId: string | null) => void,
  ) => () => void;
  startAuth: (
    provider: DesktopAuthProvider,
    options?: { callbackPath?: string },
  ) => Promise<void>;
  supportsNoMatchingMessage?: boolean;
  mailEngine?: (payload: unknown) => Promise<unknown>;
  mailEngineSubscribe?: (input: unknown) => Promise<unknown>;
  mailEngineUnsubscribe?: (subscriptionId: string) => Promise<unknown>;
  onMailEngineSnapshot?: (
    listener: (event: MailIpcSnapshotEvent) => void,
  ) => () => void;
  onOpenSettings?: (listener: () => void) => () => void;
  onUpdateStatus?: (
    listener: (status: DesktopUpdateStatus) => void,
  ) => () => void;
  /** 应用打开本地邮箱期间为 true，包括执行任何迁移时。 */
  onMailEngineOpening?: (listener: (opening: boolean) => void) => () => void;
  installUpdate?: () => Promise<void>;
  wipeMailbox?: () => Promise<unknown>;
  getDesktopHealth?: () => Promise<DesktopHealth | null>;
};

export type DesktopUpdateStatus =
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string }
  | null;

type DesktopDurationSummary = {
  count: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
};

type DesktopMailSyncFreshness = {
  provider: "google" | "microsoft";
  connection: "ready" | "offline" | "blocked_auth";
  newestInboxMessageAgeMs: number | null;
  streams: number;
  streamsBehind: number;
  streamsPaused: number;
  oldestStreamCaughtUpAgeMs: number | null;
};

/** 自任意窗口上一次调用以来汇总的数据。 */
export type DesktopHealth = {
  version: string;
  intervalMs: number;
  mainEventLoopDelayMs: DesktopDurationSummary | null;
  engine: {
    running: boolean;
    restarts: number;
    child: {
      eventLoopDelayMs: DesktopDurationSummary | null;
      sqliteReadMs: DesktopDurationSummary | null;
      sqliteWriteMs: DesktopDurationSummary | null;
      mailCommandMs?: DesktopDurationSummary | null;
      /** Missing from older desktop builds; one entry per local account. */
      mailSync?: DesktopMailSyncFreshness[] | null;
    } | null;
  } | null;
  mailboxBytes: number;
};

declare global {
  interface Window {
    inboxZeroDesktop?: InboxZeroDesktopApi;
  }
}

export function getInboxZeroDesktopApp(): InboxZeroDesktopApi | undefined {
  if (typeof window === "undefined") return;
  return window.inboxZeroDesktop;
}

export function shouldCheckForDesktopWebUpdate({
  isDesktopApp,
  isOnline,
  isVisible,
  lastCheckedAt,
  now,
}: {
  isDesktopApp: boolean;
  isOnline: boolean;
  isVisible: boolean;
  lastCheckedAt: number | null;
  now: number;
}): boolean {
  if (!isDesktopApp || !isOnline || !isVisible) return false;
  return (
    lastCheckedAt === null ||
    now < lastCheckedAt ||
    now - lastCheckedAt >= DESKTOP_WEB_UPDATE_CHECK_INTERVAL_MS
  );
}
