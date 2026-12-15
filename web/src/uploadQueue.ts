import { ApiError } from "./api";
import { t } from "./i18n";
import type { ImageUploadStage, ImageUploadStatus } from "./imageUploadQueue";
import type { Memo } from "./types";

/**
 * 图片与录音上传的统一任务列表。
 *
 * - 界面只认 {@link UploadTask}：类型、名称、状态、失败阶段与原因；
 * - 失败任务连同文件一起存进 IndexedDB（只在本机），刷新页面或重新登录后
 *   还能继续重试或取消；成功、取消或移除后立即删掉；
 * - 存储不可用（隐私模式、浏览器禁用）时退回内存，不影响正常上传。
 *
 * 不依赖 React，API 由调用方注入，便于测试。
 */

export type UploadKind = "image" | "audio";
export type UploadStatus = ImageUploadStatus;
export type UploadStage = ImageUploadStage;

export interface UploadTask {
  id: string;
  kind: UploadKind;
  name: string;
  status: UploadStatus;
  stage: UploadStage;
  memoId?: string;
  version?: number;
  retryable: boolean;
  /** 失败原因，不含阶段前缀。 */
  error?: string;
  /** 取消时清理空条目失败的原因。 */
  cancelError?: string;
  /** 自动压缩等补充说明。 */
  note?: string;
  /** 从本机恢复的失败任务（上次会话留下的）。 */
  restored?: boolean;
}

export interface UploadSummary {
  total: number;
  pending: number;
  uploading: number;
  failed: number;
  retryable: number;
  cancelling: number;
  done: number;
  cancelled: number;
  /** 还没结束的任务：排队、上传中、取消中。 */
  active: number;
}

export function summarizeUploads(tasks: readonly UploadTask[]): UploadSummary {
  const summary: UploadSummary = {
    total: tasks.length,
    pending: 0,
    uploading: 0,
    failed: 0,
    retryable: 0,
    cancelling: 0,
    done: 0,
    cancelled: 0,
    active: 0,
  };
  for (const task of tasks) {
    if (task.status === "pending") summary.pending += 1;
    else if (task.status === "uploading") summary.uploading += 1;
    else if (task.status === "cancelling") summary.cancelling += 1;
    else if (task.status === "done") summary.done += 1;
    else if (task.status === "cancelled") summary.cancelled += 1;
    else if (task.status === "error") {
      summary.failed += 1;
      if (task.retryable) summary.retryable += 1;
    }
  }
  summary.active = summary.pending + summary.uploading + summary.cancelling;
  return summary;
}

export type UploadBatchAction = "retry" | "cancel" | "remove";

/** 某个批量操作在给定任务里真正适用的任务 ID。 */
export function applicableTaskIds(
  tasks: readonly UploadTask[],
  action: UploadBatchAction,
  ids?: ReadonlySet<string>,
): string[] {
  return tasks
    .filter((task) => !ids || ids.has(task.id))
    .filter((task) => {
      if (action === "retry") return task.status === "error" && task.retryable;
      if (action === "cancel") {
        return task.status === "pending" || (task.status === "error" && task.retryable);
      }
      return task.status === "done" || task.status === "cancelled"
        || (task.status === "error" && !task.retryable);
    })
    .map((task) => task.id);
}

export function uploadKindLabel(kind: UploadKind): string {
  return kind === "audio" ? t("录音") : t("图片");
}

export function uploadStatusText(task: UploadTask): string {
  switch (task.status) {
    case "pending": return t("等待上传");
    case "uploading": return t("正在上传…");
    case "done": return t("已收藏");
    case "cancelling": return t("正在取消…");
    case "cancelled": return t("已取消");
    default: return uploadFailureText(task);
  }
}

/** 失败原因：带上失败在哪一步（建收藏 / 传文件）。 */
export function uploadFailureText(task: UploadTask): string {
  if (task.cancelError) {
    return t("清理空条目失败：{reason}", { reason: task.cancelError });
  }
  const reason = task.error ?? t("上传失败");
  if (task.stage === "create") return t("创建收藏失败：{reason}", { reason });
  if (task.stage === "upload") {
    return task.kind === "audio"
      ? t("录音上传失败：{reason}", { reason })
      : t("图片上传失败：{reason}", { reason });
  }
  return reason;
}

