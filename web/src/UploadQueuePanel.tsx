import "./styles/sync-storage.css";
import { useMemo, useState } from "react";

import { useI18n } from "./I18nProvider";
import {
  applicableTaskIds,
  summarizeUploads,
  uploadKindLabel,
  uploadStatusText,
  type UploadKind,
  type UploadTask,
} from "./uploadQueue";

/**
 * 图片与录音上传任务的集中管理：失败原因、单条重试 / 取消 / 移除，
 * 以及勾选后的批量操作。只负责展示和发出操作，任务执行在调用方。
 */
export default function UploadQueuePanel({
  tasks,
  onRetry,
  onCancel,
  onRemove,
  kindFilter,
}: {
  tasks: readonly UploadTask[];
  onRetry: (ids: string[]) => void;
  onCancel: (ids: string[]) => void;
  onRemove: (ids: string[]) => void;
  /** 只显示某一类任务；不传时显示全部。 */
  kindFilter?: UploadKind;
}) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const visible = useMemo(
    () => (kindFilter ? tasks.filter((task) => task.kind === kindFilter) : tasks),
    [tasks, kindFilter],
  );
  const visibleIds = new Set(visible.map((task) => task.id));
  const chosen = new Set([...selected].filter((id) => visibleIds.has(id)));
  const summary = summarizeUploads(visible);
  if (visible.length === 0) return null;

  const retryIds = applicableTaskIds(visible, "retry", chosen.size ? chosen : undefined);
  const cancelIds = chosen.size ? applicableTaskIds(visible, "cancel", chosen) : [];
  const removeIds = applicableTaskIds(visible, "remove", chosen.size ? chosen : undefined);
  const run = (action: (ids: string[]) => void, ids: string[]) => {
    if (ids.length === 0) return;
    action(ids);
    setSelected(new Set());
  };
  const toggle = (id: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const allChosen = chosen.size === visible.length;

  return <section className="upload-queue" aria-label={t("上传任务")}>
    <div className="image-upload-toolbar upload-queue-toolbar">
      <span className="upload-queue-summary">
        {t("上传任务 {total} 个：进行中 {active} · 失败 {failed} · 已完成 {done}", {
          total: summary.total,
          active: summary.active,
          failed: summary.failed,
          done: summary.done,
        })}
      </span>
      <label className="upload-queue-select-all">
        <input
          type="checkbox"
          checked={allChosen}
          aria-label={t("全选上传任务")}
          onChange={() => setSelected(allChosen ? new Set() : new Set(visibleIds))}
        />
        {t("全选")}
      </label>
      {retryIds.length > 0 && (
        <button type="button" className="image-upload-action" onClick={() => run(onRetry, retryIds)}>
          {chosen.size
            ? t("重试所选（{count}）", { count: retryIds.length })
            : t("全部重试（{count}）", { count: retryIds.length })}
        </button>
      )}
      {cancelIds.length > 0 && (
        <button type="button" className="image-upload-action" onClick={() => run(onCancel, cancelIds)}>
          {t("取消所选（{count}）", { count: cancelIds.length })}
        </button>
      )}
      {removeIds.length > 0 && (
        <button type="button" className="image-upload-action" onClick={() => run(onRemove, removeIds)}>
          {chosen.size ? t("移除所选（{count}）", { count: removeIds.length }) : t("清除已完成")}
        </button>
      )}
    </div>
    <ul className="image-upload-list">
      {visible.map((task) => (
        <li className={`image-upload-item ${task.status}`} key={task.id}>
          <input
            type="checkbox"
            className="upload-queue-check"
            checked={chosen.has(task.id)}
            aria-label={t("选择上传任务 {name}", { name: task.name })}
            onChange={() => toggle(task.id)}
          />
          <span className={`upload-kind upload-kind-${task.kind}`}>{uploadKindLabel(task.kind)}</span>
          <span className="image-upload-name">{task.name}</span>
          <span className="image-upload-state" role={task.status === "error" ? "alert" : undefined}>
            {uploadStatusText(task)}
          </span>
          {task.restored && task.status === "error" && (
            <span className="image-upload-note">{t("上次未完成，已在本机保留")}</span>
          )}
          {task.note && <span className="image-upload-note">{task.note}</span>}
          {(task.status === "pending" || task.status === "error") && (
            <span className="image-upload-actions">
              {task.status === "error" && task.retryable && (
                <button
                  type="button"
                  className="image-upload-action"
                  aria-label={t("重试上传 {name}", { name: task.name })}
                  onClick={() => onRetry([task.id])}
                >
                  {t("重试")}
                </button>
              )}
              {task.status === "error" && !task.retryable ? (
                <button
                  type="button"
                  className="image-upload-action"
                  aria-label={t("移除上传任务 {name}", { name: task.name })}
                  onClick={() => onRemove([task.id])}
                >
                  {t("移除")}
                </button>
              ) : (
                <button
                  type="button"
                  className="image-upload-action"
                  aria-label={t("取消上传 {name}", { name: task.name })}
                  onClick={() => onCancel([task.id])}
                >
                  {t("取消")}
                </button>
              )}
            </span>
          )}
        </li>
      ))}
    </ul>
  </section>;
}
