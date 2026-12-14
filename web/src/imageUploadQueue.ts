import { ApiError, type UploadedImage } from "./api";
import type { Memo } from "./types";

/**
 * 图片上传分两步：先建条目，再传文件。这里记录每个任务走到了哪一步，
 * 让重试只补做缺的部分，不会重复建收藏。不依赖 React，API 由调用方注入。
 */

export type ImageUploadStage = "validate" | "create" | "upload";

export type ImageUploadStatus =
  | "pending"
  | "uploading"
  | "done"
  | "error"
  | "cancelling"
  | "cancelled";

export interface PreparedImage {
  /** 实际上传的字节（超限时是压缩结果）。 */
  file: File | Blob;
  /** 自动压缩说明；未压缩时为空。 */
  note?: string;
}

export interface ImageUploadRecord {
  taskId: string;
  file: File;
  title: string;
  /** 入队时生成，重试时复用；只有服务端那条记录已不可用时才更换。 */
  clientId: string;
  status: ImageUploadStatus;
  stage: ImageUploadStage;
  memoId?: string;
  version?: number;
  /** 创建请求发出后没拿到明确结果，服务端可能已经有这条空条目。 */
  createUncertain: boolean;
  /** 压缩结果缓存，重试时不重复压缩。 */
  prepared?: PreparedImage;
  retryable: boolean;
}

export interface ImageUploadDeps {
  prepareImage: (file: File) => Promise<PreparedImage>;
  createImageMemo: (title: string, body: string, clientId: string) => Promise<Memo>;
  uploadMemoImage: (
    memoId: string,
    file: File | Blob,
    expectedVersion: number,
  ) => Promise<UploadedImage>;
  getMemo: (memoId: string) => Promise<Memo>;
  /** 压缩完成、条目建好时通知界面。 */
  onProgress?: (record: ImageUploadRecord) => void;
}

export interface ImageUploadCancelDeps {
  getMemo: (memoId: string) => Promise<Memo>;
  trashMemo: (memoId: string, expectedVersion: number) => Promise<unknown>;
  /** 创建响应丢失时按 client_id 找回条目；确认不存在时返回 null。 */
  findMemoByClientId: (clientId: string) => Promise<Memo | null>;
}

export class ImageUploadError extends Error {
  readonly stage: ImageUploadStage;
  readonly reason: unknown;

  constructor(stage: ImageUploadStage, reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = "ImageUploadError";
    this.stage = stage;
    this.reason = reason;
  }
}

export function createImageUploadRecord(file: File, title: string): ImageUploadRecord {
  return {
    taskId: crypto.randomUUID(),
    file,
    title,
    clientId: crypto.randomUUID(),
    status: "pending",
    stage: "create",
    createUncertain: false,
    retryable: true,
  };
}

function hasStatus(error: unknown, status: number): error is ApiError {
  return error instanceof ApiError && error.status === status;
}

/** 放弃原来的 client_id 与条目，下一次创建视为全新收藏。 */
function resetEntry(record: ImageUploadRecord): void {
  record.clientId = crypto.randomUUID();
  record.memoId = undefined;
  record.version = undefined;
  record.createUncertain = false;
}

function rememberEntry(record: ImageUploadRecord, memo: Memo): void {
  record.memoId = memo.id;
  record.version = memo.version;
  record.createUncertain = false;
}

/** 已有条目时先查服务端状态；条目已删除则返回 null，由调用方重新创建。 */
async function checkEntry(
  record: ImageUploadRecord,
  memoId: string,
  deps: ImageUploadDeps,
): Promise<Memo | null> {
  record.stage = "upload";
  let memo: Memo;
  try {
    memo = await deps.getMemo(memoId);
  } catch (error) {
    if (!hasStatus(error, 404)) throw new ImageUploadError("upload", error);
    resetEntry(record);
    return null;
  }
  // 服务端允许给回收站条目传图，但那样资料库里看不到，等于没收藏。
  if (memo.status === "trashed") {
    resetEntry(record);
    return null;
  }
  rememberEntry(record, memo);
  return memo;
}

