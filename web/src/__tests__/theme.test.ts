// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { en } from "../locales/en";
import {
  accentOptions,
  applyAccent,
  applyTheme,
  readAccentPreference,
  readThemePreference,
  saveAccentPreference,
  saveThemePreference,
  themeOptions,
} from "../theme";

function breakStorage(): void {
  const fail = (): never => {
    throw new Error("denied");
  };
  vi.stubGlobal("localStorage", { getItem: fail, setItem: fail });
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  const root = document.documentElement;
  root.removeAttribute("data-theme");
  root.removeAttribute("data-accent");
});

describe("theme preference", () => {
  it("defaults to system and falls back on invalid values", () => {
    expect(readThemePreference()).toBe("system");
    localStorage.setItem("memoisle_theme", "neon");
    expect(readThemePreference()).toBe("system");
  });

  it("round-trips explicit light and dark", () => {
    expect(saveThemePreference("dark")).toBe("dark");
    expect(readThemePreference()).toBe("dark");
    saveThemePreference("light");
    expect(readThemePreference()).toBe("light");
  });

  it("falls back to system when storage throws", () => {
    breakStorage();
    expect(readThemePreference()).toBe("system");
    expect(saveThemePreference("dark")).toBe("system");
  });

  it("applyTheme sets data-theme for explicit modes and removes it for system", () => {
    const root = document.documentElement;
    applyTheme("dark");
    expect(root.dataset.theme).toBe("dark");
    applyTheme("light");
    expect(root.dataset.theme).toBe("light");
    applyTheme("system");
    expect(root.hasAttribute("data-theme")).toBe(false);
  });

  it("offers system, light and dark", () => {
    expect(themeOptions.map((option) => option.value)).toEqual(["system", "light", "dark"]);
  });
});

describe("accent preference", () => {
  it("defaults to teal and falls back on invalid values", () => {
    expect(readAccentPreference()).toBe("teal");
    localStorage.setItem("memoisle_accent", "neon");
    expect(readAccentPreference()).toBe("teal");
  });

  it("round-trips a stored accent", () => {
    expect(saveAccentPreference("rose")).toBe("rose");
    expect(readAccentPreference()).toBe("rose");
  });

  it("falls back to teal when storage throws", () => {
    breakStorage();
    expect(readAccentPreference()).toBe("teal");
    expect(saveAccentPreference("violet")).toBe("teal");
  });

  it("applyAccent sets data-accent and removes it for the default", () => {
    const root = document.documentElement;
    applyAccent("ocean");
    expect(root.dataset.accent).toBe("ocean");
    applyAccent("amber");
    expect(root.dataset.accent).toBe("amber");
    applyAccent("teal");
    expect(root.hasAttribute("data-accent")).toBe(false);
  });

  it("has unique values and English translations for every option", () => {
    const values = accentOptions.map((option) => option.value);
    expect(new Set(values).size).toBe(values.length);
    expect(values.length).toBeGreaterThanOrEqual(5);
    for (const option of accentOptions) {
      const key = option.label as keyof typeof en;
      expect(en[key]).toBeTruthy();
    }
  });

  it("does not affect the mode attribute", () => {
    applyTheme("dark");
    applyAccent("violet");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.accent).toBe("violet");
  });
});
