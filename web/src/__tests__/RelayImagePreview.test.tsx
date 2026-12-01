// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RelayImagePreview from "../RelayImagePreview";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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

describe("RelayImagePreview", () => {
  it("按 Esc 关闭，复制和下载按钮触发回调", async () => {
    const onClose = vi.fn();
    const onCopy = vi.fn();
    const onDownload = vi.fn();
    await act(async () => {
      root.render(
        <RelayImagePreview
          src="blob:preview"
          filename="截图.png"
          busy={false}
          onClose={onClose}
          onCopy={onCopy}
          onDownload={onDownload}
        />,
      );
    });

    const dialog = container.querySelector('[role="dialog"][aria-modal="true"]');
    expect(dialog).toBeTruthy();
    expect(container.textContent).toContain("截图.png");
    const close = container.querySelector('button[aria-label="关闭"]');
    expect(close).toBeTruthy();
    expect(document.activeElement).toBe(close);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    const copy = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("复制图片"));
    const download = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("下载"));
    expect(copy).toBeTruthy();
    expect(download).toBeTruthy();
    await act(async () => { copy!.click(); });
    expect(onCopy).toHaveBeenCalledTimes(1);
    await act(async () => { download!.click(); });
    expect(onDownload).toHaveBeenCalledTimes(1);
  });
});
