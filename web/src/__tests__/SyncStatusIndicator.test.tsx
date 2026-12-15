// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SyncStatusIndicator from "../SyncStatusIndicator";
import { deriveSyncState, formatLastSync } from "../syncStatus";
import { summarizeUploads, type UploadTask } from "../uploadQueue";

const idle = summarizeUploads([]);

describe("deriveSyncState", () => {
  const base = { busy: false, lastError: null, uploads: idle, conflicts: 0, online: true };
  it("按冲突 > 失败 > 同步中 > 待上传 > 已同步排序", () => {
    expect(deriveSyncState(base)).toBe("synced");
    expect(deriveSyncState({ ...base, busy: true })).toBe("syncing");
    const pending = summarizeUploads([{ id: "1", kind: "image", name: "a", status: "pending", stage: "create", retryable: true }]);
    expect(deriveSyncState({ ...base, uploads: pending })).toBe("pending");
    expect(deriveSyncState({ ...base, uploads: pending, online: false })).toBe("failed");
    expect(deriveSyncState({ ...base, lastError: "超时", busy: true })).toBe("failed");
    expect(deriveSyncState({ ...base, lastError: "超时", conflicts: 1 })).toBe("conflict");
  });

  it("最近同步时间显示为相对时间", () => {
    const now = new Date("2026-01-01T10:00:00Z");
    expect(formatLastSync(null, now)).toBe("尚未同步");
    expect(formatLastSync(new Date("2026-01-01T09:59:30Z"), now)).toBe("刚刚");
    expect(formatLastSync(new Date("2026-01-01T09:45:00Z"), now)).toBe("15 分钟前");
  });
});

describe("SyncStatusIndicator", () => {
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

  it("显示状态与失败数，展开后可手动同步、重试失败和处理冲突", () => {
    const failed: UploadTask[] = [
      { id: "1", kind: "audio", name: "录音", status: "error", stage: "upload", retryable: true, error: "断网" },
    ];
    const onSyncNow = vi.fn();
    const onRetryFailed = vi.fn();
    const onResolveConflict = vi.fn();
    act(() => root.render(
      <SyncStatusIndicator
        state="conflict"
        lastSyncedAt={new Date()}
        lastError={null}
        uploads={summarizeUploads(failed)}
        conflicts={1}
        online
        onSyncNow={onSyncNow}
        onRetryFailed={onRetryFailed}
        onResolveConflict={onResolveConflict}
      ><p className="child">任务列表</p></SyncStatusIndicator>,
    ));
    const trigger = container.querySelector<HTMLButtonElement>(".sync-status")!;
    expect(trigger.getAttribute("aria-label")).toBe("同步状态：有冲突");
    expect(container.querySelector(".sync-status-badge")?.textContent).toBe("2");
    act(() => trigger.click());
    expect(container.textContent).toContain("最近成功同步");
    expect(container.textContent).toContain("刚刚");
    expect(container.querySelector(".child")).not.toBeNull();
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>(".sync-status-actions button"));
    act(() => buttons.find((button) => button.textContent === "立即同步")!.click());
    act(() => buttons.find((button) => button.textContent?.startsWith("重试失败"))!.click());
    expect(onSyncNow).toHaveBeenCalledTimes(1);
    expect(onRetryFailed).toHaveBeenCalledTimes(1);
    act(() => buttons.find((button) => button.textContent === "处理冲突")!.click());
    expect(onResolveConflict).toHaveBeenCalledTimes(1);
  });
});
