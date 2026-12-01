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

  it("点放大后 transform 为 1.25 倍，还原回到 1，双击切到 2 倍", async () => {
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <RelayImagePreview
          src="blob:preview"
          filename="截图.png"
          busy={false}
          onClose={onClose}
          onCopy={vi.fn()}
          onDownload={vi.fn()}
        />,
      );
    });

    const image = () => container.querySelector<HTMLImageElement>(".relay-preview-image")!;
    expect(image().style.transform).toContain("scale(1)");
    expect(image().style.transform).not.toContain("scale(1.25)");
    expect(container.textContent).toContain("100%");

    const zoomIn = container.querySelector<HTMLButtonElement>('button[aria-label="放大"]')!;
    const reset = container.querySelector<HTMLButtonElement>('button[aria-label="还原"]')!;
    expect(reset.disabled).toBe(true);
    await act(async () => { zoomIn.click(); });
    expect(image().style.transform).toContain("scale(1.25)");
    expect(container.textContent).toContain("125%");
    expect(reset.disabled).toBe(false);

    await act(async () => { reset.click(); });
    expect(image().style.transform).toContain("scale(1)");
    expect(image().style.transform).not.toContain("scale(1.25)");
    expect(container.textContent).toContain("100%");

    await act(async () => {
      container.querySelector(".relay-preview-stage")!.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, cancelable: true }),
      );
    });
    expect(image().style.transform).toContain("scale(2)");
    expect(container.textContent).toContain("200%");
  });

  it("关闭再打开同一预览时倍数重置，键盘 + / 0 也能缩放", async () => {
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <RelayImagePreview
          src="blob:preview-a"
          filename="截图.png"
          busy={false}
          onClose={onClose}
          onCopy={vi.fn()}
          onDownload={vi.fn()}
        />,
      );
    });
    const image = () => container.querySelector<HTMLImageElement>(".relay-preview-image")!;
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "+" }));
    });
    expect(image().style.transform).toContain("scale(1.25)");

    await act(async () => {
      root.render(
        <RelayImagePreview
          src="blob:preview-b"
          filename="另一张.png"
          busy={false}
          onClose={onClose}
          onCopy={vi.fn()}
          onDownload={vi.fn()}
        />,
      );
    });
    expect(image().style.transform).toContain("scale(1)");
    expect(image().style.transform).not.toContain("scale(1.25)");
    expect(container.textContent).toContain("100%");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "=" }));
    });
    expect(image().style.transform).toContain("scale(1.25)");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "0" }));
    });
    expect(image().style.transform).not.toContain("scale(1.25)");
  });
});
