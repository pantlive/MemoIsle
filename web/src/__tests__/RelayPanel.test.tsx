// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, discardRelayItem, downloadRelayItem, previewRelayItem } from "../api";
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

const textItem: RelayItem = {
  ...imageItem,
  id: "text-1",
  kind: "text",
  filename: null,
  mime_type: null,
  size: 6,
  text: "待复制",
};

const fileItem: RelayItem = {
  ...imageItem,
  id: "file-1",
  filename: "报告.pdf",
  mime_type: "application/pdf",
};

let container: HTMLDivElement;
let root: Root;
let clipboardWriteText: ReturnType<typeof vi.fn>;
let clipboardWrite: ReturnType<typeof vi.fn>;
let clipboardDescriptor: PropertyDescriptor | undefined;

function actionButton(label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")]
    .find((candidate) => candidate.textContent?.trim() === label);
  expect(button, `missing button: ${label}`).toBeDefined();
  return button!;
}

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
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  clipboardWriteText = vi.fn().mockResolvedValue(undefined);
  clipboardWrite = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboardWriteText, write: clipboardWrite },
  });
  vi.mocked(previewRelayItem).mockResolvedValue(new Blob(["png"], { type: "image/png" }));
  vi.mocked(downloadRelayItem).mockResolvedValue(new Blob(["png"], { type: "image/png" }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  if (clipboardDescriptor) {
    Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  } else {
    Reflect.deleteProperty(navigator, "clipboard");
  }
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

describe("复制和下载后保留条目", () => {
  it("文字复制后仍在列表中，可再次复制且不会调用忽略接口", async () => {
    await act(async () => {
      root.render(<RelayPanel inbox={{ items: [textItem], receivedAt: Date.now(), pollError: null }} />);
    });

    await act(async () => { actionButton("复制").click(); });
    await waitFor(() => clipboardWriteText.mock.calls.length === 1 && !actionButton("复制").disabled);
    expect(clipboardWriteText).toHaveBeenCalledWith("待复制");
    expect(container.querySelector(".relay-item pre")?.textContent).toBe("待复制");
    expect(discardRelayItem).not.toHaveBeenCalled();

    await act(async () => { actionButton("复制").click(); });
    await waitFor(() => clipboardWriteText.mock.calls.length === 2);
    expect(container.querySelector(".relay-item pre")?.textContent).toBe("待复制");
    expect(discardRelayItem).not.toHaveBeenCalled();
  });

  it("文件下载后仍在列表中，可重复下载且不会调用忽略接口", async () => {
    await act(async () => {
      root.render(<RelayPanel inbox={{ items: [fileItem], receivedAt: Date.now(), pollError: null }} />);
    });

    await act(async () => { actionButton("下载").click(); });
    await waitFor(() => vi.mocked(downloadRelayItem).mock.calls.length === 1 && !actionButton("下载").disabled);
    expect(container.textContent).toContain("报告.pdf");
    expect(container.textContent).toContain("10 分钟内可再次下载");
    expect(discardRelayItem).not.toHaveBeenCalled();

    await act(async () => { actionButton("下载").click(); });
    await waitFor(() => vi.mocked(downloadRelayItem).mock.calls.length === 2);
    expect(container.textContent).toContain("报告.pdf");
    expect(discardRelayItem).not.toHaveBeenCalled();
  });

  it("图片复制后仍在列表中，可重复复制且不会调用忽略接口", async () => {
    vi.stubGlobal("ClipboardItem", class {
      constructor(readonly items: Record<string, Promise<Blob>>) {}
    });
    await act(async () => {
      root.render(<RelayPanel inbox={{ items: [imageItem], receivedAt: Date.now(), pollError: null }} />);
    });

    await act(async () => { actionButton("复制图片").click(); });
    await waitFor(() => clipboardWrite.mock.calls.length === 1 && !actionButton("复制图片").disabled);
    expect(container.textContent).toContain("截图.png");
    expect(container.textContent).toContain("10 分钟内可再次复制");
    expect(discardRelayItem).not.toHaveBeenCalled();

    await act(async () => { actionButton("复制图片").click(); });
    await waitFor(() => clipboardWrite.mock.calls.length === 2);
    expect(vi.mocked(downloadRelayItem)).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("截图.png");
    expect(discardRelayItem).not.toHaveBeenCalled();
  });

  it("下载返回 404 时移除本地条目但不额外调用忽略接口", async () => {
    vi.mocked(downloadRelayItem).mockRejectedValueOnce(new ApiError("gone", 404));
    await act(async () => {
      root.render(<RelayPanel inbox={{ items: [fileItem], receivedAt: Date.now(), pollError: null }} />);
    });

    await act(async () => { actionButton("下载").click(); });
    await waitFor(() => container.querySelector(".relay-empty") !== null);
    expect(container.querySelector(".relay-item")).toBeNull();
    expect(container.textContent).toContain("这份内容已被忽略或已过期");
    expect(discardRelayItem).not.toHaveBeenCalled();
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
