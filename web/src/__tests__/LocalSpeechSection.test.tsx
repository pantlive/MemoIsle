// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import LocalSpeechSection from "../LocalSpeechSection";
import { cancelLocalSpeechDownload, resetLocalSpeechDownload } from "../localSpeech/assetDownload";
import {
  deleteLocalSpeechAssets,
  downloadLocalSpeechAssets,
  hasLocalSpeechAssets,
  isLocalSpeechSupported,
  LocalSpeechDownloadError,
} from "../localSpeech/assets";
import { readLocalSpeechEnabled, saveLocalSpeechEnabled } from "../localSpeech/preference";

vi.mock("../localSpeech/assets", async (importOriginal) => ({
  ...await importOriginal<typeof import("../localSpeech/assets")>(),
  isLocalSpeechSupported: vi.fn(),
  hasLocalSpeechAssets: vi.fn(),
  downloadLocalSpeechAssets: vi.fn(),
  deleteLocalSpeechAssets: vi.fn(),
}));

let container: HTMLDivElement;
let root: Root;
let downloaded = false;

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  });
}

async function render(): Promise<void> {
  act(() => root.render(<LocalSpeechSection />));
  await flush();
}

function button(label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find((item) => item.textContent === label);
}

async function click(label: string): Promise<void> {
  act(() => button(label)!.click());
  await flush();
}

const checkbox = () => container.querySelector<HTMLInputElement>("input[type=checkbox]");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  downloaded = false;
  resetLocalSpeechDownload();
  vi.mocked(isLocalSpeechSupported).mockReset().mockReturnValue(true);
  vi.mocked(hasLocalSpeechAssets).mockReset().mockImplementation(async () => downloaded);
  vi.mocked(downloadLocalSpeechAssets).mockReset().mockImplementation(async () => { downloaded = true; });
  vi.mocked(deleteLocalSpeechAssets).mockReset().mockImplementation(async () => { downloaded = false; });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("LocalSpeechSection", () => {
  it("打开设置不下载；点击后才下载并启用", async () => {
    await render();
    expect(downloadLocalSpeechAssets).not.toHaveBeenCalled();
    expect(container.textContent).toContain("40 MB");
    expect(container.textContent).toContain("GPL-3.0");
    await click("下载并启用");
    expect(readLocalSpeechEnabled()).toBe(true);
    expect(checkbox()?.checked).toBe(true);
    expect(container.textContent).toContain("本地识别已启用");
  });

  it("关闭再启用不重新下载，删除后回到未下载", async () => {
    downloaded = true;
    await render();
    act(() => checkbox()!.click());
    expect(readLocalSpeechEnabled()).toBe(true);
    act(() => checkbox()!.click());
    expect(readLocalSpeechEnabled()).toBe(false);
    act(() => checkbox()!.click());
    expect(downloadLocalSpeechAssets).not.toHaveBeenCalled();
    await click("删除本机模型");
    expect(readLocalSpeechEnabled()).toBe(false);
    expect(button("下载并启用")).toBeDefined();
  });

  it("关闭设置后下载继续，重新打开能看到进度，取消后可再次下载", async () => {
    vi.mocked(downloadLocalSpeechAssets).mockImplementation(({ signal, onProgress }) => {
      onProgress(20_000_000);
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    });
    await render();
    await click("下载并启用");
    act(() => root.unmount());
    root = createRoot(container);
    await render();
    expect(container.querySelector("progress")?.getAttribute("value")).toBe("20000000");
    act(() => cancelLocalSpeechDownload());
    await flush();
    expect(container.querySelector("progress")).toBeNull();
    expect(readLocalSpeechEnabled()).toBe(false);
    expect(button("下载并启用")).toBeDefined();
  });

  it("下载失败不启用，并可重试", async () => {
    vi.mocked(downloadLocalSpeechAssets)
      .mockRejectedValueOnce(new LocalSpeechDownloadError("checksum", "bad"));
    await render();
    await click("下载并启用");
    expect(container.textContent).toContain("校验未通过");
    expect(readLocalSpeechEnabled()).toBe(false);
    await click("下载并启用");
    expect(readLocalSpeechEnabled()).toBe(true);
  });

  it("模型被浏览器清理后给出提示，并且可以直接关闭", async () => {
    saveLocalSpeechEnabled(true);
    await render();
    expect(container.textContent).toContain("模型文件已被浏览器清理");
    act(() => checkbox()!.click());
    expect(readLocalSpeechEnabled()).toBe(false);
    expect(container.textContent).not.toContain("模型文件已被浏览器清理");
  });

  it("浏览器不支持时只说明原因", async () => {
    vi.mocked(isLocalSpeechSupported).mockReturnValue(false);
    await render();
    expect(container.textContent).toContain("当前浏览器无法运行本地识别");
    expect(container.querySelector("button")).toBeNull();
    expect(hasLocalSpeechAssets).not.toHaveBeenCalled();
  });
});
