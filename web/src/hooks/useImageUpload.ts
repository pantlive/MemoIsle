import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import {
  createImageMemo,
  getMemo,
  listMemos,
  trashMemo,
  uploadMemoImage,
} from "../api";
import {
  imageFileTitle,
  imageMimeFromFile,
  isImageFile,
} from "../imageFiles";
import {
  cancelImageUploadTask,
  createImageUploadRecord,
  ImageUploadError,
  runImageUploadTask,
  type ImageUploadRecord,
  type ImageUploadStage,
  type ImageUploadStatus,
} from "../imageUploadQueue";
import { describeError } from "../memoListHelpers";
import type { Memo } from "../types";
import type { ActiveView } from "../workspaceViews";
import { t } from "../i18n";
import { useI18n } from "../I18nProvider";

export interface ImageUploadTask {
  id: string;
  name: string;
  status: ImageUploadStatus;
  stage: ImageUploadStage;
  memoId?: string;
  version?: number;
  retryable: boolean;
  /** 失败原因，不含阶段前缀。 */
  error?: string;
  /** 取消时清理空条目失败的原因。 */
  cancelError?: string;
  /** 自动压缩提示（原大小 → 新大小、尺寸/格式变化）。 */
  note?: string;
}

/** 创建响应丢失后按 client_id 找回图片条目；新建条目排在前面，最多翻 5 页。 */
async function findImageMemoByClientId(clientId: string): Promise<Memo | null> {
  const limit = 200;
  for (let offset = 0; offset < limit * 5; offset += limit) {
    const page = await listMemos({ type: "image", sort: "created_desc", limit, offset });
    const found = page.items.find((memo) => memo.client_id === clientId);
    if (found) return found;
    if (offset + limit >= page.total_count) break;
  }
  return null;
}

export function imageUploadErrorText(task: ImageUploadTask): string {
  if (task.cancelError) {
    return t("清理空条目失败：{reason}", { reason: task.cancelError });
  }
  const reason = task.error ?? t("上传失败");
  if (task.stage === "create") return t("创建收藏失败：{reason}", { reason });
  if (task.stage === "upload") return t("图片上传失败：{reason}", { reason });
  return reason;
}