/** 浏览器把断网、连接中断报成 TypeError，原文看不出原因。 */
export function describeUploadReason(reason: unknown, describe: (error: unknown) => string): string {
  return reason instanceof TypeError ? t("网络连接失败，请检查网络后重试") : describe(reason);
}

// ---------------------------------------------------------------------------
// 失败任务的本机持久化
// ---------------------------------------------------------------------------

export interface PersistedUpload {
  id: string;
  userId: string;
  kind: UploadKind;
  name: string;
  clientId: string;
  memoId?: string;
  version?: number;
  stage: UploadStage;
  error?: string;
  createUncertain?: boolean;
  createdAt: string;
  blob: Blob;
  /** 图片保留原文件名，恢复时重建 File。 */
  fileName?: string;
  /** 录音专用：时长与建条目用的正文、转写和标签。 */
  durationMs?: number;
  body?: string;
  transcript?: string | null;
  tags?: string[];
}

export interface UploadStore {
  list(userId: string): Promise<PersistedUpload[]>;
  put(item: PersistedUpload): Promise<void>;
  remove(id: string): Promise<void>;
}

export function createMemoryUploadStore(): UploadStore {
  const items = new Map<string, PersistedUpload>();
  return {
    async list(userId) {
      return [...items.values()]
        .filter((item) => item.userId === userId)
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    },
    async put(item) {
      items.set(item.id, item);
    },
    async remove(id) {
      items.delete(id);
    },
  };
}

const DB_NAME = "memoisle-uploads";
const STORE_NAME = "failed";

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
      store.createIndex("userId", "userId", { unique: false });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** 优先用 IndexedDB；不可用时退回内存，失败任务只保留到页面关闭。 */
export function createUploadStore(
  factory: IDBFactory | undefined = typeof indexedDB === "undefined" ? undefined : indexedDB,
): UploadStore {
  if (!factory) return createMemoryUploadStore();
  const fallback = createMemoryUploadStore();
  let database: Promise<IDBDatabase | null> | null = null;
  const db = () => {
    database ??= openDatabase(factory).catch(() => null);
    return database;
  };
  const withStore = async <T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T | undefined> => {
    const opened = await db();
    if (!opened) return undefined;
    const transaction = opened.transaction(STORE_NAME, mode);
    return promisify(run(transaction.objectStore(STORE_NAME)));
  };
  return {
    async list(userId) {
      try {
        const result = await withStore("readonly", (store) =>
          store.index("userId").getAll(IDBKeyRange.only(userId)) as IDBRequest<PersistedUpload[]>);
        if (result === undefined) return fallback.list(userId);
        return result.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
      } catch {
        return fallback.list(userId);
      }
    },
    async put(item) {
      try {
        const done = await withStore("readwrite", (store) => store.put(item));
        if (done === undefined) await fallback.put(item);
      } catch {
        await fallback.put(item);
      }
    },
    async remove(id) {
      await fallback.remove(id);
      try {
        await withStore("readwrite", (store) => store.delete(id));
      } catch {
        // 删除失败下次启动还会恢复出来，用户可以再移除一次。
      }
    },
  };
}

// ---------------------------------------------------------------------------
// 录音上传：先建条目（client_id 幂等），再传文件
// ---------------------------------------------------------------------------

export interface AudioUploadRecord {
  taskId: string;
  name: string;
  blob: Blob;
  durationMs: number;
  body: string;
  transcript: string | null;
  tags: string[];
  clientId: string;
  status: UploadStatus;
  stage: UploadStage;
  memoId?: string;
  version?: number;
  createUncertain: boolean;
  retryable: boolean;
  createdAt: string;
}

export interface AudioUploadDeps {
  createMemo: (
    payload: { type: "idea"; body: string; transcript: string | null; tags: string[] },
    clientId: string,
  ) => Promise<Memo>;
  uploadMemoAudio: (
    memoId: string,
    expectedVersion: number,
    audio: Blob,
    durationMs: number,
  ) => Promise<Memo>;
  getMemo: (memoId: string) => Promise<Memo>;
}

