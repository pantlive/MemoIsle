// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { detectBrowserExtensionVersion } from "../api/client";
import {
  compareExtensionVersions,
  dismissExtensionUpdate,
  EXTENSION_UPDATE_DISMISSED_STORAGE_KEY,
  latestExtensionVersion,
  readDismissedExtensionUpdateVersion,
  shouldPromptExtensionUpdate,
} from "../extensionVersion";

type ExtensionMessage = {
  source?: string;
  type?: string;
  requestId?: string;
  version?: string;
  ok?: boolean;
};

function dispatchExtensionMessage(message: ExtensionMessage): void {
  window.dispatchEvent(new MessageEvent("message", {
    source: window,
    origin: window.location.origin,
    data: { source: "memoisle-extension", ...message },
  }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("扩展版本更新提示", () => {
  it("按数字比较版本，缺少的位按 0 处理", () => {
    expect(compareExtensionVersions("0.5.10", "0.5.9")).toBeGreaterThan(0);
    expect(compareExtensionVersions("0.5.3", "0.5.3.0")).toBe(0);
    expect(compareExtensionVersions("0.6", "0.5.99")).toBeGreaterThan(0);
    expect(compareExtensionVersions("1.0.0", "1")).toBe(0);
  });

  it("旧版和 legacy 需要提示，最新版本与已忽略版本不提示", () => {
    const latest = latestExtensionVersion();
    expect(shouldPromptExtensionUpdate("legacy", null)).toBe(true);
    expect(shouldPromptExtensionUpdate("0.5.2", null)).toBe(true);
    expect(shouldPromptExtensionUpdate(latest, null)).toBe(false);
    expect(shouldPromptExtensionUpdate("0.5.2", latest)).toBe(false);
  });

  it("发布版本提高后，会再次提示之前被忽略的旧版本", () => {
    expect(compareExtensionVersions(latestExtensionVersion(), "0.5.2")).toBeGreaterThan(0);
    expect(shouldPromptExtensionUpdate("0.5.2", "0.5.2")).toBe(true);
  });

  it("读取并保存被忽略的版本号", () => {
    expect(readDismissedExtensionUpdateVersion()).toBeNull();
    dismissExtensionUpdate(latestExtensionVersion());
    expect(localStorage.getItem(EXTENSION_UPDATE_DISMISSED_STORAGE_KEY)).toBe(
      latestExtensionVersion(),
    );
    expect(readDismissedExtensionUpdateVersion()).toBe(latestExtensionVersion());
  });
});

describe("扩展版本检测", () => {
  it("收到版本回答时返回已安装版本", async () => {
    vi.spyOn(window, "postMessage").mockImplementation((rawMessage) => {
      const message = rawMessage as ExtensionMessage;
      if (message.type === "request-extension-info") {
        dispatchExtensionMessage({
          type: "extension-info",
          requestId: message.requestId,
          version: "0.5.4",
        });
      }
    });

    await expect(detectBrowserExtensionVersion()).resolves.toBe("0.5.4");
  });

  it("无版本回答但能同步凭证时识别为 legacy", async () => {
    vi.useFakeTimers();
    localStorage.setItem("memoisle_access_token", "test-token");
    const sentMessages: ExtensionMessage[] = [];
    vi.spyOn(window, "postMessage").mockImplementation((rawMessage) => {
      const message = rawMessage as ExtensionMessage;
      sentMessages.push(message);
      if (message.type === "set-access-token" && message.requestId) {
        dispatchExtensionMessage({
          type: "access-token-synced",
          requestId: message.requestId,
          ok: true,
        });
      }
    });

    const detection = detectBrowserExtensionVersion();
    await vi.advanceTimersByTimeAsync(1_500);
    const detectedVersion = await detection;
    expect(sentMessages.map(({ type }) => type)).toContain("set-access-token");
    expect(detectedVersion).toBe("legacy");
  });

  it("无版本回答且没有可同步凭证时视为未安装", async () => {
    vi.useFakeTimers();
    const postMessage = vi.spyOn(window, "postMessage").mockImplementation(() => {});

    const detection = detectBrowserExtensionVersion();
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(detection).resolves.toBeNull();
    expect(postMessage).toHaveBeenCalledTimes(1);
  });
});
