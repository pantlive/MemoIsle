// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getBrowserHistorySettings,
  getInvitations,
  getTranslationSettings,
  listModelSettings,
  saveTranslationSettings,
} from "../api";
import ModelSettingsDialog from "../ModelSettingsDialog";
import type { TranslationSetting } from "../types";

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  listModelSettings: vi.fn(),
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
  it("展示单词和句子渠道，并在切换后立即保存", async () => {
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
