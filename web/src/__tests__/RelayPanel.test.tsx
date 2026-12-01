// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadRelayItem, pollRelayInbox, previewRelayItem } from "../api";
import RelayPanel from "../RelayPanel";
import type { RelayItem } from "../types";

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  pollRelayInbox: vi.fn(),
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

function hangUntilAbort<T>(signal?: AbortSignal): Promise<T> {
  return new Promise((_resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("The operation was aborted.", "AbortError"));
      return;
    }
    const onAbort = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new DOMException("The operation was aborted.", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort);
  });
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
  vi.mocked(previewRelayItem).mockResolvedValue(new Blob(["png"], { type: "image/png" }));
  vi.mocked(downloadRelayItem).mockResolvedValue(new Blob(["png"], { type: "image/png" }));
  let firstPoll = true;
  vi.mocked(pollRelayInbox).mockImplementation(async (_wait, _known, signal) => {
    if (firstPoll) {
      firstPoll = false;
      return [imageItem];
    }
    return hangUntilAbort(signal);
  });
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
    await act(async () => { root.render(<RelayPanel />); });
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
});