export function createAudioUploadRecord(input: {
  name: string;
  blob: Blob;
  durationMs: number;
  body: string;
  transcript: string | null;
  tags: string[];
  draft?: Memo | null;
}): AudioUploadRecord {
  return {
    taskId: crypto.randomUUID(),
    name: input.name,
    blob: input.blob,
    durationMs: input.durationMs,
    body: input.body,
    transcript: input.transcript,
    tags: input.tags,
    clientId: input.draft?.client_id ?? crypto.randomUUID(),
    status: "pending",
    stage: input.draft ? "upload" : "create",
    memoId: input.draft?.id,
    version: input.draft?.version,
    createUncertain: false,
    retryable: true,
    createdAt: new Date().toISOString(),
  };
}

export class AudioUploadError extends Error {
  readonly stage: UploadStage;
  readonly reason: unknown;

  constructor(stage: UploadStage, reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = "AudioUploadError";
    this.stage = stage;
    this.reason = reason;
  }
}

function isStatus(error: unknown, status: number): error is ApiError {
  return error instanceof ApiError && error.status === status;
}

/** 执行或继续一个录音上传任务；已经传好录音的条目直接返回。 */
export async function runAudioUploadTask(
  record: AudioUploadRecord,
  deps: AudioUploadDeps,
): Promise<Memo> {
  let memo: Memo | null = null;
  if (record.memoId) {
    record.stage = "upload";
    try {
      memo = await deps.getMemo(record.memoId);
    } catch (error) {
      if (!isStatus(error, 404)) throw new AudioUploadError("upload", error);
      memo = null;
    }
    if (memo?.status === "trashed") memo = null;
    if (!memo) {
      record.memoId = undefined;
      record.version = undefined;
      record.clientId = crypto.randomUUID();
    }
  }
  if (!memo) {
    record.stage = "create";
    try {
      // client_id 相同的条目已存在时服务端直接返回它，重试不会重复建收藏。
      memo = await deps.createMemo(
        { type: "idea", body: record.body, transcript: record.transcript, tags: record.tags },
        record.clientId,
      );
      record.createUncertain = false;
    } catch (error) {
      if (!(error instanceof ApiError && error.status < 500)) record.createUncertain = true;
      throw new AudioUploadError("create", error);
    }
  }
  record.memoId = memo.id;
  record.version = memo.version;
  if (memo.audio_mime_type) return memo;
  record.stage = "upload";
  for (let retried = false; ; retried = true) {
    try {
      const uploaded = await deps.uploadMemoAudio(
        memo.id,
        record.version ?? memo.version,
        record.blob,
        record.durationMs,
      );
      record.version = uploaded.version;
      return uploaded;
    } catch (error) {
      const current = isStatus(error, 409) ? error.current : undefined;
      if (current) {
        record.version = current.version;
        if (current.audio_mime_type) return current;
        if (!retried) continue;
      }
      throw new AudioUploadError("upload", error);
    }
  }
}

export function persistedFromAudio(record: AudioUploadRecord, userId: string, error?: string): PersistedUpload {
  return {
    id: record.taskId,
    userId,
    kind: "audio",
    name: record.name,
    clientId: record.clientId,
    memoId: record.memoId,
    version: record.version,
    stage: record.stage,
    error,
    createUncertain: record.createUncertain,
    createdAt: record.createdAt,
    blob: record.blob,
    durationMs: record.durationMs,
    body: record.body,
    transcript: record.transcript,
    tags: record.tags,
  };
}

export function audioRecordFromPersisted(item: PersistedUpload): AudioUploadRecord {
  return {
    taskId: item.id,
    name: item.name,
    blob: item.blob,
    durationMs: item.durationMs ?? 0,
    body: item.body ?? "",
    transcript: item.transcript ?? null,
    tags: item.tags ?? [],
    clientId: item.clientId,
    status: "error",
    stage: item.stage,
    memoId: item.memoId,
    version: item.version,
    createUncertain: item.createUncertain ?? false,
    retryable: true,
    createdAt: item.createdAt,
  };
}
