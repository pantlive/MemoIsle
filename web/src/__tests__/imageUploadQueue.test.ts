// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../api";
import {
  cancelImageUploadTask,
  createImageUploadRecord,
  runImageUploadTask,
  type ImageUploadRecord,
} from "../imageUploadQueue";
import type { Memo } from "../types";

function memo(changes: Partial<Memo> = {}): Memo {
  return {
    id: "memo-1",
    client_id: "client-1",
    status: "active",
    version: 1,
    image_mime_type: null,
    ...changes,
  } as Memo;
}

const uploadedMemo = memo({ version: 2, image_mime_type: "image/png" });
const offline = () => new TypeError("Failed to fetch");
const apiError = (status: number, current?: Memo) =>
  new ApiError(`status ${status}`, status, undefined, current);

function makeDeps() {
  return {
    prepareImage: vi.fn(async (file: File) => ({ file: file as File | Blob })),
    createImageMemo: vi.fn(async (_title: string, _body: string, _clientId: string) => memo()),
    uploadMemoImage: vi.fn(async (_id: string, _file: File | Blob, _version: number) => ({
      memo: uploadedMemo,
      duplicateOf: null as string | null,
    })),
    getMemo: vi.fn(async (_id: string) => memo()),
    trashMemo: vi.fn(async (_id: string, _version: number) => undefined),
    findMemoByClientId: vi.fn(async (_clientId: string): Promise<Memo | null> => null),
  };
}

function makeRecord(): ImageUploadRecord {
  return createImageUploadRecord(new File(["x"], "示例.png", { type: "image/png" }), "示例");
}

/** 模拟「条目已建好、图片上传失败」之后的任务状态。 */
function failedUploadRecord(): ImageUploadRecord {
  return Object.assign(makeRecord(), { memoId: "memo-1", version: 1, stage: "upload" as const });
}

const clientIds = (deps: ReturnType<typeof makeDeps>) =>
  deps.createImageMemo.mock.calls.map((call) => call[2]);

