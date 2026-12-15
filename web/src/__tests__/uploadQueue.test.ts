// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../api";
import type { Memo } from "../types";
import {
  applicableTaskIds,
  audioRecordFromPersisted,
  createAudioUploadRecord,
  createMemoryUploadStore,
  createUploadStore,
  persistedFromAudio,
  runAudioUploadTask,
  summarizeUploads,
  uploadFailureText,
  type UploadTask,
} from "../uploadQueue";

function task(id: string, status: UploadTask["status"], extra: Partial<UploadTask> = {}): UploadTask {
  return { id, kind: "image", name: id, status, stage: "upload", retryable: true, ...extra };
}

function memo(overrides: Partial<Memo> = {}): Memo {
  return { id: "m1", client_id: "c1", version: 1, status: "active", audio_mime_type: null, ...overrides } as Memo;
}

describe("上传任务汇总与批量操作", () => {
  const tasks = [
    task("a", "pending"),
    task("b", "uploading"),
    task("c", "error"),
    task("d", "error", { retryable: false }),
    task("e", "done"),
    task("f", "cancelled"),
    task("g", "cancelling"),
  ];

  it("按状态汇总", () => {
    expect(summarizeUploads(tasks)).toEqual({
      total: 7, pending: 1, uploading: 1, failed: 2, retryable: 1,
      cancelling: 1, done: 1, cancelled: 1, active: 3,
    });
  });

  it("批量操作只作用于适用的任务", () => {
    expect(applicableTaskIds(tasks, "retry")).toEqual(["c"]);
    expect(applicableTaskIds(tasks, "cancel")).toEqual(["a", "c"]);
    expect(applicableTaskIds(tasks, "remove")).toEqual(["d", "e", "f"]);
    expect(applicableTaskIds(tasks, "remove", new Set(["e", "c"]))).toEqual(["e"]);
  });

  it("失败原因带上阶段和类型", () => {
    expect(uploadFailureText(task("x", "error", { stage: "create", error: "超时" }))).toBe("创建收藏失败：超时");
    expect(uploadFailureText(task("x", "error", { kind: "audio", error: "断网" }))).toBe("录音上传失败：断网");
    expect(uploadFailureText(task("x", "error", { cancelError: "403" }))).toBe("清理空条目失败：403");
  });
});

describe("失败任务的本机保存", () => {
  it("内存存储按账号隔离", async () => {
    const store = createMemoryUploadStore();
    const blob = new Blob(["x"]);
    await store.put({ id: "1", userId: "u1", kind: "image", name: "a", clientId: "c", stage: "upload", createdAt: "2026-01-02", blob });
    await store.put({ id: "2", userId: "u2", kind: "audio", name: "b", clientId: "c", stage: "create", createdAt: "2026-01-01", blob });
    expect((await store.list("u1")).map((item) => item.id)).toEqual(["1"]);
    await store.remove("1");
    expect(await store.list("u1")).toEqual([]);
  });

  it("没有 IndexedDB 时退回内存", async () => {
    const store = createUploadStore(undefined);
    await store.put({ id: "1", userId: "u", kind: "image", name: "a", clientId: "c", stage: "upload", createdAt: "x", blob: new Blob() });
    expect(await store.list("u")).toHaveLength(1);
  });

  it("录音任务保存后能原样恢复", () => {
    const record = createAudioUploadRecord({
      name: "语音灵感", blob: new Blob(["a"]), durationMs: 1200, body: "说的话", transcript: null, tags: ["语音"],
    });
    const restored = audioRecordFromPersisted(persistedFromAudio(record, "u1", "断网"));
    expect(restored).toMatchObject({
      taskId: record.taskId, clientId: record.clientId, body: "说的话", durationMs: 1200, status: "error",
    });
  });
});

describe("runAudioUploadTask", () => {
  const base = () => createAudioUploadRecord({
    name: "语音", blob: new Blob(["a"], { type: "audio/webm" }), durationMs: 1000, body: "正文", transcript: null, tags: ["语音"],
  });

  it("先建条目再传录音，client_id 固定", async () => {
    const record = base();
    const createMemo = vi.fn().mockResolvedValue(memo());
    const uploadMemoAudio = vi.fn().mockResolvedValue(memo({ version: 2, audio_mime_type: "audio/webm" }));
    const result = await runAudioUploadTask(record, { createMemo, uploadMemoAudio, getMemo: vi.fn() });
    expect(createMemo).toHaveBeenCalledWith(expect.objectContaining({ body: "正文" }), record.clientId);
    expect(uploadMemoAudio).toHaveBeenCalledWith("m1", 1, record.blob, 1000);
    expect(result.version).toBe(2);
  });

  it("重试时复用已建好的条目，已有录音直接完成", async () => {
    const record = base();
    record.memoId = "m1";
    const getMemo = vi.fn().mockResolvedValue(memo({ audio_mime_type: "audio/webm" }));
    const uploadMemoAudio = vi.fn();
    await runAudioUploadTask(record, { createMemo: vi.fn(), uploadMemoAudio, getMemo });
    expect(uploadMemoAudio).not.toHaveBeenCalled();
  });

  it("版本冲突时按服务端版本重试一次", async () => {
    const record = base();
    const conflict = new ApiError("冲突", 409, undefined, memo({ version: 5 }));
    const uploadMemoAudio = vi.fn()
      .mockRejectedValueOnce(conflict)
      .mockResolvedValueOnce(memo({ version: 6, audio_mime_type: "audio/webm" }));
    await runAudioUploadTask(record, { createMemo: vi.fn().mockResolvedValue(memo()), uploadMemoAudio, getMemo: vi.fn() });
    expect(uploadMemoAudio).toHaveBeenLastCalledWith("m1", 5, record.blob, 1000);
  });

  it("上传失败时标记阶段，记录保留条目 ID", async () => {
    const record = base();
    await expect(runAudioUploadTask(record, {
      createMemo: vi.fn().mockResolvedValue(memo()),
      uploadMemoAudio: vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
      getMemo: vi.fn(),
    })).rejects.toMatchObject({ stage: "upload" });
    expect(record.memoId).toBe("m1");
  });

  it("条目已被删除时换新的 client_id 重建", async () => {
    const record = base();
    record.memoId = "gone";
    const oldClient = record.clientId;
    const createMemo = vi.fn().mockResolvedValue(memo({ id: "m2" }));
    await runAudioUploadTask(record, {
      createMemo,
      uploadMemoAudio: vi.fn().mockResolvedValue(memo({ id: "m2", audio_mime_type: "audio/webm" })),
      getMemo: vi.fn().mockRejectedValue(new ApiError("不存在", 404)),
    });
    expect(record.clientId).not.toBe(oldClient);
    expect(record.memoId).toBe("m2");
  });
});
