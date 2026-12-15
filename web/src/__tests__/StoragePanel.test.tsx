// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupStorage, getStorageUsage } from "../api";
import { movedImageOrder } from "../MemoImageGallery";
import StoragePanel, { formatStorageBytes } from "../StoragePanel";
import type { MemoImage, StorageUsage } from "../types";

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  getStorageUsage: vi.fn(),
  cleanupStorage: vi.fn(),
  emptyTrash: vi.fn(),
}));

const MB = 1024 * 1024;
const usage: StorageUsage = {
  generated_at: "2026-01-01T00:00:00Z",
  total_bytes: 90 * MB,
  categories: {
    image: { bytes: 60 * MB, count: 10 },
    audio: { bytes: 28 * MB, count: 2 },
    attachment: { bytes: 2 * MB, count: 1 },
  },
  trash: { bytes: 3 * MB, count: 1, retention_days: 30 },
  duplicates: { image_bytes: 6 * MB, image_group_count: 1, attachment_bytes: 0, attachment_group_count: 0, total_bytes: 6 * MB },
  quota: { quota_bytes: 100 * MB, used_ratio: 0.9, warning_ratio: 0.8, warning: "near_limit" },
  large_files: [
    { kind: "audio", size_bytes: 20 * MB, memo_id: "m1", image_id: null, forget_item_id: null, attachment_id: null, title: "会议录音", name: null, trashed: false, version: 3 },
    { kind: "attachment", size_bytes: 6 * MB, memo_id: null, image_id: null, forget_item_id: "f1", attachment_id: "a1", title: "证件", name: "scan.pdf", trashed: false, version: null },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(getStorageUsage).mockReset().mockResolvedValue(usage);
  vi.mocked(cleanupStorage).mockReset().mockResolvedValue({ trashed: ["m1"], skipped: [] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

describe("StoragePanel", () => {
  it("格式化大小", () => {
    expect(formatStorageBytes(0)).toBe("0 B");
    expect(formatStorageBytes(1536)).toBe("1.5 KB");
    expect(formatStorageBytes(5 * MB)).toBe("5.0 MB");
    expect(formatStorageBytes(3 * 1024 * MB)).toBe("3.00 GB");
  });

  it("展示占用、回收站、重复可释放空间和容量预警", async () => {
    act(() => root.render(<StoragePanel onClose={vi.fn()} />));
    await flush();
    const text = container.textContent ?? "";
    expect(text).toContain("存储空间即将用完（90.0 MB / 100.0 MB）");
    expect(text).toContain("60.0 MB（10 个）");
    expect(text).toContain("3.0 MB（1 个，保留 30 天）");
    expect(text).toContain("重复文件可释放6.0 MB");
    expect(text).toContain("请在易忘事项里删除");
    // 易忘事项附件不能在这里清理。
    expect(container.querySelector<HTMLInputElement>('input[aria-label="选择大文件 证件"]')!.disabled).toBe(true);
  });

  it("选中大文件后移入回收站并刷新", async () => {
    const onChanged = vi.fn();
    act(() => root.render(<StoragePanel onClose={vi.fn()} onChanged={onChanged} />));
    await flush();
    act(() => container.querySelector<HTMLInputElement>('input[aria-label="选择大文件 会议录音"]')!.click());
    const action = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((item) => item.textContent === "所选移入回收站")!;
    await act(async () => { action.click(); });
    await flush();
    expect(cleanupStorage).toHaveBeenCalledWith([{ memo_id: "m1", expected_version: 3 }]);
    expect(onChanged).toHaveBeenCalled();
    expect(container.textContent).toContain("已移入回收站 1 条");
  });
});

describe("movedImageOrder", () => {
  const images = ["a", "b", "c"].map((id, position) => ({ id, position } as MemoImage));
  it("相邻交换，越界返回 null", () => {
    expect(movedImageOrder(images, 1, -1)).toEqual(["b", "a", "c"]);
    expect(movedImageOrder(images, 1, 1)).toEqual(["a", "c", "b"]);
    expect(movedImageOrder(images, 0, -1)).toBeNull();
    expect(movedImageOrder(images, 2, 1)).toBeNull();
  });
});
