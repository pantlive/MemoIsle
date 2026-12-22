// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getBrowserHistorySettings,
  getInvitations,
  getTranslationMyMemorySetting,
  getTranslationOpenAISetting,
  getTranslationSettings,
  listModelSettings,
  listTranslationOpenAIModels,
  saveModelSetting,
  saveTranslationMyMemorySetting,
  saveTranslationOpenAISetting,
  listLocalModelsViaExtension,
  testLocalModelViaExtension,
  saveTranslationSettings,
  testTranslationMyMemoryConnection,
  testTranslationOpenAIConnection,
} from "../api";
import ModelSettingsDialog, { type SettingsTab } from "../ModelSettingsDialog";
import { previewOpenAIEndpoint } from "../TranslationOpenAISettings";
import type {
  ModelSetting,
  TranslationMyMemorySetting,
  TranslationMyMemoryTestResult,
  TranslationOpenAISetting,
  TranslationOpenAITestResult,
  TranslationSetting,
} from "../types";

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  listModelSettings: vi.fn(),
  saveModelSetting: vi.fn(),
  testLocalModelViaExtension: vi.fn(),
  listLocalModelsViaExtension: vi.fn(),
  getInvitations: vi.fn(),
  getBrowserHistorySettings: vi.fn(),
  getTranslationSettings: vi.fn(),
  saveTranslationSettings: vi.fn(),
  getTranslationMyMemorySetting: vi.fn(),
  saveTranslationMyMemorySetting: vi.fn(),
  testTranslationMyMemoryConnection: vi.fn(),
  getTranslationOpenAISetting: vi.fn(),
  saveTranslationOpenAISetting: vi.fn(),
  listTranslationOpenAIModels: vi.fn(),
  testTranslationOpenAIConnection: vi.fn(),
  getServerCapabilities: vi.fn().mockResolvedValue([]),
}));

const DEFAULT_PROMPT = "你是翻译助手。";
const emptyOpenAI: TranslationOpenAISetting = {
  api_mode: "chat",
  base_url: null,
  model: null,
  text_prompt: null,
  default_text_prompt: DEFAULT_PROMPT,
  has_api_key: false,
  key_hint: "",
  resolved_endpoint: null,
};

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
  vi.mocked(getTranslationMyMemorySetting).mockResolvedValue({ email: null });
  vi.mocked(saveTranslationMyMemorySetting).mockReset();
  vi.mocked(testTranslationMyMemoryConnection).mockReset();
  vi.mocked(getTranslationOpenAISetting).mockResolvedValue(emptyOpenAI);
  vi.mocked(saveTranslationOpenAISetting).mockReset();
  vi.mocked(listTranslationOpenAIModels).mockReset();
  vi.mocked(testTranslationOpenAIConnection).mockReset();
});