export function useImageUpload(options: {
  activeType: ActiveView;
  activeTypeRef: MutableRefObject<ActiveView>;
  setMemos: Dispatch<SetStateAction<Memo[]>>;
  setMessage: Dispatch<SetStateAction<string>>;
  loadCurrentMemos: (showLoading?: boolean) => Promise<void>;
  refreshMemoCounts: () => Promise<void>;
}) {
  const { t } = useI18n();
  const {
    activeType,
    activeTypeRef,
    setMemos,
    setMessage,
    loadCurrentMemos,
    refreshMemoCounts,
  } = options;
  const [imageUploadTasks, setImageUploadTasks] = useState<ImageUploadTask[]>([]);
  const [imageDragActive, setImageDragActive] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const imageUploadChainRef = useRef<Promise<void>>(Promise.resolve());
  // 保存文件与最新的 memoId、version；排队中的异步回调从这里读，避免闭包里的旧状态。
  const imageUploadRecordsRef = useRef(new Map<string, ImageUploadRecord>());
  const retryableImageTaskIds = imageUploadTasks
    .filter((task) => task.status === "error" && task.retryable)
    .map((task) => task.id);
  const finishedImageTaskIds = imageUploadTasks
    .filter((task) => task.status === "done" || task.status === "cancelled")
    .map((task) => task.id);

  const syncImageUploadTask = (
    record: ImageUploadRecord,
    changes: Partial<ImageUploadTask> = {},
  ): void => {
    const snapshot = {
      status: record.status,
      stage: record.stage,
      memoId: record.memoId,
      version: record.version,
      retryable: record.retryable,
    };
    setImageUploadTasks((current) =>
      current.map((task) =>
        task.id === record.taskId ? { ...task, ...snapshot, ...changes } : task),
    );
  };

  const removeImageUploadTasks = (taskIds: string[]): void => {
    const removed = new Set(taskIds);
    for (const taskId of removed) {
      imageUploadRecordsRef.current.delete(taskId);
    }
    setImageUploadTasks((current) => current.filter((task) => !removed.has(task.id)));
  };

  const prepareImageUpload = async (file: File) => {
    const declaredMime = imageMimeFromFile(file);
    if (!declaredMime) {
      throw new Error(t("仅支持 PNG、JPEG、WebP 或 GIF 图片"));
    }
    // 超过服务端限制（20 MB / 12000 像素 / 5000 万像素）时先压缩再上传。
    // 压缩实现按需下载：只有真的要传图时才拉这块代码。
    const { compressImageIfNeeded, describeImageCompression } =
      await import("../imageCompression");
    const prepared = await compressImageIfNeeded(file, declaredMime);
    const uploadMime = prepared.compressed ? prepared.newType : declaredMime;
    const uploadFile =
      prepared.blob.type === uploadMime
        ? prepared.blob
        : new File([prepared.blob], file.name || "image", { type: uploadMime });
    return {
      file: uploadFile,
      note: prepared.compressed ? describeImageCompression(prepared) : undefined,
    };
  };

  const describeImageUploadError = (error: unknown): string => {
    const reason = error instanceof ImageUploadError ? error.reason : error;
    // fetch 在断网、连接中断时抛 TypeError，浏览器原文看不出原因；本地预处理阶段不算网络问题。
    const local = error instanceof ImageUploadError && error.stage === "validate";
    return !local && reason instanceof TypeError
      ? t("网络连接失败，请检查网络后重试")
      : describeError(reason);
  };

  const uploadImageRecords = async (records: ImageUploadRecord[]) => {
    let doneCount = 0;
    let errorCount = 0;
    let compressedCount = 0;
    let duplicateCount = 0;
    for (const record of records) {
      // 排队期间被取消或已经处理过的任务直接跳过。
      if (record.status !== "pending") {
        continue;
      }
      record.status = "uploading";
      syncImageUploadTask(record);
      try {
        const { memo: uploaded, duplicateOf } = await runImageUploadTask(record, {
          prepareImage: prepareImageUpload,
          createImageMemo,
          uploadMemoImage,
          getMemo,
          onProgress: (current) =>
            syncImageUploadTask(current, { note: current.prepared?.note }),
        });
        record.status = "done";
        imageUploadRecordsRef.current.delete(record.taskId);
        doneCount += 1;
        if (record.prepared?.note) {
          compressedCount += 1;
        }
        if (duplicateOf) {
          duplicateCount += 1;
          syncImageUploadTask(record, { note: t("之前已收藏过相同图片，已沿用识别结果") });
        } else {
          syncImageUploadTask(record);
        }
        if (activeTypeRef.current === "image") {
          setMemos((current) => [
            uploaded,
            ...current.filter((memo) => memo.id !== uploaded.id),
          ]);
        }
      } catch (error) {
        record.status = "error";
        errorCount += 1;
        syncImageUploadTask(record, { error: describeImageUploadError(error) });
      }
    }
    if (doneCount + errorCount === 0) {
      return;
    }
    void refreshMemoCounts();
    void loadCurrentMemos(false);
    const compressedNote =
      compressedCount > 0 ? t("，其中 {compressedCount} 张已自动压缩", { compressedCount }) : "";
    const duplicateNote =
      duplicateCount > 0
        ? t("；{duplicateCount} 张与已有收藏相同，可在「图片整理」里查看重复图片", { duplicateCount })
        : "";
    setMessage(
      errorCount === 0
        ? t("已收藏 {doneCount} 张图片{compressedNote}{duplicateNote}。", { doneCount, compressedNote, duplicateNote })
        : t("已收藏 {doneCount} 张图片{compressedNote}，{errorCount} 张失败{duplicateNote}。", { doneCount, compressedNote, errorCount, duplicateNote }),
    );
  };

  // 上传与重试共用一条链，按顺序执行，避免并发创建造成列表抖动。
  const enqueueImageUploads = (records: ImageUploadRecord[]) => {
    imageUploadChainRef.current = imageUploadChainRef.current
      .then(() => uploadImageRecords(records))
      .catch(() => undefined);
  };

  const queueImageFiles = (files: File[]) => {
    const images = files.filter(isImageFile);
    if (images.length === 0) {
      if (files.length > 0) {
        setMessage(t("请选择图片文件（PNG、JPEG、WebP 或 GIF）。"));
      }
      return;
    }
    if (images.length < files.length) {
      setMessage(t("已忽略不是图片的文件。"));
    }
    const records = images.map((file) => createImageUploadRecord(file, imageFileTitle(file)));
    for (const record of records) {
      imageUploadRecordsRef.current.set(record.taskId, record);
    }
    setImageUploadTasks((current) => [
      ...records.map((record) => ({
        id: record.taskId,
        name: record.title,
        status: record.status,
        stage: record.stage,
        retryable: record.retryable,
      })),
      ...current,
    ]);
    enqueueImageUploads(records);
  };

  const retryImageUploadTasks = (taskIds: string[]) => {
    const records = taskIds
      .map((taskId) => imageUploadRecordsRef.current.get(taskId))
      .filter((record): record is ImageUploadRecord =>
        record?.status === "error" && record.retryable);
    if (records.length === 0) {
      return;
    }
    // 同步改状态，连续点击时第二次会被上面的过滤挡掉。
    for (const record of records) {
      record.status = "pending";
      syncImageUploadTask(record, { error: undefined, cancelError: undefined });
    }
    enqueueImageUploads(records);
  };

  const handleCancelImageUpload = async (taskId: string) => {
    const record = imageUploadRecordsRef.current.get(taskId);
    if (!record || (record.status !== "pending" && record.status !== "error")) {
      return;
    }
    // 排队中的任务留在列表里标记已取消；失败任务清理完直接移除。
    const queued = record.status === "pending";
    const finishCancel = () => {
      if (!queued) {
        removeImageUploadTasks([taskId]);
        return;
      }
      record.status = "cancelled";
      syncImageUploadTask(record);
      imageUploadRecordsRef.current.delete(taskId);
    };
    if (!record.memoId && !record.createUncertain) {
      finishCancel();
      return;
    }
    record.status = "cancelling";
    syncImageUploadTask(record, { cancelError: undefined });
    try {
      const uploaded = await cancelImageUploadTask(record, {
        getMemo,
        trashMemo,
        findMemoByClientId: findImageMemoByClientId,
      });
      if (uploaded) {
        record.status = "done";
        imageUploadRecordsRef.current.delete(taskId);
        syncImageUploadTask(record, { note: t("图片已经上传成功，收藏已保留。") });
      } else {
        finishCancel();
      }
      void refreshMemoCounts();
      void loadCurrentMemos(false);
    } catch (error) {
      record.status = "error";
      syncImageUploadTask(record, { cancelError: describeImageUploadError(error) });
    }
  };

  useEffect(() => {
    if (activeType !== "image") {
      return;
    }
    const handlePaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const files = Array.from(event.clipboardData?.items ?? [])
        .filter((item) => item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
      if (files.length === 0) {
        return;
      }
      event.preventDefault();
      queueImageFiles(files);
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [activeType]);

  return {
    imageUploadTasks,
    imageDragActive,
    setImageDragActive,
    imageInputRef,
    retryableImageTaskIds,
    finishedImageTaskIds,
    queueImageFiles,
    retryImageUploadTasks,
    removeImageUploadTasks,
    handleCancelImageUpload,
  };
}
