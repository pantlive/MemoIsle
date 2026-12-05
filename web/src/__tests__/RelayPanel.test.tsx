// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadRelayItem, previewRelayItem } from "../api";
import RelayPanel from "../RelayPanel";
import type { RelayItem } from "../types";

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  previewRelayItem: vi.fn(),
  downloadRelayItem: vi.fn(),
  discardRelayItem: vi.fn(),
  sendRelayFile: vi.fn(),
  sendRelayText: vi.fn(),
}));

const imageItem: RelayItem = {
  id: "img-1",
  kind: "file",
  source: "android",
  target: "web",
  filename: "截图.png",
  mime_type: "image/png",
  size: 1200,
  created_at: "2026-12-01T00:00:00Z",
  expires_at: "2026-12-01T00:10:00Z",
  expires_in: 600,
  text: null,
};

let container: HTMLDivElement;
let root: Root;

async function waitFor(predicate: () => boolean, tries = 40): Promise<void> {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    if (predicate()) return;
    await act(async () => { await Promise.resolve(); });
  }
  expect(predicate(), "waitFor timed out").toBe(true);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:relay-preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.mocked(previewRelayItem).mockResolvedValue(new Blob(["png"], { type: "image/png" }));
  vi.mocked(downloadRelayItem).mockResolvedValue(new Blob(["png"], { type: "image/png" }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("传输预览缩放", () => {
  it("打开预览后可放大、还原、双击切到 2 倍，关闭再打开倍数重置", async () => {
    await act(async () => { root.render(<RelayPanel inbox={{ items: [imageItem], receivedAt: Date.now(), pollError: null }} />); });
    await waitFor(() => Boolean(container.querySelector('button[aria-label="预览 截图.png"]')));

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="预览 截图.png"]')!.click();
    });
    const dialog = container.querySelector('[role="dialog"][aria-modal="true"]');
    expect(dialog).toBeTruthy();
    const image = () => container.querySelector<HTMLImageElement>(".relay-preview-image")!;
    expect(image().style.transform).toContain("scale(1)");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="放大"]')!.click();
    });
    expect(image().style.transform).toContain("scale(1.25)");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="还原"]')!.click();
    });
    expect(image().style.transform).toContain("scale(1)");
    expect(image().style.transform).not.toContain("scale(1.25)");

    await act(async () => {
      container.querySelector(".relay-preview-stage")!.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, cancelable: true }),
      );
    });
    expect(image().style.transform).toContain("scale(2)");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click();
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="预览 截图.png"]')!.click();
    });
    expect(image().style.transform).toContain("scale(1)");
    expect(image().style.transform).not.toContain("scale(1.25)");
    expect(image().style.transform).not.toContain("scale(2)");
    const previewDialog = container.querySelector('[role="dialog"][aria-modal="true"]')!;
    expect(previewDialog.textContent).toContain("复制图片");
    expect(previewDialog.textContent).toContain("下载");
    expect(previewDialog.textContent).toContain("关闭");
  });

  it("打开传输页时不会重新开始计算缓存条目的有效期", async () => {
    const receivedAt = Date.now() - (imageItem.expires_in + 1) * 1_000;
    await act(async () => { root.render(<RelayPanel inbox={{ items: [imageItem], receivedAt, pollError: null }} />); });
    expect(container.querySelector(".relay-empty")).toBeTruthy();
    expect(previewRelayItem).not.toHaveBeenCalled();
  });
});

describe("桌面通知授权", () => {
  const permissionButton = () => [...container.querySelectorAll("button")]
    .find((button) => button.textContent === "开启桌面通知");

  it("仅在尚未选择权限时显示，授权后隐藏", async () => {
    const requestPermission = vi.fn().mockResolvedValue("granted");
    vi.stubGlobal("Notification", { permission: "default", requestPermission });
    await act(async () => { root.render(<RelayPanel inbox={{ items: [], receivedAt: 0, pollError: null }} />); });
    expect(permissionButton()).toBeDefined();
    await act(async () => { permissionButton()?.click(); });
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(permissionButton()).toBeUndefined();
  });

  it.each(["granted", "denied", undefined])("权限为 %s 时不显示入口", async (permission) => {
    vi.stubGlobal("Notification", permission === undefined ? undefined : { permission });
    await act(async () => { root.render(<RelayPanel inbox={{ items: [], receivedAt: 0, pollError: null }} />); });
    expect(permissionButton()).toBeUndefined();
  });
});