function setValue(
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string,
): void {
  const prototype = Object.getPrototypeOf(element) as object;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(
    new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
  );
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ModelSettingsDialog 划词翻译", () => {
  async function renderSettings(initialTab?: SettingsTab): Promise<void> {
    act(() => {
      root.render(
        <ModelSettingsDialog
          initialTab={initialTab}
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

  it("本机模型可获取列表并填入候选，地址为空时不请求", async () => {
    const saved: ModelSetting = {
      provider: "deepseek", model: "remote", enabled: true,
      base_url: "https://example.com/v1", default_base_url: "https://example.com/v1",
      custom_base_url: null, has_api_key: true, key_hint: "", credential_source: "account",
      has_custom_settings: true, error: null, min_confidence: 0.7, default_min_confidence: 0.7,
    };
    vi.mocked(listModelSettings).mockResolvedValue([saved, { ...saved, provider: "jev" }]);
    vi.mocked(listLocalModelsViaExtension).mockResolvedValue({
      ok: true, models: ["llama3", "qwen"], message: "",
    });
    await renderSettings();
    const section = container.querySelector(".local-model-settings")!;
    const fetchButton = [...section.querySelectorAll("button")]
      .find((button) => button.textContent === "获取模型")!;
    await act(async () => fetchButton.click());
    expect(listLocalModelsViaExtension).not.toHaveBeenCalled();
    expect(container.textContent).toContain("请填写本机模型地址");
    const url = section.querySelectorAll("input")[1];
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(url, "http://localhost:11434/v1");
      url.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => fetchButton.click());
    expect(listLocalModelsViaExtension).toHaveBeenCalledWith("http://localhost:11434/v1");
    const options = [...container.querySelectorAll("#local-model-options option")]
      .map((option) => (option as HTMLOptionElement).value);
    expect(options).toEqual(["llama3", "qwen"]);
    expect(container.textContent).toContain("已获取 2 个模型");
  });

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
    const testButton = [...section.querySelectorAll("button")]
      .find((button) => button.textContent === "测试本机连接")!;
    await act(async () => testButton.click());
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

  function panel(id: string): HTMLElement {
    return container.querySelector<HTMLElement>(`#settings-panel-${id}`)!;
  }

  function tabButton(label: string): HTMLButtonElement {
    return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find((button) => button.textContent === label)!;
  }

  it("默认只显示「通用」面板，其余面板保持挂载但隐藏", async () => {
    await renderSettings();
    expect(tabButton("通用").getAttribute("aria-selected")).toBe("true");
    expect(panel("general").hidden).toBe(false);
    for (const id of ["account", "models", "translation", "data"]) {
      expect(panel(id)).not.toBeNull();
      expect(panel(id).hidden).toBe(true);
    }
  });

  it("点击页签后切换到对应面板", async () => {
    await renderSettings();
    await act(async () => { tabButton("模型服务").click(); });
    expect(tabButton("模型服务").getAttribute("aria-selected")).toBe("true");
    expect(tabButton("通用").getAttribute("aria-selected")).toBe("false");
    expect(panel("models").hidden).toBe(false);
    expect(panel("general").hidden).toBe(true);
    expect(tabButton("模型服务").getAttribute("aria-controls")).toBe("settings-panel-models");
  });

  it("initialTab 决定打开时的页签", async () => {
    await renderSettings("translation");
    expect(panel("translation").hidden).toBe(false);
    expect(panel("general").hidden).toBe(true);
    expect(tabButton("划词翻译").getAttribute("aria-selected")).toBe("true");
  });

  it("切换页签后未提交的密码输入不会丢失", async () => {
    await renderSettings();
    await act(async () => { tabButton("账号").click(); });
    const input = panel("account").querySelector<HTMLInputElement>('input[type="password"]')!;
    act(() => setValue(input, "typed-secret"));
    await act(async () => { tabButton("通用").click(); });
    await act(async () => { tabButton("账号").click(); });
    expect(panel("account").hidden).toBe(false);
    expect(
      panel("account").querySelector<HTMLInputElement>('input[type="password"]')!.value,
    ).toBe("typed-secret");
  });

  it("方向键在页签间切换", async () => {
    await renderSettings();
    const list = container.querySelector('[role="tablist"]')!;
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(tabButton("账号").getAttribute("aria-selected")).toBe("true");
  });

  it("展示单词和句子渠道，并在切换后立即保存", async () => {
    await renderSettings();
    expect(container.textContent).toContain("划词翻译");
    expect(container.textContent).toContain("DeepSeek 或 Jev 需要先在「模型服务」中启用");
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

  it("两个渠道都提供 OpenAI 兼容选项", async () => {
    await renderSettings();
    for (const label of ["单词渠道", "句子渠道"]) {
      const select = container.querySelector<HTMLSelectElement>(
        `select[aria-label="${label}"]`,
      );
      const values = Array.from(select!.options).map((option) => option.value);
      expect(values).toContain("openai");
    }
    const wordSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="单词渠道"]',
    )!;
    await act(async () => setValue(wordSelect, "openai"));
    await flush();
    expect(saveTranslationSettings).toHaveBeenCalledWith({
      word_provider: "openai",
      text_provider: "deepseek",
    });
  });

  it("两个渠道都提供 MyMemory 选项并立即保存", async () => {
    await renderSettings();
    for (const label of ["单词渠道", "句子渠道"]) {
      const select = container.querySelector<HTMLSelectElement>(
        `select[aria-label="${label}"]`,
      );
      const values = Array.from(select!.options).map((option) => option.value);
      expect(values).toContain("mymemory");
    }
    expect(container.textContent).toContain("MyMemory 无需密钥");
    const textSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="句子渠道"]',
    )!;
    await act(async () => setValue(textSelect, "mymemory"));
    await flush();
    expect(saveTranslationSettings).toHaveBeenCalledWith({
      word_provider: "youdao",
      text_provider: "mymemory",
    });
  });

  it("MyMemory 邮箱按表单保存，清空后提交 null", async () => {
    vi.mocked(getTranslationMyMemorySetting).mockResolvedValue({
      email: "user@example.com",
    });
    vi.mocked(saveTranslationMyMemorySetting).mockImplementation(
      async (payload: TranslationMyMemorySetting) => payload,
    );
    await renderSettings();
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="MyMemory 翻译服务"]',
    )!;
    expect(form).not.toBeNull();
    const emailInput = form.querySelector<HTMLInputElement>(
      'input[aria-label="邮箱（可选）"]',
    )!;
    expect(emailInput.value).toBe("user@example.com");
    expect(form.textContent).toContain("5,000");
    expect(form.textContent).toContain("50,000");

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(saveTranslationMyMemorySetting).toHaveBeenCalledWith({
      email: "user@example.com",
    });
    expect(container.textContent).toContain("MyMemory 设置已保存。");

    await act(async () => setValue(emailInput, "   "));
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(saveTranslationMyMemorySetting).toHaveBeenCalledWith({ email: null });
  });

  it("MyMemory 测试连接用表单邮箱，不保存，成功失败都有提示", async () => {
    vi.mocked(testTranslationMyMemoryConnection).mockResolvedValue({
      translation: "这是一个连接测试",
      message: "连接成功，MyMemory 翻译服务可用",
    } satisfies TranslationMyMemoryTestResult);
    await renderSettings();
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="MyMemory 翻译服务"]',
    )!;
    const emailInput = form.querySelector<HTMLInputElement>(
      'input[aria-label="邮箱（可选）"]',
    )!;
    await act(async () => setValue(emailInput, "draft@example.com"));
    const testButton = Array.from(form.querySelectorAll("button"))
      .find((button) => button.textContent === "测试连接")!;
    expect(testButton.type).toBe("button");

    await act(async () => testButton.click());
    expect(testTranslationMyMemoryConnection).toHaveBeenCalledWith({
      email: "draft@example.com",
    });
    expect(container.textContent).toContain("这是一个连接测试");
    expect(container.textContent).toContain("测试不会保存修改");
    expect(saveTranslationMyMemorySetting).not.toHaveBeenCalled();
    // 测试后表单内容原样保留。
    expect(emailInput.value).toBe("draft@example.com");
    for (const button of form.querySelectorAll("button")) expect(button.disabled).toBe(false);

    vi.mocked(testTranslationMyMemoryConnection).mockRejectedValue(
      new Error("MyMemory 今日免费额度已用完，可在设置中填写邮箱提升额度，或更换网络出口后重试"),
    );
    await act(async () => testButton.click());
    await flush();
    expect(container.textContent).toContain("MyMemory 今日免费额度已用完");
    expect(emailInput.value).toBe("draft@example.com");
    expect(saveTranslationMyMemorySetting).not.toHaveBeenCalled();
  });

  it("OpenAI 兼容服务按表单保存，预览实际请求地址，空密钥不提交", async () => {
    vi.mocked(getTranslationOpenAISetting).mockResolvedValue({
      ...emptyOpenAI,
      base_url: "https://translate.example/v1",
      model: "old-model",
      has_api_key: true,
      key_hint: "••••abcd",
      resolved_endpoint: "https://translate.example/v1/chat/completions",
    });
    vi.mocked(saveTranslationOpenAISetting).mockImplementation(async (payload) => ({
      ...emptyOpenAI,
      api_mode: payload.api_mode,
      base_url: payload.base_url,
      model: payload.model,
      text_prompt: payload.text_prompt,
      has_api_key: true,
      key_hint: "••••abcd",
    }));
    await renderSettings();
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="OpenAI 兼容翻译服务"]',
    )!;
    expect(form).not.toBeNull();
    const endpoint = () => form.querySelector('[data-testid="openai-endpoint"]')?.textContent;
    expect(endpoint()).toBe("https://translate.example/v1/chat/completions");
    const keyInput = form.querySelector<HTMLInputElement>('input[aria-label="密钥"]')!;
    expect(keyInput.value).toBe("");
    expect(keyInput.placeholder).toContain("••••abcd");

    await act(async () => {
      setValue(form.querySelector<HTMLSelectElement>('select[aria-label="API 模式"]')!, "responses");
    });
    expect(endpoint()).toBe("https://translate.example/v1/responses");
    await act(async () => {
      setValue(
        form.querySelector<HTMLInputElement>('input[aria-label="接口"]')!,
        "https://translate.example/custom#",
      );
    });
    expect(endpoint()).toBe("https://translate.example/custom");
    await act(async () => {
      setValue(form.querySelector<HTMLInputElement>('input[aria-label="模型"]')!, "new-model");
    });

    const editButton = Array.from(form.querySelectorAll("button"))
      .find((button) => button.textContent === "编辑")!;
    await act(async () => editButton.click());
    const promptSelect = form.querySelector<HTMLSelectElement>(
      'select[aria-label="提示词配置"]',
    )!;
    expect(promptSelect.value).toBe("custom");
    const textarea = form.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(textarea.value).toBe(DEFAULT_PROMPT);
    await act(async () => setValue(textarea, "译成正式书面语。"));

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(saveTranslationOpenAISetting).toHaveBeenCalledWith({
      api_mode: "responses",
      base_url: "https://translate.example/custom#",
      model: "new-model",
      text_prompt: "译成正式书面语。",
    });
    expect(container.textContent).toContain("OpenAI 兼容服务已保存。");
  });

  it("获取模型使用未保存的地址和密钥，并作为候选项", async () => {
    vi.mocked(listTranslationOpenAIModels).mockResolvedValue(["model-a", "model-b"]);
    await renderSettings();
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="OpenAI 兼容翻译服务"]',
    )!;
    await act(async () => {
      setValue(
        form.querySelector<HTMLInputElement>('input[aria-label="接口"]')!,
        "https://draft.example/v1",
      );
      setValue(form.querySelector<HTMLInputElement>('input[aria-label="密钥"]')!, "draft-key");
    });
    const fetchButton = Array.from(form.querySelectorAll("button"))
      .find((button) => button.textContent === "获取模型")!;
    await act(async () => fetchButton.click());
    await flush();
    expect(listTranslationOpenAIModels).toHaveBeenCalledWith({
      base_url: "https://draft.example/v1",
      api_key: "draft-key",
    });
    const options = Array.from(
      form.querySelectorAll<HTMLOptionElement>("#translation-openai-models option"),
    ).map((option) => option.value);
    expect(options).toEqual(["model-a", "model-b"]);
  });

  it("测试连接提交未保存的表单值，不保存，成功后显示示例译文并保留密钥", async () => {
    let finishTest: ((value: TranslationOpenAITestResult) => void) | undefined;
    vi.mocked(testTranslationOpenAIConnection).mockImplementation(
      () => new Promise((resolve) => { finishTest = resolve; }),
    );
    await renderSettings();
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="OpenAI 兼容翻译服务"]',
    )!;
    await act(async () => {
      setValue(form.querySelector<HTMLInputElement>('input[aria-label="接口"]')!, "https://draft.example/v1");
      setValue(form.querySelector<HTMLInputElement>('input[aria-label="密钥"]')!, "draft-key");
      setValue(form.querySelector<HTMLInputElement>('input[aria-label="模型"]')!, "draft-model");
    });
    const testButton = Array.from(form.querySelectorAll("button"))
      .find((button) => button.textContent === "测试连接")!;
    expect(testButton).not.toBeNull();
    expect(testButton.type).toBe("button");

    await act(async () => testButton.click());
    // 请求进行中：所有按钮禁用并显示进度。
    expect(testTranslationOpenAIConnection).toHaveBeenCalledWith({
      api_mode: "chat",
      base_url: "https://draft.example/v1",
      api_key: "draft-key",
      model: "draft-model",
      text_prompt: null,
    });
    expect(container.textContent).toContain("正在测试连接…");
    for (const button of form.querySelectorAll("button")) expect(button.disabled).toBe(true);
    expect(container.textContent).toContain("可能产生少量 API 费用");

    await act(async () => {
      finishTest!({
        model: "draft-model",
        endpoint: "https://draft.example/v1/chat/completions",
        translation: "这是一个连接测试。",
        message: "连接成功，翻译服务可用",
      });
    });
    await flush();
    expect(saveTranslationOpenAISetting).not.toHaveBeenCalled();
    expect(container.textContent).toContain("这是一个连接测试。");
    expect(container.textContent).toContain("测试不会保存修改");
    // 测试后表单内容原样保留，包括未保存的密钥。
    expect(form.querySelector<HTMLInputElement>('input[aria-label="密钥"]')!.value).toBe("draft-key");
    expect(form.querySelector<HTMLInputElement>('input[aria-label="模型"]')!.value).toBe("draft-model");
    for (const button of form.querySelectorAll("button")) expect(button.disabled).toBe(false);
  });

  it("测试连接失败时显示后端错误，表单保持不变", async () => {
    vi.mocked(testTranslationOpenAIConnection).mockRejectedValue(new Error("认证失败，请检查 API Key"));
    await renderSettings();
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="OpenAI 兼容翻译服务"]',
    )!;
    await act(async () => {
      setValue(form.querySelector<HTMLInputElement>('input[aria-label="密钥"]')!, "draft-key");
    });
    const testButton = Array.from(form.querySelectorAll("button"))
      .find((button) => button.textContent === "测试连接")!;
    await act(async () => testButton.click());
    await flush();
    expect(container.textContent).toContain("认证失败，请检查 API Key");
    expect(form.querySelector<HTMLInputElement>('input[aria-label="密钥"]')!.value).toBe("draft-key");
    expect(saveTranslationOpenAISetting).not.toHaveBeenCalled();
  });

  it("未保存密钥时提示可留空，空密钥可直接获取模型、测试连接和保存", async () => {
    vi.mocked(listTranslationOpenAIModels).mockResolvedValue(["local-model"]);
    vi.mocked(testTranslationOpenAIConnection).mockResolvedValue({
      model: "local-model",
      endpoint: "http://127.0.0.1:11434/v1/chat/completions",
      translation: "译文",
      message: "连接成功，翻译服务可用",
    });
    vi.mocked(saveTranslationOpenAISetting).mockImplementation(async (payload) => ({
      ...emptyOpenAI,
      api_mode: payload.api_mode,
      base_url: payload.base_url,
      model: payload.model,
      text_prompt: payload.text_prompt,
    }));
    await renderSettings();
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="OpenAI 兼容翻译服务"]',
    )!;
    const keyInput = form.querySelector<HTMLInputElement>('input[aria-label="密钥"]')!;
    expect(keyInput.placeholder).toContain("留空");
    // 未保存密钥时不显示「清除已保存密钥」。
    expect(form.querySelector('input[aria-label="清除已保存密钥"]')).toBeNull();
    await act(async () => {
      setValue(
        form.querySelector<HTMLInputElement>('input[aria-label="接口"]')!,
        "http://127.0.0.1:11434/v1",
      );
      setValue(form.querySelector<HTMLInputElement>('input[aria-label="模型"]')!, "local-model");
    });
    const fetchButton = Array.from(form.querySelectorAll("button"))
      .find((button) => button.textContent === "获取模型")!;
    await act(async () => fetchButton.click());
    await flush();
    expect(listTranslationOpenAIModels).toHaveBeenCalledWith({
      base_url: "http://127.0.0.1:11434/v1",
    });
    const options = Array.from(
      form.querySelectorAll<HTMLOptionElement>("#translation-openai-models option"),
    ).map((option) => option.value);
    expect(options).toEqual(["local-model"]);
    const testButton = Array.from(form.querySelectorAll("button"))
      .find((button) => button.textContent === "测试连接")!;
    await act(async () => testButton.click());
    await flush();
    expect(testTranslationOpenAIConnection).toHaveBeenCalledWith({
      api_mode: "chat",
      base_url: "http://127.0.0.1:11434/v1",
      model: "local-model",
      text_prompt: null,
    });
    expect(container.textContent).toContain("连接成功");
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(saveTranslationOpenAISetting).toHaveBeenCalledWith({
      api_mode: "chat",
      base_url: "http://127.0.0.1:11434/v1",
      model: "local-model",
      text_prompt: null,
    });
    expect(container.textContent).toContain("OpenAI 兼容服务已保存。");
  });

  it("已保存密钥时可勾选清除，保存和获取模型都不携带旧密钥", async () => {
    vi.mocked(getTranslationOpenAISetting).mockResolvedValue({
      ...emptyOpenAI,
      base_url: "https://translate.example/v1",
      model: "old-model",
      has_api_key: true,
      key_hint: "••••abcd",
    });
    vi.mocked(listTranslationOpenAIModels).mockResolvedValue(["model-a"]);
    await renderSettings();
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="OpenAI 兼容翻译服务"]',
    )!;
    const clearBox = form.querySelector<HTMLInputElement>(
      'input[aria-label="清除已保存密钥"]',
    )!;
    expect(clearBox).not.toBeNull();
    expect(clearBox.checked).toBe(false);
    await act(async () => {
      clearBox.click();
    });
    expect(clearBox.checked).toBe(true);
    expect(container.textContent).toContain("不使用已保存的密钥");
    const fetchButton = Array.from(form.querySelectorAll("button"))
      .find((button) => button.textContent === "获取模型")!;
    await act(async () => fetchButton.click());
    await flush();
    expect(listTranslationOpenAIModels).toHaveBeenCalledWith({
      base_url: "https://translate.example/v1",
      clear_api_key: true,
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(saveTranslationOpenAISetting).toHaveBeenCalledWith({
      api_mode: "chat",
      base_url: "https://translate.example/v1",
      model: "old-model",
      text_prompt: null,
      clear_api_key: true,
    });
  });

  it("输入新密钥后清除勾选自动复位", async () => {
    vi.mocked(getTranslationOpenAISetting).mockResolvedValue({
      ...emptyOpenAI,
      base_url: "https://translate.example/v1",
      has_api_key: true,
      key_hint: "••••abcd",
    });
    await renderSettings();
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="OpenAI 兼容翻译服务"]',
    )!;
    const clearBox = form.querySelector<HTMLInputElement>(
      'input[aria-label="清除已保存密钥"]',
    )!;
    await act(async () => {
      clearBox.click();
    });
    expect(clearBox.checked).toBe(true);
    await act(async () => {
      setValue(form.querySelector<HTMLInputElement>('input[aria-label="密钥"]')!, "new-key");
    });
    expect(
      form.querySelector<HTMLInputElement>('input[aria-label="清除已保存密钥"]')!.checked,
    ).toBe(false);
  });
});

describe("previewOpenAIEndpoint", () => {
  it("按「#」规则和 API 模式生成实际地址", () => {
    expect(previewOpenAIEndpoint("", "chat")).toBe("");
    expect(previewOpenAIEndpoint("https://api.example.com/v1/", "chat"))
      .toBe("https://api.example.com/v1/chat/completions");
    expect(previewOpenAIEndpoint("https://api.example.com/v1/chat/completions", "responses"))
      .toBe("https://api.example.com/v1/responses");
    expect(previewOpenAIEndpoint("https://api.example.com/x#", "responses"))
      .toBe("https://api.example.com/x");
  });
});
