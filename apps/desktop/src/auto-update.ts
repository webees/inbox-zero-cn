import { app, dialog, Notification, powerMonitor } from "electron";
import type { AppUpdater, UpdateInfo } from "electron-updater";
import { captureDesktopError } from "./sentry";
import { isTransientNetworkError } from "./network-errors";
import { getDesktopUpdateFeedUrl } from "./update-feed";

export const DESKTOP_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
// 邮件客户端经常会连续打开数天，因此如果等待退出，下载好的更新可能永远
// 不会应用。连续十五分钟没有键盘或鼠标输入（或屏幕已锁定）说明没有人正
// 在任务中途，而且这个时间足够短，能在大多数机器的默认休眠计时器之前触发。
// 每分钟轮询一次可让重启时机接近这个时间点，而且几乎没有性能开销。
export const DESKTOP_IDLE_INSTALL_THRESHOLD_SECONDS = 15 * 60;
export const DESKTOP_IDLE_INSTALL_CHECK_MS = 60 * 1000;

let downloadedVersion: string | null = null;
let updateEventsBound = false;
let reportDownloadProgress = false;
let downloadingVersion: string | null = null;
let lastReportedPercent: number | null = null;
let onUpdateReady: ((version: string) => void) | undefined;
let prepareToQuitWhenIdle: (() => void) | undefined;
let idleInstallTimer: ReturnType<typeof setInterval> | undefined;
let onDownloadProgress:
  | ((progress: DesktopDownloadProgress | null) => void)
  | undefined;

export type DesktopDownloadProgress = { version: string; percent: number };

export function logDesktopUpdateError(error: unknown) {
  console.error(error instanceof Error ? error.message : "桌面端更新检查失败");
  if (!isTransientNetworkError(error)) {
    captureDesktopError(error, { area: "auto-update" });
  }
}

export function resetDesktopAutoUpdateForTests() {
  downloadedVersion = null;
  updateEventsBound = false;
  reportDownloadProgress = false;
  downloadingVersion = null;
  lastReportedPercent = null;
  onUpdateReady = undefined;
  onDownloadProgress = undefined;
  prepareToQuitWhenIdle = undefined;
  clearInterval(idleInstallTimer);
  idleInstallTimer = undefined;
}

export function isDesktopUpdateReady() {
  return downloadedVersion !== null;
}

export async function startDesktopAutoUpdate(
  isPackaged = app.isPackaged,
  handlers?: {
    onUpdateReady?: (version: string) => void;
    onDownloadProgress?: (progress: DesktopDownloadProgress | null) => void;
    /** 启用后，一旦计算机空闲就安装已下载的更新。 */
    prepareToQuit?: () => void;
  },
): Promise<boolean> {
  if (!isPackaged) return false;
  prepareToQuitWhenIdle = handlers?.prepareToQuit;

  try {
    const autoUpdater = await getDesktopAutoUpdater(handlers);
    scheduleDesktopUpdateChecks(autoUpdater);
    observeDownload(await autoUpdater.checkForUpdates());
    return true;
  } catch (error) {
    logDesktopUpdateError(error);
    return false;
  }
}

export async function installDownloadedDesktopUpdate(
  prepareToQuit: () => void,
): Promise<boolean> {
  if (!downloadedVersion) return false;

  const autoUpdater = await getDesktopAutoUpdater();
  prepareToQuit();
  autoUpdater.quitAndInstall(true, true);
  return true;
}

export async function checkForDesktopUpdatesManually(
  prepareToQuit: () => void,
  {
    isPackaged = app.isPackaged,
    showsProgressInApp = () => false,
  }: { isPackaged?: boolean; showsProgressInApp?: () => boolean } = {},
): Promise<boolean> {
  if (!isPackaged) {
    await dialog.showMessageBox({
      type: "info",
      message: "开发版本中无法使用更新",
      detail: "请安装 Inbox Zero 的正式发布版本以接收更新。",
    });
    return false;
  }

  try {
    const autoUpdater = await getDesktopAutoUpdater();
    if (downloadedVersion) {
      return promptToInstallDownloadedUpdate(prepareToQuit, autoUpdater);
    }

    reportDownloadProgress = true;
    const result = await autoUpdater.checkForUpdates();
    if (!result) throw new Error("桌面端更新程序不可用");
    observeDownload(result, stopReportingDownloadProgress);

    if (downloadedVersion) {
      stopReportingDownloadProgress();
      return promptToInstallDownloadedUpdate(prepareToQuit, autoUpdater);
    }

    if (!result.isUpdateAvailable) {
      stopReportingDownloadProgress();
      await dialog.showMessageBox({
        type: "info",
        message: "已是最新版本",
        detail: `Inbox Zero ${app.getVersion()} 已是最新版本。`,
      });
      return true;
    }

    downloadingVersion = result.updateInfo.version;
    lastReportedPercent ??= 0;
    onDownloadProgress?.({
      version: downloadingVersion,
      percent: lastReportedPercent,
    });
    if (showsProgressInApp()) return true;

    await dialog.showMessageBox({
      type: "info",
      message: `正在下载 Inbox Zero ${result.updateInfo.version}`,
      detail:
        "你可以继续使用 Inbox Zero。更新就绪后，应用菜单中会出现“重启以更新”。",
    });
    return true;
  } catch (error) {
    stopReportingDownloadProgress();
    logDesktopUpdateError(error);
    await dialog.showMessageBox({
      type: "error",
      message: "无法检查更新",
      detail: "请稍后重试。",
    });
    return false;
  }
}

