// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, pollRelayInbox, RELAY_WAIT_SECONDS } from "../api";
import { useRelayWatcher } from "../relayWatcher";
import type { RelayItem } from "../types";

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  pollRelayInbox: vi.fn(),
}));

const poll = vi.mocked(pollRelayInbox);
const onNew = vi.fn();
const onOpen = vi.fn();
let container: HTMLDivElement;
let root: Root;
let hidden: boolean;

function item(id: string): RelayItem {
  return {
    id,
    kind: "text",
    source: "android",
    target: "web",
    filename: null,
    mime_type: null,
    size: 5,
    created_at: "2026-12-01T00:00:00Z",
    expires_at: "2026-12-01T00:10:00Z",
    expires_in: 600,
    text: "hello",
  };
}

function Harness({ enabled, relayOpen }: { enabled: boolean; relayOpen: boolean }) {
  const inbox = useRelayWatcher({ enabled, relayOpen, onNew, onOpen });
  return createElement("div", {}, inbox.items.map(({ id }) => id).join(","));
}

async function render(enabled = true, relayOpen = false): Promise<void> {
  await act(async () => { root.render(createElement(Harness, { enabled, relayOpen })); });
}

async function setHidden(value: boolean): Promise<void> {
  await act(async () => {
    hidden = value;
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  onNew.mockClear();
  onOpen.mockClear();
  hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Notification", undefined);
  poll.mockReset().mockImplementation((_wait, _known, signal) => new Promise((resolve) => {
    signal?.addEventListener("abort", () => resolve([]), { once: true });
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("传输提醒轮询", () => {
  it("首轮立即读取基线，已有内容不会提醒", async () => {
    poll.mockResolvedValueOnce([item("old")]);
    await render();

    expect(poll).toHaveBeenNthCalledWith(1, 0, [], expect.any(AbortSignal));
    expect(poll).toHaveBeenNthCalledWith(2, RELAY_WAIT_SECONDS, ["old"], expect.any(AbortSignal));
    expect(container.textContent).toBe("old");
    expect(onNew).not.toHaveBeenCalled();
  });

  it("空基线后只报告新出现的 ID，顺序变化和取走不重复提醒", async () => {
    poll.mockResolvedValueOnce([])
      .mockResolvedValueOnce([item("a"), item("b")])
      .mockResolvedValueOnce([item("b"), item("a")])
      .mockResolvedValueOnce([item("b")]);
    await render();

    expect(onNew).toHaveBeenCalledExactlyOnceWith(2);
    expect(container.textContent).toBe("b");
  });

  it("禁用时不轮询，禁用正在运行的轮询会取消请求", async () => {
    await render(false);
    expect(poll).not.toHaveBeenCalled();
    await render();
    const signal = poll.mock.calls[0][2];
    await render(false);
    expect(signal?.aborted).toBe(true);
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it("收到 401 后不重试，切回可见也不会重开轮询", async () => {
    vi.useFakeTimers();
    poll.mockRejectedValueOnce(new ApiError("Unauthorized", 401));
    await render();
    await setHidden(true);
    await setHidden(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });

    expect(poll).toHaveBeenCalledTimes(1);
    expect(onNew).not.toHaveBeenCalled();
  });

  it("没有权限时隐藏会取消请求，恢复可见后沿用基线", async () => {
    poll.mockResolvedValueOnce([]);
    await render();
    const signal = poll.mock.calls[1][2];
    await setHidden(true);
    expect(signal?.aborted).toBe(true);
    expect(poll).toHaveBeenCalledTimes(2);

    poll.mockResolvedValueOnce([item("new")]);
    await setHidden(false);
    expect(poll).toHaveBeenNthCalledWith(3, RELAY_WAIT_SECONDS, [], expect.any(AbortSignal));
    expect(onNew).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("传输页打开时沿用当前请求和收件箱，不累加应用内未读", async () => {
    let receive: (items: RelayItem[]) => void = () => undefined;
    poll.mockResolvedValueOnce([])
      .mockImplementationOnce(() => new Promise((resolve) => { receive = resolve; }));
    await render();
    const signal = poll.mock.calls[1][2];
    await render(true, true);
    expect(poll).toHaveBeenCalledTimes(2);
    expect(signal?.aborted).toBe(false);

    await act(async () => receive([item("read")]));
    await render();
    expect(poll).toHaveBeenCalledTimes(3);
    expect(onNew).not.toHaveBeenCalled();
    expect(container.textContent).toBe("read");
  });

  it("标签页隐藏且已授权时发送桌面通知，点击后聚焦并打开传输页", async () => {
    const notice = { close: vi.fn(), onclick: () => undefined };
    const DesktopNotification = Object.assign(vi.fn(function () { return notice; }), { permission: "granted" });
    vi.stubGlobal("Notification", DesktopNotification);
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    hidden = true;
    poll.mockResolvedValueOnce([]).mockResolvedValueOnce([item("new")]);
    await render();

    expect(onNew).toHaveBeenCalledExactlyOnceWith(1);
    expect(DesktopNotification).toHaveBeenCalledExactlyOnceWith("MemoIsle", { body: "收到新的传输内容" });
    notice.onclick();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(notice.close).toHaveBeenCalledTimes(1);
  });
});
