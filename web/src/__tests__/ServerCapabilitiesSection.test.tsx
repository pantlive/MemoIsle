// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getServerCapabilities } from "../api";
import ServerCapabilitiesSection from "../ServerCapabilitiesSection";

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  getServerCapabilities: vi.fn(),
}));

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.mocked(getServerCapabilities).mockReset();
});

describe("ServerCapabilitiesSection", () => {
  it("列出不支持的功能及原因，转写显示暂未支持", async () => {
    vi.mocked(getServerCapabilities).mockResolvedValue([
      {
        key: "image_ocr",
        supported: false,
        status: "disabled",
        reason: "未启用图片文字识别，需设置 MEMOISLE_IMAGE_OCR_PROVIDER",
      },
      {
        key: "speech_transcription",
        supported: false,
        status: "not_implemented",
        reason: "服务端暂未提供语音转写，Web 用浏览器识别，安卓用设备端识别",
      },
      { key: "tts", supported: true, status: "available", reason: "" },
    ]);
    act(() => root.render(<ServerCapabilitiesSection />));
    await flush();

    const text = container.textContent ?? "";
    expect(text).toContain("服务端功能");
    expect(text).toContain("图片文字识别");
    expect(text).toContain("未启用");
    expect(text).toContain("MEMOISLE_IMAGE_OCR_PROVIDER");
    expect(text).toContain("语音转写");
    expect(text).toContain("暂未支持");
    expect(text).toContain("当前浏览器也不支持自动转写");
    expect(text).toContain("可用");
    const badges = Array.from(
      container.querySelectorAll(".server-capability-badge"),
    ).map((node) => node.className);
    expect(badges).toEqual([
      "server-capability-badge disabled",
      "server-capability-badge not_implemented",
      "server-capability-badge available",
    ]);
  });

  it("浏览器支持语音识别时说明会在本机转写", async () => {
    vi.stubGlobal("webkitSpeechRecognition", class {});
    vi.mocked(getServerCapabilities).mockResolvedValue([
      {
        key: "speech_transcription",
        supported: false,
        status: "not_implemented",
        reason: "服务端暂未提供语音转写",
      },
    ]);
    act(() => root.render(<ServerCapabilitiesSection />));
    await flush();
    expect(container.textContent).toContain("当前浏览器支持自动转写");
  });

  it("请求失败时显示提示并可重试", async () => {
    vi.mocked(getServerCapabilities)
      .mockRejectedValueOnce(new Error("网络错误"))
      .mockResolvedValueOnce([]);
    act(() => root.render(<ServerCapabilitiesSection />));
    await flush();

    const alert = container.querySelector("[role=alert]");
    expect(alert?.textContent).toContain("服务端功能读取失败：网络错误");
    const retry = alert?.querySelector("button");
    expect(retry).not.toBeNull();
    act(() => retry?.click());
    await flush();
    expect(getServerCapabilities).toHaveBeenCalledTimes(2);
    expect(container.querySelector("[role=alert]")).toBeNull();
  });
});