describe("图片上传与重试", () => {
  it("上传失败后重试只补传图片，不再创建条目也不重复压缩", async () => {
    const deps = makeDeps();
    deps.uploadMemoImage.mockRejectedValueOnce(offline());
    const record = makeRecord();

    await expect(runImageUploadTask(record, deps)).rejects.toMatchObject({ stage: "upload" });
    expect(record).toMatchObject({ memoId: "memo-1", version: 1, retryable: true });

    await expect(runImageUploadTask(record, deps)).resolves.toMatchObject({ memo: uploadedMemo });
    expect(deps.createImageMemo).toHaveBeenCalledTimes(1);
    expect(deps.prepareImage).toHaveBeenCalledTimes(1);
    expect(deps.uploadMemoImage).toHaveBeenCalledTimes(2);
  });

  it("创建响应丢失后重试沿用原来的 client_id", async () => {
    const deps = makeDeps();
    deps.createImageMemo.mockRejectedValueOnce(offline());
    const record = makeRecord();

    await expect(runImageUploadTask(record, deps)).rejects.toMatchObject({ stage: "create" });
    expect(record.createUncertain).toBe(true);
    await runImageUploadTask(record, deps);

    const [first, second] = clientIds(deps);
    expect(second).toBe(first);
    expect(record.createUncertain).toBe(false);
  });

  it("4xx 拒绝创建时不认为服务端可能留有条目", async () => {
    const deps = makeDeps();
    deps.createImageMemo.mockRejectedValueOnce(apiError(422));
    const record = makeRecord();

    await expect(runImageUploadTask(record, deps)).rejects.toMatchObject({ stage: "create" });
    expect(record.createUncertain).toBe(false);
  });

  it("重试时服务端已有图片就不再上传", async () => {
    const deps = makeDeps();
    deps.getMemo.mockResolvedValue(uploadedMemo);
    const record = failedUploadRecord();

    await expect(runImageUploadTask(record, deps)).resolves.toEqual({
      memo: uploadedMemo,
      duplicateOf: null,
    });
    expect(deps.getMemo).toHaveBeenCalledWith("memo-1");
    expect(deps.createImageMemo).not.toHaveBeenCalled();
    expect(deps.uploadMemoImage).not.toHaveBeenCalled();
  });

  it("幂等创建返回的条目已带图片时直接成功", async () => {
    const deps = makeDeps();
    deps.createImageMemo.mockResolvedValue(uploadedMemo);

    await runImageUploadTask(makeRecord(), deps);
    expect(deps.uploadMemoImage).not.toHaveBeenCalled();
  });

  it("409 且服务端已有图片按成功处理", async () => {
    const deps = makeDeps();
    deps.uploadMemoImage.mockRejectedValueOnce(apiError(409, uploadedMemo));

    await expect(runImageUploadTask(makeRecord(), deps)).resolves.toMatchObject({
      memo: uploadedMemo,
    });
    expect(deps.uploadMemoImage).toHaveBeenCalledTimes(1);
  });

  it("409 且没有图片时换用最新版本重试一次", async () => {
    const deps = makeDeps();
    deps.uploadMemoImage.mockRejectedValueOnce(apiError(409, memo({ version: 5 })));
    await runImageUploadTask(makeRecord(), deps);
    expect(deps.uploadMemoImage.mock.calls.map((call) => call[2])).toEqual([1, 5]);

    deps.uploadMemoImage.mockReset();
    deps.uploadMemoImage.mockRejectedValue(apiError(409, memo({ version: 5 })));
    await expect(runImageUploadTask(makeRecord(), deps)).rejects.toMatchObject({ stage: "upload" });
    expect(deps.uploadMemoImage).toHaveBeenCalledTimes(2);
  });

  it("410 时换新的 client_id 重建，且只换一次", async () => {
    const deps = makeDeps();
    deps.createImageMemo.mockRejectedValueOnce(apiError(410));
    const record = makeRecord();
    await runImageUploadTask(record, deps);

    const [first, second] = clientIds(deps);
    expect(second).not.toBe(first);
    expect(record.clientId).toBe(second);

    deps.createImageMemo.mockReset();
    deps.createImageMemo.mockRejectedValue(apiError(410));
    await expect(runImageUploadTask(makeRecord(), deps)).rejects.toMatchObject({ stage: "create" });
    expect(deps.createImageMemo).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["已永久删除", () => Promise.reject(apiError(404))],
    ["在回收站", () => Promise.resolve(memo({ status: "trashed" }))],
  ])("原条目%s时用新的 client_id 重新创建", async (_name, getMemo) => {
    const deps = makeDeps();
    deps.getMemo.mockImplementation(getMemo);
    deps.createImageMemo.mockResolvedValue(memo({ id: "memo-2" }));
    const record = failedUploadRecord();
    const original = record.clientId;

    await runImageUploadTask(record, deps);
    expect(record.clientId).not.toBe(original);
    expect(deps.uploadMemoImage.mock.calls[0][0]).toBe("memo-2");
  });

  it("查询服务端状态失败时保留条目信息，不新建", async () => {
    const deps = makeDeps();
    deps.getMemo.mockRejectedValue(offline());
    const record = failedUploadRecord();

    await expect(runImageUploadTask(record, deps)).rejects.toMatchObject({ stage: "upload" });
    expect(record.memoId).toBe("memo-1");
    expect(deps.createImageMemo).not.toHaveBeenCalled();
  });

  it("格式或压缩失败归为不可重试的 validate 阶段", async () => {
    const deps = makeDeps();
    deps.prepareImage.mockRejectedValue(new Error("无法解码"));
    const record = makeRecord();

    await expect(runImageUploadTask(record, deps)).rejects.toMatchObject({ stage: "validate" });
    expect(record.retryable).toBe(false);
    expect(deps.createImageMemo).not.toHaveBeenCalled();
  });
});

describe("取消上传任务", () => {
  it("把没有图片的空条目移入回收站", async () => {
    const deps = makeDeps();
    await expect(cancelImageUploadTask(failedUploadRecord(), deps)).resolves.toBeNull();
    expect(deps.trashMemo).toHaveBeenCalledWith("memo-1", 1);
  });

  it("条目已带图片时不删除", async () => {
    const deps = makeDeps();
    deps.getMemo.mockResolvedValue(uploadedMemo);
    await expect(cancelImageUploadTask(failedUploadRecord(), deps)).resolves.toBe(uploadedMemo);
    expect(deps.trashMemo).not.toHaveBeenCalled();
  });

  it("版本冲突时读取最新版本再删一次", async () => {
    const deps = makeDeps();
    deps.getMemo.mockResolvedValueOnce(memo()).mockResolvedValueOnce(memo({ version: 3 }));
    deps.trashMemo.mockRejectedValueOnce(apiError(409));

    await cancelImageUploadTask(failedUploadRecord(), deps);
    expect(deps.trashMemo.mock.calls.map((call) => call[1])).toEqual([1, 3]);
  });

  it("创建响应丢失时按 client_id 找回空条目再清理", async () => {
    const deps = makeDeps();
    deps.findMemoByClientId.mockResolvedValue(memo());
    const record = Object.assign(makeRecord(), { createUncertain: true });

    await cancelImageUploadTask(record, deps);
    expect(deps.findMemoByClientId).toHaveBeenCalledWith(record.clientId);
    expect(deps.trashMemo).toHaveBeenCalledWith("memo-1", 1);
  });

  it("清理失败时抛错，让调用方保留任务", async () => {
    const deps = makeDeps();
    deps.trashMemo.mockRejectedValue(offline());
    await expect(cancelImageUploadTask(failedUploadRecord(), deps)).rejects.toThrow(TypeError);
  });
});
