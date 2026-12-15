import "./styles/sync-storage.css";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useI18n } from "./I18nProvider";
import { formatLastSync, type SyncState, syncStateLabel } from "./syncStatus";
import type { UploadSummary } from "./uploadQueue";

/**
 * 顶栏的全局同步状态：同步中、已同步、待上传、失败、冲突。
 * 点开后显示最近一次成功同步时间、各项数量，以及手动同步、失败重试入口；
 * 上传任务列表作为 children 放在面板里集中管理。
 */
export default function SyncStatusIndicator({
  state,
  lastSyncedAt,
  lastError,
  uploads,
  conflicts,
  online,
  onSyncNow,
  onRetryFailed,
  onResolveConflict,
  children,
}: {
  state: SyncState;
  lastSyncedAt: Date | null;
  lastError: string | null;
  uploads: UploadSummary;
  conflicts: number;
  online: boolean;
  onSyncNow: () => void;
  onRetryFailed: () => void;
  onResolveConflict?: () => void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [, setTick] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const label = syncStateLabel(state);

  useEffect(() => {
    // 让「N 分钟前」随时间刷新。
    const timer = window.setInterval(() => setTick((value) => value + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  const badge = uploads.failed + conflicts;
  return <div className="sync-status-root" ref={rootRef}>
    <button
      type="button"
      className={`sync-status sync-state-${state}`}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={t("同步状态：{label}", { label })}
      title={t("最近同步：{time}", { time: formatLastSync(lastSyncedAt) })}
      onClick={() => setOpen((value) => !value)}
    >
      <span className="sync-dot" />
      <span className="sync-status-label">{label}</span>
      {badge > 0 && <span className="sync-status-badge" aria-hidden="true">{badge}</span>}
    </button>
    {open && <div className="sync-status-panel" role="dialog" aria-label={t("同步状态")}>
      <dl className="sync-status-facts">
        <div><dt>{t("当前状态")}</dt><dd>{label}</dd></div>
        <div><dt>{t("最近成功同步")}</dt><dd>{formatLastSync(lastSyncedAt)}</dd></div>
        <div><dt>{t("同步中")}</dt><dd>{uploads.uploading + uploads.cancelling}</dd></div>
        <div><dt>{t("待上传")}</dt><dd>{uploads.pending}</dd></div>
        <div><dt>{t("失败")}</dt><dd>{uploads.failed}</dd></div>
        <div><dt>{t("冲突")}</dt><dd>{conflicts}</dd></div>
      </dl>
      {!online && <p className="sync-status-error" role="alert">{t("网络已断开，恢复后会自动刷新。")}</p>}
      {lastError && <p className="sync-status-error" role="alert">{lastError}</p>}
      <div className="sync-status-actions">
        <button type="button" onClick={onSyncNow}>{t("立即同步")}</button>
        <button type="button" disabled={uploads.retryable === 0} onClick={onRetryFailed}>
          {t("重试失败（{count}）", { count: uploads.retryable })}
        </button>
        {conflicts > 0 && onResolveConflict && (
          <button type="button" className="primary" onClick={() => { setOpen(false); onResolveConflict(); }}>
            {t("处理冲突")}
          </button>
        )}
      </div>
      {children}
    </div>}
  </div>;
}
