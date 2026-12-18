// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, listModelSettings, testModelConnection } from "../api";
import { useModelConnectionWatcher } from "../modelConnectionWatcher";
import type { ModelConnectionWatcher } from "../modelConnectionWatcher";
import type { ModelProvider, ModelSetting } from "../types";

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  listModelSettings: vi.fn(),
  testModelConnection: vi.fn(),
}));

const listSettings = vi.mocked(listModelSettings);
const testConnection = vi.mocked(testModelConnection);

let container: HTMLDivElement;
let root: Root;
let latest: ModelConnectionWatcher;

function setting(
  provider: ModelProvider,
  patch: Partial<ModelSetting> = {},
): ModelSetting {
  return {
    provider,
    model: "test-model",
    base_url: "https://api.example.com",
    default_base_url: "https://api.example.com",
    custom_base_url: null,
    enabled: true,
    has_api_key: true,
    key_hint: "••••1234",
    credential_source: "account",
    has_custom_settings: true,
    error: null,
    min_confidence: 0.5,
    default_min_confidence: 0.5,
    ...patch,
  };
}

function Harness({
  enabled = true,
  settingsOpen = false,
}: {
  enabled?: boolean;
  settingsOpen?: boolean;
}) {
  latest = useModelConnectionWatcher({ enabled, settingsOpen });
  return createElement(
    "div",
    {},
    latest.failures.map(({ provider, message }) => `${provider}:${message}`).join("|"),
  );
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function render(enabled = true): Promise<void> {
  await act(async () => { root.render(createElement(Harness, { enabled })); });
  await flush();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  listSettings.mockReset().mockResolvedValue([]);
  testConnection.mockReset().mockResolvedValue({
    provider: "deepseek",
    model: "test-model",
    message: "连接正常",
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

describe("模型服务连接提醒", () => {
  it("只测试已启用且有密钥的服务，且不传表单 body", async () => {
    listSettings.mockResolvedValue([
      setting("deepseek"),
      setting("jev", { enabled: false }),
    ]);
    await render();

    expect(testConnection).toHaveBeenCalledTimes(1);
    expect(testConnection).toHaveBeenCalledWith("deepseek");
    expect(container.textContent).toBe("");
  });

  it("单独启用本机翻译不会触发远程连接提醒", async () => {
    listSettings.mockResolvedValue([
      setting("deepseek", { enabled: false, local_enabled: true }),
    ]);
    await render();
    expect(testConnection).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");
  });

  it("服务端返回 400 时提醒，并带上后端整理过的文案", async () => {
    listSettings.mockResolvedValue([setting("deepseek")]);
    testConnection.mockRejectedValueOnce(
      new ApiError("模型响应超时，请稍后重试或检查服务连接", 400),
    );
    await render();

    expect(container.textContent).toBe(
      "deepseek:模型响应超时，请稍后重试或检查服务连接",
    );
  });

  it("网络错误或 500 不提醒：连不上的是自己的后端", async () => {
    listSettings.mockResolvedValue([setting("deepseek"), setting("jev")]);
    testConnection
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new ApiError("服务器错误", 500));
    await render();

    expect(testConnection).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe("");
  });

  it("全部成功时不提醒", async () => {
    listSettings.mockResolvedValue([setting("deepseek"), setting("jev")]);
    await render();

    expect(testConnection).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe("");
  });

  it("读取设置失败时不提醒", async () => {
    listSettings.mockRejectedValue(new ApiError("服务器错误", 500));
    await render();

    expect(testConnection).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");
  });

  it("停用时既不读取设置也不测试", async () => {
    await render(false);

    expect(listSettings).not.toHaveBeenCalled();
    expect(testConnection).not.toHaveBeenCalled();
  });

  it("recheck 只重测失败项，恢复后提醒消失", async () => {
    listSettings.mockResolvedValue([setting("deepseek"), setting("jev")]);
    testConnection.mockImplementation(async (provider) => {
      if (provider === "jev") throw new ApiError("模型响应超时", 400);
      return { provider, model: "test-model", message: "连接正常" };
    });
    await render();
    expect(container.textContent).toBe("jev:模型响应超时");

    testConnection.mockReset().mockResolvedValue({
      provider: "jev",
      model: "test-model",
      message: "连接正常",
    });
    await act(async () => { latest.recheck(); });
    await flush();

    expect(testConnection).toHaveBeenCalledTimes(1);
    expect(testConnection).toHaveBeenCalledWith("jev");
    expect(container.textContent).toBe("");
  });

  it("关闭设置后重测时，已停用或移除密钥的服务不再测试", async () => {
    listSettings.mockResolvedValue([setting("deepseek"), setting("jev")]);
    testConnection.mockImplementation(async (provider) => {
      if (provider === "jev") throw new ApiError("模型响应超时", 400);
      return { provider, model: "test-model", message: "连接正常" };
    });
    await render();
    expect(container.textContent).toBe("jev:模型响应超时");

    // 用户停用了 Jev 并关闭设置弹窗。
    listSettings.mockResolvedValue([setting("jev", { enabled: false })]);
    testConnection.mockClear();
    await act(async () => { latest.recheck(); });
    await flush();

    expect(testConnection).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");
  });

  it("设置弹窗从打开变为关闭时自动重测失败项，重新打开不重测", async () => {
    listSettings.mockResolvedValue([setting("deepseek")]);
    testConnection.mockRejectedValue(new ApiError("密钥无效", 400));
    await act(async () => {
      root.render(createElement(Harness, { settingsOpen: true }));
    });
    await flush();
    expect(container.textContent).toBe("deepseek:密钥无效");

    // 用户改好配置后关闭设置：失败项重测一次。
    testConnection.mockReset().mockResolvedValue({
      provider: "deepseek",
      model: "test-model",
      message: "连接正常",
    });
    await act(async () => {
      root.render(createElement(Harness, { settingsOpen: false }));
    });
    await flush();
    expect(testConnection).toHaveBeenCalledTimes(1);
    expect(testConnection).toHaveBeenCalledWith("deepseek");
    expect(container.textContent).toBe("");

    // 再次打开设置不会触发测试，避免反复产生费用。
    await act(async () => {
      root.render(createElement(Harness, { settingsOpen: true }));
    });
    await flush();
    expect(testConnection).toHaveBeenCalledTimes(1);
  });

  it("dismiss 清空当前提醒，本次加载内不再显示", async () => {
    listSettings.mockResolvedValue([setting("deepseek")]);
    testConnection.mockRejectedValueOnce(new ApiError("密钥无效", 400));
    await render();
    expect(container.textContent).toBe("deepseek:密钥无效");

    await act(async () => { latest.dismiss(); });
    await flush();

    expect(container.textContent).toBe("");
    expect(testConnection).toHaveBeenCalledTimes(1);
  });

  it("组件卸载后不再更新状态", async () => {
    listSettings.mockResolvedValue([setting("deepseek")]);
    let reject: (error: unknown) => void = () => undefined;
    testConnection.mockImplementation(() => new Promise((_resolve, rejectFn) => {
      reject = rejectFn;
    }));
    await render();
    await act(async () => root.unmount());
    await act(async () => {
      reject(new ApiError("模型响应超时", 400));
      await Promise.resolve();
    });
    // 没有 act 警告、也没有抛错即可；重新挂载后仍是干净的初始状态。
    root = createRoot(container);
    listSettings.mockResolvedValue([]);
    await render();
    expect(container.textContent).toBe("");
  });
});
