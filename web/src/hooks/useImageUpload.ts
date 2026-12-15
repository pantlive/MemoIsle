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
  createMemo,
  getMemo,
  listMemos,
  trashMemo,
  uploadMemoAudio,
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
} from "../imageUploadQueue";
import {
  AudioUploadError,
  audioRecordFromPersisted,
  createUploadStore,
  describeUploadReason,
  persistedFromAudio,
  runAudioUploadTask,
  summarizeUploads,
  type AudioUploadRecord,
  type UploadStore,
  type UploadTask,
} from "../uploadQueue";
import { describeError } from "../memoListHelpers";
import type { Memo } from "../types";
import type { ActiveView } from "../workspaceViews";
import { t } from "../i18n";
import { useI18n } from "../I18nProvider";

/** 图片与录音共用的上传任务（见 uploadQueue.ts）；保留旧名兼容拆分后的视图类型。 */
export type ImageUploadTask = UploadTask;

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
  userId: string;
  activeType: ActiveView;
  activeTypeRef: MutableRefObject<ActiveView>;
  setMemos: Dispatch<SetStateAction<Memo[]>>;
  setMessage: Dispatch<SetStateAction<string>>;
  loadCurrentMemos: (showLoading?: boolean) => Promise<void>;
  refreshMemoCounts: () => Promise<void>;
}) {
  const { t } = useI18n();
  const {
    userId,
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
  const audioUploadRecordsRef = useRef(new Map<string, AudioUploadRecord>());
  // 失败的上传任务连同文件存在本机 IndexedDB，刷新或重新登录后可以继续。
  const uploadStoreRef = useRef<UploadStore | null>(null);
  const uploadStore = (): UploadStore => {
    uploadStoreRef.current ??= createUploadStore();
    return uploadStoreRef.current;
  };
  const uploadSummary = summarizeUploads(imageUploadTasks);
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
      audioUploadRecordsRef.current.delete(taskId);
      void uploadStore().remove(taskId);
    }
    setImageUploadTasks((current) => current.filter((task) => !removed.has(task.id)));
  };

  /** 失败的图片任务连同文件存到本机，刷新后还能继续。 */
  const persistImageFailure = (record: ImageUploadRecord, error: string): void => {
    if (!record.retryable) {
      void uploadStore().remove(record.taskId);
      return;
    }
    void uploadStore().put({
      id: record.taskId,
      userId,
      kind: "image",
      name: record.title,
      clientId: record.clientId,
      memoId: record.memoId,
      version: record.version,
      stage: record.stage,
      error,
      createUncertain: record.createUncertain,
      createdAt: new Date().toISOString(),
      blob: record.file,
      fileName: record.file.name,
    });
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
        void uploadStore().remove(record.taskId);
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
        const reason = describeImageUploadError(error);
        syncImageUploadTask(record, { error: reason });
        persistImageFailure(record, reason);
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
        kind: "image" as const,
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
      void uploadStore().remove(taskId);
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
        void uploadStore().remove(taskId);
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

  const syncAudioUploadTask = (
    record: AudioUploadRecord,
    changes: Partial<UploadTask> = {},
  ): void => {
    setImageUploadTasks((current) =>
      current.map((task) =>
        task.id === record.taskId
          ? {
            ...task,
            status: record.status,
            stage: record.stage,
            memoId: record.memoId,
            version: record.version,
            retryable: record.retryable,
            ...changes,
          }
          : task),
    );
  };

  const describeAudioUploadError = (error: unknown): string =>
    describeUploadReason(error instanceof AudioUploadError ? error.reason : error, describeError);

  const uploadAudioRecords = async (records: AudioUploadRecord[]) => {
    for (const record of records) {
      if (record.status !== "pending") continue;
      record.status = "uploading";
      syncAudioUploadTask(record);
      try {
        const uploaded = await runAudioUploadTask(record, {
          createMemo: (payload, clientId) => createMemo(payload, clientId),
          uploadMemoAudio,
          getMemo,
        });
        record.status = "done";
        audioUploadRecordsRef.current.delete(record.taskId);
        void uploadStore().remove(record.taskId);
        syncAudioUploadTask(record, { error: undefined });
        if (activeTypeRef.current === "idea") {
          setMemos((current) => [uploaded, ...current.filter((memo) => memo.id !== uploaded.id)]);
        }
        void refreshMemoCounts();
        setMessage(t("录音已补传成功。"));
      } catch (error) {
        record.status = "error";
        const reason = describeAudioUploadError(error);
        syncAudioUploadTask(record, { error: reason });
        void uploadStore().put(persistedFromAudio(record, userId, reason));
      }
    }
  };

  /** 录音保存失败：放进上传任务，文件留在本机，关掉录音面板也不会丢。 */
  const queueFailedAudio = (record: AudioUploadRecord, error: unknown) => {
    record.status = "error";
    const reason = describeAudioUploadError(error);
    audioUploadRecordsRef.current.set(record.taskId, record);
    setImageUploadTasks((current) => [
      {
        id: record.taskId,
        kind: "audio",
        name: record.name,
        status: record.status,
        stage: record.stage,
        memoId: record.memoId,
        version: record.version,
        retryable: record.retryable,
        error: reason,
      },
      ...current.filter((task) => task.id !== record.taskId),
    ]);
    void uploadStore().put(persistedFromAudio(record, userId, reason));
  };

  const retryUploadTasks = (taskIds: string[]) => {
    const imageIds = taskIds.filter((id) => imageUploadRecordsRef.current.has(id));
    retryImageUploadTasks(imageIds);
    const audioRecords = taskIds
      .map((id) => audioUploadRecordsRef.current.get(id))
      .filter((record): record is AudioUploadRecord =>
        record?.status === "error" && record.retryable);
    if (audioRecords.length === 0) return;
    for (const record of audioRecords) {
      record.status = "pending";
      syncAudioUploadTask(record, { error: undefined, cancelError: undefined });
    }
    imageUploadChainRef.current = imageUploadChainRef.current
      .then(() => uploadAudioRecords(audioRecords))
      .catch(() => undefined);
  };

  const cancelUploadTasks = (taskIds: string[]) => {
    for (const taskId of taskIds) {
      if (imageUploadRecordsRef.current.has(taskId)) {
        void handleCancelImageUpload(taskId);
        continue;
      }
      const record = audioUploadRecordsRef.current.get(taskId);
      if (!record || (record.status !== "pending" && record.status !== "error")) continue;
      // 录音任务取消只丢弃本机文件；已经建好的文字条目保留，避免丢掉转写内容。
      if (record.status === "pending") {
        record.status = "cancelled";
        syncAudioUploadTask(record);
        audioUploadRecordsRef.current.delete(taskId);
        void uploadStore().remove(taskId);
      } else {
        removeImageUploadTasks([taskId]);
      }
    }
  };

  const retryAllFailedUploads = () => {
    retryUploadTasks(
      imageUploadTasks
        .filter((task) => task.status === "error" && task.retryable)
        .map((task) => task.id),
    );
  };

  // 恢复上次会话留下的失败上传任务（只在本机保存，按账号区分）。
  useEffect(() => {
    let cancelled = false;
    void uploadStore().list(userId).then((items) => {
      if (cancelled || items.length === 0) return;
      const restored: UploadTask[] = [];
      for (const item of items) {
        if (imageUploadRecordsRef.current.has(item.id) || audioUploadRecordsRef.current.has(item.id)) {
          continue;
        }
        if (item.kind === "audio") {
          const record = audioRecordFromPersisted(item);
          audioUploadRecordsRef.current.set(record.taskId, record);
        } else {
          const file = item.blob instanceof File
            ? item.blob
            : new File([item.blob], item.fileName || item.name, { type: item.blob.type });
          imageUploadRecordsRef.current.set(item.id, {
            taskId: item.id,
            file,
            title: item.name,
            clientId: item.clientId,
            status: "error",
            stage: item.stage,
            memoId: item.memoId,
            version: item.version,
            createUncertain: item.createUncertain ?? false,
            retryable: true,
          });
        }
        restored.push({
          id: item.id,
          kind: item.kind,
          name: item.name,
          status: "error",
          stage: item.stage,
          memoId: item.memoId,
          version: item.version,
          retryable: true,
          error: item.error,
          restored: true,
        });
      }
      if (restored.length > 0) {
        setImageUploadTasks((current) => [...current, ...restored]);
      }
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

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
    prepareImageUpload,
    uploadSummary,
    queueFailedAudio,
    retryUploadTasks,
    cancelUploadTasks,
    retryAllFailedUploads,
  };
}