async function getDesktopAutoUpdater(handlers?: {
  onUpdateReady?: (version: string) => void;
  onDownloadProgress?: (progress: DesktopDownloadProgress | null) => void;
}): Promise<AppUpdater> {
  if (handlers?.onUpdateReady) onUpdateReady = handlers.onUpdateReady;
  if (handlers?.onDownloadProgress) {
    onDownloadProgress = handlers.onDownloadProgress;
  }

  const { autoUpdater } = await import("electron-updater");
  autoUpdater.setFeedURL({
    provider: "generic",
    url: getDesktopUpdateFeedUrl(),
  });
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  bindUpdateDownloaded(autoUpdater);
  return autoUpdater;
}

function bindUpdateDownloaded(autoUpdater: AppUpdater) {
  if (updateEventsBound) return;
  updateEventsBound = true;
  autoUpdater.on("download-progress", (progress: { percent: number }) => {
    if (!reportDownloadProgress) return;
    reportProgress(Math.round(progress.percent));
  });
  autoUpdater.on("update-downloaded", (info: UpdateInfo) => {
    if (downloadedVersion === info.version) return;
    downloadedVersion = info.version;
    notifyUpdateReady(info.version);
    onUpdateReady?.(info.version);
    stopReportingDownloadProgress();
    installWhenIdle();
  });
}

function installWhenIdle() {
  const prepareToQuit = prepareToQuitWhenIdle;
  if (!prepareToQuit || idleInstallTimer) return;
  idleInstallTimer = setInterval(() => {
    const state = powerMonitor.getSystemIdleState(
      DESKTOP_IDLE_INSTALL_THRESHOLD_SECONDS,
    );
    if (state !== "idle" && state !== "locked") return;
    // 继续轮询：成功安装会退出应用，而 electron-updater 会通过
    // `error` 事件报告大多数安装失败并正常返回，
    // 因此下一次空闲检查会进行重试。
    installDownloadedDesktopUpdate(prepareToQuit).catch(logDesktopUpdateError);
  }, DESKTOP_IDLE_INSTALL_CHECK_MS);
  idleInstallTimer.unref();
}

// 在检查完成前到达的事件还没有版本号；检查程序一旦知道
// 正在下载的版本，就会报告最新百分比。
function reportProgress(percent: number) {
  if (percent === lastReportedPercent) return;
  lastReportedPercent = percent;
  if (!downloadingVersion) return;
  onDownloadProgress?.({ version: downloadingVersion, percent });
}

function stopReportingDownloadProgress() {
  if (!reportDownloadProgress && lastReportedPercent === null) return;
  reportDownloadProgress = false;
  downloadingVersion = null;
  lastReportedPercent = null;
  onDownloadProgress?.(null);
}

function notifyUpdateReady(version: string) {
  try {
    if (!Notification.isSupported()) return;
    new Notification({
      title: "更新已准备好安装",
      body: `请重启 Inbox Zero 以完成更新到 ${version}。`,
    }).show();
  } catch (error) {
    logDesktopUpdateError(error);
  }
}

async function promptToInstallDownloadedUpdate(
  prepareToQuit: () => void,
  autoUpdater: AppUpdater,
) {
  const { response } = await dialog.showMessageBox({
    type: "info",
    buttons: ["重启以更新", "稍后"],
    defaultId: 0,
    cancelId: 1,
    message: "更新已准备好安装",
    detail: `Inbox Zero ${downloadedVersion} 已下载完成。请立即重启以完成更新。`,
  });
  if (response === 0) {
    prepareToQuit();
    autoUpdater.quitAndInstall(true, true);
  }
  return true;
}

function scheduleDesktopUpdateChecks(autoUpdater: AppUpdater) {
  const timer = setInterval(() => {
    autoUpdater
      .checkForUpdates()
      .then((result) => observeDownload(result))
      .catch(logDesktopUpdateError);
  }, DESKTOP_UPDATE_INTERVAL_MS);
  timer.unref();
}

function observeDownload(
  result: { downloadPromise?: Promise<unknown> | null } | null | undefined,
  onFailure?: () => void,
) {
  result?.downloadPromise?.catch((error: unknown) => {
    onFailure?.();
    logDesktopUpdateError(error);
  });
}
