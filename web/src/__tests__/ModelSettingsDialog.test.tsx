// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getBrowserHistorySettings,
  getInvitations,
  getTranslationSettings,
  listModelSettings,
  saveModelSetting,
  testLocalModelViaExtension,
  saveTranslationSettings,
} from "../api";
import ModelSettingsDialog from "../ModelSettingsDialog";
import type { ModelSetting, TranslationSetting } from "../types";

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  listModelSettings: vi.fn(),
  saveModelSetting: vi.fn(),
  testLocalModelViaExtension: vi.fn(),
  getInvitations: vi.fn(),
  getBrowserHistorySettings: vi.fn(),
  getTranslationSettings: vi.fn(),
  saveTranslationSettings: vi.fn(),
  getServerCapabilities: vi.fn().mockResolvedValue([]),
}));

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(listModelSettings).mockResolvedValue([]);
  vi.mocked(getInvitations).mockResolvedValue({
    remaining: 1,
    created_at: null,
    used_at: null,
    used_by_label: null,
  });
  vi.mocked(getBrowserHistorySettings).mockResolvedValue({
    extended_search_enabled: false,
  });
  vi.mocked(getTranslationSettings).mockResolvedValue({
    word_provider: "youdao",
    text_provider: "deepseek",
  });
  vi.mocked(saveTranslationSettings).mockImplementation(
    async (payload: TranslationSetting) => payload,
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ModelSettingsDialog 划词翻译", () => {
  async function renderSettings(): Promise<void> {
    act(() => {
      root.render(
        <ModelSettingsDialog
          themePreference="system"
          onThemeChange={vi.fn()}
          languagePreference="zh"
          onLanguageChange={vi.fn()}
          onClose={vi.fn()}
          accountEmail="user@example.com"
          onPasswordChanged={vi.fn()}
        />,
      );
    });
    await flush();
  }

  it("本机测试只使用未保存的本机输入，保存后保留两套设置", async () => {
    const saved: ModelSetting = {
      provider: "deepseek", model: "remote", enabled: true,
      base_url: "https://example.com/v1", default_base_url: "https://example.com/v1",
      custom_base_url: null, has_api_key: true, key_hint: "", credential_source: "account",
      has_custom_settings: true, error: null, min_confidence: 0.7, default_min_confidence: 0.7,
    };
    const local = {
      local_enabled: true, local_model: "local", local_base_url: "http://localhost:11434/v1",
    };
    vi.mocked(listModelSettings).mockResolvedValue([saved, { ...saved, provider: "jev" }]);
    vi.mocked(testLocalModelViaExtension).mockResolvedValue({ ok: true, message: "本机测试成功" });
    vi.mocked(saveModelSetting).mockResolvedValue({ ...saved, ...local });
    await renderSettings();
    expect(container.querySelectorAll(".local-model-settings")).toHaveLength(1);
    const section = container.querySelector(".local-model-settings")!;
    const [toggle, url, model] = section.querySelectorAll("input");
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      toggle.click();
      setValue.call(url, local.local_base_url);
      url.dispatchEvent(new Event("input", { bubbles: true }));
      setValue.call(model, local.local_model);
      model.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => section.querySelector("button")!.click());
    expect(testLocalModelViaExtension).toHaveBeenCalledWith(local.local_base_url, local.local_model);
    expect(container.textContent).toContain("本机测试成功");
    expect(saveModelSetting).not.toHaveBeenCalled();
    await act(async () => {
      section.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(saveModelSetting).toHaveBeenCalledWith("deepseek", {
      model: "remote", enabled: true, base_url: null, min_confidence: 0.7, ...local,
    });
    expect(toggle.checked).toBe(true);
    expect(model.value).toBe(local.local_model);
    expect(url.value).toBe(local.local_base_url);
  });

  it("展示单词和句子渠道，并在切换后立即保存", async () => {
    await renderSettings();
    expect(container.textContent).toContain("划词翻译");
    expect(container.textContent).toContain("DeepSeek 或 Jev 需要先在上方启用");
    const wordSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="单词渠道"]',
    );
    const textSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="句子渠道"]',
    );
    expect(wordSelect?.value).toBe("youdao");
    expect(textSelect?.value).toBe("deepseek");

    await act(async () => {
      wordSelect!.value = "deepseek";
      wordSelect!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(saveTranslationSettings).toHaveBeenCalledWith({
      word_provider: "deepseek",
      text_provider: "deepseek",
    });

    await act(async () => {
      textSelect!.value = "jev";
      textSelect!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(saveTranslationSettings).toHaveBeenCalledWith({
      word_provider: "deepseek",
      text_provider: "jev",
    });
  });
});
