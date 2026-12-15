import { t } from "./i18n";
import type { UploadSummary } from "./uploadQueue";

/**
 * Web 端的全局同步状态。网页是在线优先的：「同步」指列表刷新、编辑保存
 * 和图片 / 录音上传。优先级：冲突 > 失败 > 同步中 > 待上传 > 已同步。
 */

export type SyncState = "conflict" | "failed" | "syncing" | "pending" | "synced";

export interface SyncInputs {
  /** 正在刷新列表或保存编辑。 */
  busy: boolean;
  /** 最近一次刷新或保存失败。 */
  lastError: string | null;
  uploads: UploadSummary;
  /** 等待用户选择版本的编辑冲突数。 */
  conflicts: number;
  online: boolean;
}

export function deriveSyncState(inputs: SyncInputs): SyncState {
  if (inputs.conflicts > 0) return "conflict";
  if (inputs.uploads.failed > 0 || inputs.lastError || !inputs.online) return "failed";
  if (inputs.busy || inputs.uploads.uploading > 0 || inputs.uploads.cancelling > 0) {
    return "syncing";
  }
  if (inputs.uploads.pending > 0) return "pending";
  return "synced";
}

export function syncStateLabel(state: SyncState): string {
  switch (state) {
    case "conflict": return t("有冲突");
    case "failed": return t("同步失败");
    case "syncing": return t("同步中");
    case "pending": return t("待上传");
    default: return t("已同步");
  }
}

/** 最近一次成功同步时间：一分钟内显示「刚刚」，一小时内显示分钟数。 */
export function formatLastSync(at: Date | null, now: Date = new Date()): string {
  if (!at) return t("尚未同步");
  const seconds = Math.max(0, Math.round((now.getTime() - at.getTime()) / 1000));
  if (seconds < 60) return t("刚刚");
  if (seconds < 3600) return t("{minutes} 分钟前", { minutes: Math.floor(seconds / 60) });
  const sameDay = at.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(undefined, sameDay
    ? { hour: "2-digit", minute: "2-digit" }
    : { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(at);
}
