import { NEXT_ACTION_NOT_FOUND_HEADER } from "next/dist/client/components/app-router-headers";
import { toast } from "sonner";
import { isSafeToReload, reloadAtNextSafeMoment } from "./safe-reload";
import { claimAutomaticReload } from "./automatic-reload";

let cancelPendingReload: (() => void) | undefined;

// A window left open across a deploy still calls the previous build's server
// action ids, which Next.js rejects with UnrecognizedActionError. Call sites
// catch that error in many different ways, so this watches the one place every
// action call passes through: the response Next.js marks as "action not found".
export function installStaleDeploymentReload() {
  const fetchBeforeInstall = window.fetch;
  window.fetch = async (...args) => {
    const response = await fetchBeforeInstall(...args);
    if (response.headers.get(NEXT_ACTION_NOT_FOUND_HEADER) === "1") {
      handleStaleDeployment();
    }
    return response;
  };
}

function handleStaleDeployment() {
  const reload = () => {
    cancelPendingReload = undefined;
    if (!claimAutomaticReload()) return false;
    window.location.reload();
    return true;
  };
  if (isSafeToReload() && claimAutomaticReload()) {
    cancelPendingReload?.();
    cancelPendingReload = undefined;
    window.location.reload();
    return;
  }
  if (!cancelPendingReload) {
    cancelPendingReload = reloadAtNextSafeMoment(reload, {
      waitForVisibilityChange: true,
    });
  }
  // 当点击触发过期的服务端操作时，可见标签页可能仍有未保存的表单或回复编辑，
  // 因此让用户自行重新加载，而不是在他们毫无准备时清空页面。
  toast.error("应用已更新。请重新加载后再试。", {
    id: "stale-action-error",
    duration: Number.POSITIVE_INFINITY,
    action: {
      label: "重新加载",
      onClick: () => window.location.reload(),
    },
  });
}
