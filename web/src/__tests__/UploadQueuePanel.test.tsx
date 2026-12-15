// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import UploadQueuePanel from "../UploadQueuePanel";
import type { UploadTask } from "../uploadQueue";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const tasks: UploadTask[] = [
  { id: "img", kind: "image", name: "截图.png", status: "error", stage: "upload", retryable: true, error: "网络连接失败", restored: true },
  { id: "aud", kind: "audio", name: "语音灵感", status: "error", stage: "create", retryable: true, error: "超时" },
  { id: "bad", kind: "image", name: "坏图", status: "error", stage: "validate", retryable: false, error: "格式不支持" },
  { id: "ok", kind: "image", name: "好图", status: "done", stage: "upload", retryable: true },
];

function button(text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
    .find((item) => item.textContent === text);
  if (!found) throw new Error(`没有按钮：${text}`);
  return found;
}

describe("UploadQueuePanel", () => {
  it("显示类型、失败原因和本机保留提示", () => {
    act(() => root.render(<UploadQueuePanel tasks={tasks} onRetry={vi.fn()} onCancel={vi.fn()} onRemove={vi.fn()} />));
    expect(container.textContent).toContain("上传任务 4 个：进行中 0 · 失败 3 · 已完成 1");
    expect(container.textContent).toContain("图片上传失败：网络连接失败");
    expect(container.textContent).toContain("创建收藏失败：超时");
    expect(container.textContent).toContain("录音");
    expect(container.textContent).toContain("上次未完成，已在本机保留");
  });

  it("未选择时全部重试、清除已完成；勾选后对所选批量操作", () => {
    const onRetry = vi.fn();
    const onCancel = vi.fn();
    const onRemove = vi.fn();
    act(() => root.render(<UploadQueuePanel tasks={tasks} onRetry={onRetry} onCancel={onCancel} onRemove={onRemove} />));
    act(() => button("全部重试（2）").click());
    expect(onRetry).toHaveBeenLastCalledWith(["img", "aud"]);
    act(() => button("清除已完成").click());
    expect(onRemove).toHaveBeenLastCalledWith(["bad", "ok"]);

    const checkbox = container.querySelector<HTMLInputElement>('input[aria-label="选择上传任务 语音灵感"]')!;
    act(() => checkbox.click());
    act(() => button("重试所选（1）").click());
    expect(onRetry).toHaveBeenLastCalledWith(["aud"]);
    act(() => container.querySelector<HTMLInputElement>('input[aria-label="选择上传任务 语音灵感"]')!.click());
    act(() => button("取消所选（1）").click());
    expect(onCancel).toHaveBeenLastCalledWith(["aud"]);
  });

  it("可以只显示一类任务，没有任务时不渲染", () => {
    act(() => root.render(<UploadQueuePanel tasks={tasks} kindFilter="audio" onRetry={vi.fn()} onCancel={vi.fn()} onRemove={vi.fn()} />));
    expect(container.querySelectorAll(".image-upload-item")).toHaveLength(1);
    act(() => root.render(<UploadQueuePanel tasks={[]} onRetry={vi.fn()} onCancel={vi.fn()} onRemove={vi.fn()} />));
    expect(container.querySelector(".upload-queue")).toBeNull();
  });
});