async function createEntry(record: ImageUploadRecord, deps: ImageUploadDeps): Promise<Memo> {
  record.stage = "create";
  // client_id 对应的条目已被删除时换一个重建，只换一次。
  for (let renewed = false; ; renewed = true) {
    try {
      const memo = await deps.createImageMemo(record.title, "", record.clientId);
      if (memo.status === "trashed" && !renewed) {
        resetEntry(record);
        continue;
      }
      rememberEntry(record, memo);
      return memo;
    } catch (error) {
      if (hasStatus(error, 410) && !renewed) {
        resetEntry(record);
        continue;
      }
      // 4xx 是明确拒绝；断网、5xx 时请求可能已经生效。
      if (!(error instanceof ApiError && error.status < 500)) {
        record.createUncertain = true;
      }
      throw new ImageUploadError("create", error);
    }
  }
}

async function uploadFile(
  memo: Memo,
  file: File | Blob,
  record: ImageUploadRecord,
  deps: ImageUploadDeps,
): Promise<UploadedImage> {
  let version = memo.version;
  for (let retried = false; ; retried = true) {
    try {
      const uploaded = await deps.uploadMemoImage(memo.id, file, version);
      rememberEntry(record, uploaded.memo);
      return uploaded;
    } catch (error) {
      const current = hasStatus(error, 409) ? error.current : undefined;
      if (current) {
        rememberEntry(record, current);
        // 上一次上传其实已经成功，只是响应丢了。
        if (current.image_mime_type) return { memo: current, duplicateOf: null };
        if (!retried && current.status !== "trashed") {
          version = current.version;
          continue;
        }
      }
      throw new ImageUploadError("upload", error);
    }
  }
}

/** 执行或继续一个上传任务；失败时抛出带阶段的 ImageUploadError。 */
export async function runImageUploadTask(
  record: ImageUploadRecord,
  deps: ImageUploadDeps,
): Promise<UploadedImage> {
  let prepared = record.prepared;
  if (!prepared) {
    record.stage = "validate";
    try {
      prepared = await deps.prepareImage(record.file);
    } catch (error) {
      // 格式不支持、压缩失败：重试结果不会变。
      record.retryable = false;
      throw new ImageUploadError("validate", error);
    }
    record.prepared = prepared;
    deps.onProgress?.(record);
  }
  const existing = record.memoId ? await checkEntry(record, record.memoId, deps) : null;
  const memo = existing ?? await createEntry(record, deps);
  if (memo.image_mime_type) return { memo, duplicateOf: null };
  record.stage = "upload";
  deps.onProgress?.(record);
  return uploadFile(memo, prepared.file, record, deps);
}

/**
 * 取消任务并清掉它留下的空条目。条目其实已经带有图片时不删除，返回该条目；
 * 其余情况返回 null。清理失败时抛错，调用方应保留任务让用户再试。
 */
export async function cancelImageUploadTask(
  record: ImageUploadRecord,
  deps: ImageUploadCancelDeps,
): Promise<Memo | null> {
  const read = async (memoId: string): Promise<Memo | null> => {
    try {
      return await deps.getMemo(memoId);
    } catch (error) {
      if (hasStatus(error, 404)) return null;
      throw error;
    }
  };
  let memo: Memo | null = null;
  if (record.memoId) {
    memo = await read(record.memoId);
  } else if (record.createUncertain) {
    memo = await deps.findMemoByClientId(record.clientId);
  }
  for (let retried = false; ; retried = true) {
    if (!memo || memo.status === "trashed") return null;
    if (memo.image_mime_type) return memo;
    try {
      await deps.trashMemo(memo.id, memo.version);
      return null;
    } catch (error) {
      if (hasStatus(error, 404)) return null;
      if (!hasStatus(error, 409) || retried) throw error;
      // 版本变了：重新读取后再判断一次，避免删掉刚传上图片的条目。
      memo = await read(memo.id);
    }
  }
}
