import "./styles/sync-storage.css";
import { useCallback, useEffect, useState } from "react";

import { cleanupStorage, emptyTrash, getStorageUsage } from "./api";
import { useI18n } from "./I18nProvider";
import Icon from "./Icon";
import { t as translate } from "./i18n";
import type { StorageFileKind, StorageLargeFile, StorageUsage } from "./types";

/** 字节数换成易读的大小，0 显示为 0 B。 */
export function formatStorageBytes(bytes: number | null | undefined): string {
  const value = Math.max(0, bytes ?? 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${(value / 1024 ** 3).toFixed(2)} GB`;
}

export function storageKindLabel(kind: StorageFileKind): string {
  if (kind === "audio") return translate("录音");
  if (kind === "image") return translate("图片");
  return translate("易忘事项附件");
}

const MIN_SIZE_OPTIONS = [1, 5, 20, 50];

/**
 * 存储空间：按类型统计占用、回收站占用、重复文件可释放空间、容量预警，
 * 并按大小筛选大文件，选中后移入回收站（可恢复），再清空回收站真正释放。
 */
export default function StoragePanel({ onClose, onChanged }: { onClose: () => void; onChanged?: () => void }) {
  const { t } = useI18n();
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [minMb, setMinMb] = useState(5);
  const [kind, setKind] = useState<StorageFileKind | "">("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      setUsage(await getStorageUsage({ largeMinMb: minMb, largeKind: kind || undefined, largeLimit: 50 }));
      setSelected(new Set());
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : t("读取存储空间失败"));
    }
  }, [minMb, kind, t]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [busy, onClose]);

  const cleanable = (file: StorageLargeFile) => Boolean(file.memo_id && !file.trashed && file.version);
  const fileKey = (file: StorageLargeFile) =>
    `${file.kind}:${file.memo_id ?? ""}:${file.image_id ?? ""}:${file.attachment_id ?? ""}`;
  const chosenFiles = (usage?.large_files ?? []).filter((file) => selected.has(fileKey(file)) && cleanable(file));

  const trashSelected = async () => {
    if (busy || chosenFiles.length === 0) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const unique = new Map<string, number>();
      for (const file of chosenFiles) unique.set(file.memo_id!, file.version!);
      const result = await cleanupStorage([...unique].map(([memo_id, expected_version]) => ({ memo_id, expected_version })));
      setNotice(t("已移入回收站 {trashed} 条，跳过 {skipped} 条。清空回收站后才会真正释放空间。", {
        trashed: result.trashed.length, skipped: result.skipped.length,
      }));
      onChanged?.();
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : t("清理失败"));
    } finally {
      setBusy(false);
    }
  };

  const emptyTrashNow = async () => {
    setBusy(true); setError(""); setNotice(""); setConfirmEmpty(false);
    try {
      const result = await emptyTrash();
      setNotice(t("已永久删除回收站里的 {count} 条收藏。", { count: result.deleted_count }));
      onChanged?.();
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : t("清空回收站失败"));
    } finally {
      setBusy(false);
    }
  };

  const quota = usage?.quota;
  return <div className="dialog-backdrop" role="presentation">
    <section className="storage-panel dialog-shell" role="dialog" aria-modal="true" aria-labelledby="storage-title">
      <div className="dialog-header">
        <div>
          <span className="type-label"><Icon name="sync" size={16} />{t("存储空间")}</span>
          <h2 id="storage-title">{t("存储空间管理")}</h2>
          <p>{t("只统计当前账号上传的文件。")}</p>
        </div>
        <button type="button" className="icon-button" aria-label={t("关闭存储空间")} onClick={onClose} disabled={busy}>
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="dialog-body">
        {!usage && !error && <p role="status">{t("正在统计…")}</p>}
        {usage && <>
          {quota?.warning && <p className={`storage-warning storage-${quota.warning}`} role="alert">
            {quota.warning === "exceeded"
              ? t("已超出存储容量（{used} / {quota}），请清理大文件或回收站。", { used: formatStorageBytes(usage.total_bytes), quota: formatStorageBytes(quota.quota_bytes) })
              : t("存储空间即将用完（{used} / {quota}）。", { used: formatStorageBytes(usage.total_bytes), quota: formatStorageBytes(quota.quota_bytes) })}
          </p>}
          <dl className="storage-summary">
            <div><dt>{t("总占用")}</dt><dd>{formatStorageBytes(usage.total_bytes)}{quota?.quota_bytes ? ` / ${formatStorageBytes(quota.quota_bytes)}` : ""}</dd></div>
            {(["image", "audio", "attachment"] as const).map((key) => <div key={key}>
              <dt>{storageKindLabel(key)}</dt>
              <dd>{t("{size}（{count} 个）", { size: formatStorageBytes(usage.categories[key].bytes), count: usage.categories[key].count })}</dd>
            </div>)}
            <div><dt>{t("回收站")}</dt><dd>{t("{size}（{count} 个，保留 {days} 天）", { size: formatStorageBytes(usage.trash.bytes), count: usage.trash.count, days: usage.trash.retention_days })}</dd></div>
            <div><dt>{t("重复文件可释放")}</dt><dd>{formatStorageBytes(usage.duplicates.total_bytes)}</dd></div>
          </dl>
          {quota?.quota_bytes && quota.used_ratio !== null && <progress className="storage-meter" max={1} value={Math.min(1, quota.used_ratio)} aria-label={t("容量使用比例")} />}
          <div className="storage-actions">
            <button type="button" disabled={busy || usage.trash.count === 0} onClick={() => setConfirmEmpty(true)}>
              {t("清空回收站")}
            </button>
          </div>
          {confirmEmpty && <div className="storage-confirm" role="alertdialog" aria-label={t("确认清空回收站")}>
            <p>{t("回收站里的收藏和文件会被永久删除，无法恢复。确定清空吗？")}</p>
            <button type="button" className="danger-button" onClick={() => void emptyTrashNow()} disabled={busy}>{t("确认清空")}</button>
            <button type="button" className="ghost" onClick={() => setConfirmEmpty(false)}>{t("取消")}</button>
          </div>}
          <h3>{t("大文件")}</h3>
          <div className="storage-filters">
            <label>{t("不小于")}
              <select value={minMb} onChange={(event) => setMinMb(Number(event.target.value))} disabled={busy}>
                {MIN_SIZE_OPTIONS.map((value) => <option key={value} value={value}>{value} MB</option>)}
              </select>
            </label>
            <label>{t("类型")}
              <select value={kind} onChange={(event) => setKind(event.target.value as StorageFileKind | "")} disabled={busy}>
                <option value="">{t("全部")}</option>
                <option value="image">{storageKindLabel("image")}</option>
                <option value="audio">{storageKindLabel("audio")}</option>
                <option value="attachment">{storageKindLabel("attachment")}</option>
              </select>
            </label>
          </div>
          {usage.large_files.length === 0
            ? <p>{t("没有符合条件的大文件。")}</p>
            : <ul className="storage-file-list">
              {usage.large_files.map((file) => {
                const key = fileKey(file);
                return <li key={key}>
                  <label>
                    <input type="checkbox" disabled={busy || !cleanable(file)} checked={selected.has(key)}
                      aria-label={t("选择大文件 {title}", { title: file.title })}
                      onChange={() => setSelected((current) => {
                        const next = new Set(current);
                        if (next.has(key)) next.delete(key); else next.add(key);
                        return next;
                      })} />
                    <span className="storage-file-kind">{storageKindLabel(file.kind)}</span>
                    <span className="storage-file-title">{file.name ? `${file.title} · ${file.name}` : file.title}</span>
                    <span className="storage-file-size">{formatStorageBytes(file.size_bytes)}</span>
                    {file.trashed && <span className="storage-file-note">{t("已在回收站")}</span>}
                    {file.kind === "attachment" && <span className="storage-file-note">{t("请在易忘事项里删除")}</span>}
                  </label>
                </li>;
              })}
            </ul>}
        </>}
        {notice && <p role="status">{notice}</p>}
      </div>
      <div className="dialog-actions">
        <span>{t("已选 {size} 条", { size: chosenFiles.length })}</span>
        <button type="button" className="ghost" disabled={busy} onClick={() => void load()}>{t("刷新")}</button>
        <button type="button" className="danger-button" disabled={busy || chosenFiles.length === 0} onClick={() => void trashSelected()}>
          {t("所选移入回收站")}
        </button>
      </div>
      {error && <div className="dialog-error" role="alert">{error}</div>}
    </section>
  </div>;
}
