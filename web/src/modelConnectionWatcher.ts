import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, listModelSettings, testModelConnection } from "./api";
import type { ModelProvider, ModelSetting } from "./types";

export type ModelConnectionFailure = {
  provider: ModelProvider;
  /** 后端整理过的安全文案，可直接展示给用户。 */
  message: string;
};

type ModelConnectionWatcherOptions = {
  /** 登录后才测试；未登录时不发请求，也不显示提醒。 */
  enabled: boolean;
  /** 设置弹窗是否打开；由打开变为关闭时只重测失败项。 */
  settingsOpen?: boolean;
};

export type ModelConnectionWatcher = {
  failures: ModelConnectionFailure[];
  /** 只重测当前失败的服务，例如关闭设置弹窗之后。 */
  recheck: () => void;
  /** 本次加载内不再显示提醒。 */
  dismiss: () => void;
};

function testableProviders(settings: readonly ModelSetting[]): ModelProvider[] {
  return settings
    .filter((setting) => setting.enabled && setting.has_api_key)
    .map((setting) => setting.provider);
}

/** 测试一个已启用的服务；只有模型接口本身失败才算连接故障。 */
async function testProvider(
  provider: ModelProvider,
): Promise<ModelConnectionFailure | null> {
  try {
    // 不传 body：测试已保存（或服务器默认）的配置，不读取表单输入。
    await testModelConnection(provider);
    return null;
  } catch (error) {
    // 400 才是模型服务自己失败（后端把上游错误整理进 detail）。
    // 网络中断、401、5xx 说明连不上的是自己的后端，静默跳过，避免误报。
    if (error instanceof ApiError && error.status === 400) {
      return { provider, message: error.message };
    }
    return null;
  }
}

function failuresOf(
  results: PromiseSettledResult<ModelConnectionFailure | null>[],
): ModelConnectionFailure[] {
  return results.flatMap((result) =>
    result.status === "fulfilled" && result.value ? [result.value] : [],
  );
}

function testProviders(providers: readonly ModelProvider[]): Promise<ModelConnectionFailure[]> {
  return Promise.allSettled(providers.map((provider) => testProvider(provider)))
    .then(failuresOf);
}

/**
 * 打开 Web 时自动测试已启用的模型服务，失败就在主界面提醒。
 * 每次页面加载每个服务最多测试一次（关闭设置后的重测除外），
 * 避免窗口获得焦点或重新渲染时反复产生 API 费用。
 */
export function useModelConnectionWatcher({
  enabled,
  settingsOpen = false,
}: ModelConnectionWatcherOptions): ModelConnectionWatcher {
  const [failures, setFailures] = useState<ModelConnectionFailure[]>([]);
  const failuresRef = useRef<ModelConnectionFailure[]>([]);
  failuresRef.current = failures;
  // 开发环境的 StrictMode 会挂载两次；用 ref 记住已测试过，避免重复计费。
  const startedRef = useRef(false);
  const mountedRef = useRef(true);
  const settingsWasOpenRef = useRef(settingsOpen);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled || startedRef.current) return;
    startedRef.current = true;
    void listModelSettings()
      .then((settings) => testProviders(testableProviders(settings)))
      .then((found) => {
        if (mountedRef.current) setFailures(found);
      })
      .catch(() => {
        // 读取设置失败说明后端不可用，不是模型故障，不提醒。
      });
  }, [enabled]);

  const recheck = useCallback(() => {
    const pending = failuresRef.current;
    if (pending.length === 0) return;
    // 先重新读取设置：刚停用或移除了密钥的服务不再测试，提醒也随之消失。
    void listModelSettings()
      .then((settings) => {
        const testable = new Set(testableProviders(settings));
        return testProviders(
          pending
            .map((failure) => failure.provider)
            .filter((provider) => testable.has(provider)),
        );
      })
      .then((found) => {
        if (mountedRef.current) setFailures(found);
      })
      .catch(() => {
        // 后端仍不可用：保留现有提醒，等下次关闭设置再试。
      });
  }, []);

  useEffect(() => {
    // 关掉设置后重测失败项：用户可能刚改好配置，提醒应随之消失。
    const wasOpen = settingsWasOpenRef.current;
    settingsWasOpenRef.current = settingsOpen;
    if (wasOpen && !settingsOpen) recheck();
  }, [recheck, settingsOpen]);

  const dismiss = useCallback(() => {
    setFailures([]);
  }, []);

  return { failures, recheck, dismiss };
}
