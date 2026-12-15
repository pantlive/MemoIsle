import "./styles/sync-storage.css";
import { useEffect, useRef, useState } from "react";

import {
  ApiError,
  appendMemoImage,
  deleteMemoImage,
  loadMemoImageItemUrl,
  reorderMemoImages,
} from "./api";
import { useI18n } from "./I18nProvider";
import { formatImageBytes } from "./imageFiles";
import type { Memo, MemoImage } from "./types";

/** 把第 index 张图片往前（-1）或往后（+1）挪一位，返回新的 ID 顺序。 */
export function movedImageOrder(images: readonly MemoImage[], index: number, delta: -1 | 1): string[] | null {
  const target = index + delta;
  if (index < 0 || index >= images.length || target < 0 || target >= images.length) return null;
  const order = images.map((image) => image.id);
  [order[index], order[target]] = [order[target], order[index]];
  return order;
}

export function sortedImages(memo: Memo): MemoImage[] {
  return [...(memo.images ?? [])].sort((left, right) => left.position - right.position);
}

function ocrLabel(status: string, t: ReturnType<typeof useI18n>["t"]): string {
  if (status === "ready") return t("已识别");
  if (status === "pending") return t("排队中");
  if (status === "processing") return t("识别中");
  if (status === "failed") return t("识别失败");
  return t("未识别");
}

/**
 * 一条图片收藏里的多张图片：缩略图、排序、设封面、追加和删除。
 * 每张图片单独识别文字；封面同步到条目的 image_* 字段，旧客户端只看封面。
 */
export default function MemoImageGallery({
  memo,
  prepareImage,
  onUpdated,
  onMessage,
}: {
  memo: Memo;
  prepareImage: (file: File) => Promise<{ file: File | Blob; note?: string }>;
  onUpdated: (memo: Memo) => void;
  onMessage: (text: string) => void;
}) {
  const { t } = useI18n();
  const images = sortedImages(memo);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const imageKey = images.map((image) => image.id).join(",");

  useEffect(() => {
    let cancelled = false;
    const created: string[] = [];
    void Promise.all(images.map(async (image) => {
      try {
        const url = await loadMemoImageItemUrl(memo.id, image.id);
        created.push(url);
        return [image.id, url] as const;
      } catch {
        return [image.id, ""] as const;
      }
    })).then((entries) => {
      if (cancelled) {
        created.forEach((url) => URL.revokeObjectURL(url));
        return;
      }
      setUrls(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
      created.forEach((url) => URL.revokeObjectURL(url));
    };
    // 只在图片集合变化时重新读取缩略图。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memo.id, imageKey]);

  const run = async (action: () => Promise<Memo>, success: string) => {
    setBusy(true);
    try {
      onUpdated(await action());
      onMessage(success);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.current) {
        onUpdated(error.current);
        onMessage(t("图片已在其他设备更新，已刷新为服务端版本，请重新操作。"));
      } else {
        onMessage(error instanceof Error ? error.message : t("操作失败"));
      }
    } finally {
      setBusy(false);
      setConfirmDelete(null);
    }
  };

  const appendFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setBusy(true);
    let current = memo;
    let added = 0;
    try {
      for (const file of files) {
        const prepared = await prepareImage(file);
        const { memo: updated } = await appendMemoImage(current.id, prepared.file, current.version);
        current = updated;
        added += 1;
        onUpdated(updated);
      }
      onMessage(t("已追加 {count} 张图片。", { count: added }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.current) onUpdated(error.current);
      onMessage(t("已追加 {count} 张，其余失败：{reason}", {
        count: added,
        reason: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      setBusy(false);
    }
  };

  return <section className="memo-image-gallery" aria-label={t("全部图片")}>
    <div className="memo-image-gallery-header">
      <strong>{t("全部图片（{count}）", { count: images.length })}</strong>
      <button type="button" disabled={busy} onClick={() => inputRef.current?.click()}>
        {busy ? t("处理中…") : t("追加图片")}
      </button>
      <input
        ref={inputRef}
        className="sr-only"
        type="file"
        accept="image/*"
        multiple
        aria-label={t("追加图片文件")}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void appendFiles(files);
        }}
      />
    </div>
    {images.length > 1 && <ol className="memo-image-gallery-list">
      {images.map((image, index) => <li key={image.id} className={image.is_cover ? "is-cover" : ""}>
        {urls[image.id]
          ? <img src={urls[image.id]} alt={t("第 {index} 张", { index: index + 1 })} />
          : <span className="memo-image-gallery-placeholder">{t("第 {index} 张", { index: index + 1 })}</span>}
        <span className="memo-image-gallery-meta">
          {image.is_cover && <span className="memo-image-cover-badge">{t("封面")}</span>}
          {formatImageBytes(image.size_bytes)} · {ocrLabel(image.ocr_status, t)}
        </span>
        <span className="memo-image-gallery-actions">
          <button type="button" disabled={busy || index === 0} aria-label={t("前移第 {index} 张", { index: index + 1 })}
            onClick={() => {
              const order = movedImageOrder(images, index, -1);
              if (order) void run(() => reorderMemoImages(memo.id, memo.version, { order }), t("已调整顺序。"));
            }}>↑</button>
          <button type="button" disabled={busy || index === images.length - 1} aria-label={t("后移第 {index} 张", { index: index + 1 })}
            onClick={() => {
              const order = movedImageOrder(images, index, 1);
              if (order) void run(() => reorderMemoImages(memo.id, memo.version, { order }), t("已调整顺序。"));
            }}>↓</button>
          {!image.is_cover && <button type="button" disabled={busy}
            onClick={() => void run(() => reorderMemoImages(memo.id, memo.version, { coverId: image.id }), t("已设为封面。"))}>
            {t("设为封面")}
          </button>}
          {confirmDelete === image.id
            ? <>
              <button type="button" className="danger" disabled={busy}
                onClick={() => void run(() => deleteMemoImage(memo.id, image.id, memo.version), t("已删除这张图片。"))}>
                {t("确认删除")}
              </button>
              <button type="button" disabled={busy} onClick={() => setConfirmDelete(null)}>{t("取消")}</button>
            </>
            : <button type="button" className="danger" disabled={busy} onClick={() => setConfirmDelete(image.id)}>
              {t("删除")}
            </button>}
        </span>
      </li>)}
    </ol>}
  </section>;
}
