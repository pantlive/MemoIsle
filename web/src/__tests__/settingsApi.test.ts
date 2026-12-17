// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { testModelConnection } from "../api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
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
