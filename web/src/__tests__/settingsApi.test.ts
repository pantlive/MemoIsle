// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { listLocalModelsViaExtension, testLocalModelViaExtension, testModelConnection } from "../api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("模型连接测试接口", () => {
  it("不传 payload 时不发送 body，使用已保存的配置", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse({
        provider: "deepseek",
        model: "test-model",
        message: "连接正常",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await testModelConnection("deepseek");

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
  });

  it("传 payload 时按表单内容测试，保持原有行为", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse({
        provider: "jev",
        model: "test-model",
        message: "连接正常",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await testModelConnection("jev", {
      model: "jev-1.13.0",
      enabled: true,
      api_key: "example-key",
    });

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({
      model: "jev-1.13.0",
      enabled: true,
      api_key: "example-key",
    });
  });
});

describe("本机连接测试消息", () => {
  it("忽略无关回包，收到扩展确认后继续等待本机推理", async () => {
    vi.useFakeTimers();
    const post = vi.spyOn(window, "postMessage").mockImplementation(() => {});
    const result = testLocalModelViaExtension("http://localhost/v1", "local");
    const { requestId } = post.mock.calls[0][0] as { requestId: string };
    function reply(type: string, id: string, ok: boolean): void {
      window.dispatchEvent(new MessageEvent("message", {
        source: window, origin: window.location.origin,
        data: { source: "memoisle-extension", type, requestId: id, ok },
      }));
    }
    reply("local-model-test-started", requestId, true);
    reply("local-model-test-result", "other", false);
    await vi.advanceTimersByTimeAsync(3000);
    reply("local-model-test-result", requestId, true);
    expect((await result).ok).toBe(true);
  });

  it("扩展未响应时提示安装", async () => {
    vi.useFakeTimers();
    vi.spyOn(window, "postMessage").mockImplementation(() => {});
    const result = testLocalModelViaExtension("http://localhost/v1", "local");
    await vi.advanceTimersByTimeAsync(1500);
    expect((await result).message).toContain("需要安装 MemoIsle 扩展");
  });
});

describe("获取本机模型消息", () => {
  it("忽略其他请求的回包并返回模型列表", async () => {
    vi.useFakeTimers();
    const post = vi.spyOn(window, "postMessage").mockImplementation(() => {});
    const result = listLocalModelsViaExtension("http://localhost/v1");
    const { requestId } = post.mock.calls[0][0] as { requestId: string };
    function reply(type: string, id: string, extra: object): void {
      window.dispatchEvent(new MessageEvent("message", {
        source: window, origin: window.location.origin,
        data: { source: "memoisle-extension", type, requestId: id, ...extra },
      }));
    }
    reply("local-models-started", requestId, {});
    reply("local-models-result", "other", { ok: true, models: ["x"] });
    await vi.advanceTimersByTimeAsync(3000);
    reply("local-models-result", requestId, { ok: true, models: ["a", 1, "b"] });
    expect(await result).toEqual({ ok: true, models: ["a", "b"], message: "" });
  });

  it("扩展未响应时提示安装", async () => {
    vi.useFakeTimers();
    vi.spyOn(window, "postMessage").mockImplementation(() => {});
    const result = listLocalModelsViaExtension("http://localhost/v1");
    await vi.advanceTimersByTimeAsync(1500);
    expect((await result).message).toContain("需要安装 MemoIsle 扩展");
  });
});
