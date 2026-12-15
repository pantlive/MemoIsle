import "./styles/sync-storage.css";
import { useEffect, useState } from "react";

import { getBackupStatus, runBackupNow, runRestoreDrill, verifyLatestBackup } from "./api";
import { useI18n } from "./I18nProvider";
import Icon from "./Icon";
import { t as translate } from "./i18n";
import { formatStorageBytes } from "./StoragePanel";
import type { BackupAlertCode, BackupStatus } from "./types";

export function backupAlertText(code: BackupAlertCode): string {
  switch (code) {
    case "not_configured": return translate("服务端未配置备份目录（MEMOISLE_BACKUP_DIRECTORY）");
    case "never_backed_up": return translate("还没有成功的备份");
    case "stale": return translate("最近一次成功备份已超过两个备份周期");
    case "verify_failed": return translate("最近一份备份校验未通过");
    case "backup_failed": return translate("最近一次备份失败");
    case "drill_failed": return translate("最近一次恢复演练失败");
    default: return code;
  }
}

function formatTime(value: string | null | undefined): string {
  if (!value) return translate("暂无");
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

/**
 * 管理员备份状态：最近一次备份时间、大小、完整性校验与恢复演练结果。
 * 服务端只返回时间、大小与结论，不含密钥内容、路径或任何账号数据。
 */
export default function AdminBackupPanel({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [busy, setBusy] = useState<"" | "run" | "verify" | "drill">("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void getBackupStatus()
      .then((loaded) => { if (!cancelled) setStatus(loaded); })
      .catch((loadError: unknown) => {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : t("读取备份状态失败"));
      });
    return () => { cancelled = true; };
  }, [t]);
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [busy, onClose]);

  const act = async (kind: "run" | "verify" | "drill") => {
    setBusy(kind); setError("");
    try {
      const action = kind === "run" ? runBackupNow : kind === "verify" ? verifyLatestBackup : runRestoreDrill;
      setStatus(await action());
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : t("操作失败"));
      void getBackupStatus().then(setStatus).catch(() => undefined);
    } finally {
      setBusy("");
    }
  };

  const last = status?.last_backup ?? null;
  const drill = status?.last_drill ?? null;
  return <div className="dialog-backdrop" role="presentation">
    <section className="admin-backup-panel dialog-shell" role="dialog" aria-modal="true" aria-labelledby="admin-backup-title">
      <div className="dialog-header">
        <div>
          <span className="type-label"><Icon name="vault" size={16} />{t("管理员")}</span>
          <h2 id="admin-backup-title">{t("备份状态")}</h2>
        </div>
        <button type="button" className="icon-button" aria-label={t("关闭备份状态")} onClick={onClose} disabled={Boolean(busy)}>
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="dialog-body">
        {!status && !error && <p role="status">{t("正在读取…")}</p>}
        {status && <>
          {status.alerts.length > 0 && <ul className="backup-alerts" role="alert">
            {status.alerts.map((alert) => <li key={alert.code} className={`backup-alert-${alert.level}`}>{backupAlertText(alert.code)}</li>)}
          </ul>}
          <dl className="storage-summary">
            <div><dt>{t("自动备份")}</dt><dd>{status.interval_hours > 0
              ? t("每 {hours} 小时，保留 {keep} 份", { hours: status.interval_hours, keep: status.keep })
              : t("未开启")}</dd></div>
            <div><dt>{t("现有备份")}</dt><dd>{t("{count} 份", { count: status.backup_count })}</dd></div>
            <div><dt>{t("最近一次备份")}</dt><dd>{formatTime(last?.created_at)}</dd></div>
            <div><dt>{t("备份大小")}</dt><dd>{last ? t("{size}（{count} 个文件）", { size: formatStorageBytes(last.size_bytes), count: last.file_count ?? 0 }) : t("暂无")}</dd></div>
            <div><dt>{t("完整性校验")}</dt><dd>{last?.verified === true
              ? t("通过（{time}）", { time: formatTime(last.verified_at) })
              : last?.verified === false
                ? t("未通过：{reason}", { reason: last.verify_error ?? "" })
                : t("暂无")}</dd></div>
            <div><dt>{t("恢复演练")}</dt><dd>{drill
              ? drill.ok
                ? t("通过（{time}，{count} 条收藏）", { time: formatTime(drill.at), count: drill.memo_count ?? 0 })
                : t("失败（{time}）：{reason}", { time: formatTime(drill.at), reason: drill.message ?? "" })
              : t("暂无")}</dd></div>
            {status.last_failure && <div><dt>{t("最近失败")}</dt><dd>{formatTime(status.last_failure.at)} · {status.last_failure.message}</dd></div>}
          </dl>
          {last?.missing_keys && last.missing_keys.length > 0 && <p className="storage-warning">
            {t("备份里缺少 {count} 个密钥文件（可能用环境变量配置），请另外妥善保存密钥。", { count: last.missing_keys.length })}
          </p>}
        </>}
      </div>
      <div className="dialog-actions">
        <button type="button" disabled={Boolean(busy) || !status?.configured} onClick={() => void act("run")}>
          {busy === "run" ? t("正在备份…") : t("立即备份")}
        </button>
        <button type="button" className="ghost" disabled={Boolean(busy) || !status?.backup_count} onClick={() => void act("verify")}>
          {busy === "verify" ? t("正在校验…") : t("重新校验")}
        </button>
        <button type="button" className="ghost" disabled={Boolean(busy) || !status?.backup_count} onClick={() => void act("drill")}>
          {busy === "drill" ? t("正在演练…") : t("恢复演练")}
        </button>
      </div>
      {error && <div className="dialog-error" role="alert">{error}</div>}
    </section>
  </div>;
}
