import { t } from "./i18n";
export type ThemePreference = "system" | "light" | "dark";

const storageKey = "memoisle_theme";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
let systemThemeListener: (() => void) | null = null;

export const themeOptions = [
  { value: "system", get label() { return t("跟随系统"); }, icon: "monitor" },
  { value: "light", get label() { return t("浅色"); }, icon: "sun" },
  { value: "dark", get label() { return t("深色"); }, icon: "moon" },
] as const;

export type AccentPreference = "teal" | "ocean" | "amber" | "rose" | "violet";

const accentStorageKey = "memoisle_accent";
const defaultAccent: AccentPreference = "teal";

// swatch 为设置面板的色块预览，取各主题色在浅色模式下的主色。
export const accentOptions = [
  { value: "teal", get label() { return t("青绿"); }, swatch: "#177a72" },
  { value: "ocean", get label() { return t("海蓝"); }, swatch: "#1c68aa" },
  { value: "amber", get label() { return t("琥珀"); }, swatch: "#9a560b" },
  { value: "rose", get label() { return t("玫红"); }, swatch: "#b8365f" },
  { value: "violet", get label() { return t("紫罗兰"); }, swatch: "#7248b0" },
] as const;

function isAccent(value: unknown): value is AccentPreference {
  return accentOptions.some((option) => option.value === value);
}

export function readAccentPreference(): AccentPreference {
  try {
    const stored = localStorage.getItem(accentStorageKey);
    return isAccent(stored) ? stored : defaultAccent;
  } catch {
    // 存储受限时使用默认主题色。
    return defaultAccent;
  }
}

export function saveAccentPreference(pref: AccentPreference): AccentPreference {
  try {
    localStorage.setItem(accentStorageKey, pref);
    return pref;
  } catch {
    // 写入失败时，界面状态与回退的实际主题色保持一致。
    return defaultAccent;
  }
}

export function applyAccent(pref: AccentPreference): void {
  const root = document.documentElement;
  if (pref === defaultAccent) {
    root.removeAttribute("data-accent");
  } else {
    root.dataset.accent = pref;
  }
}

export function readThemePreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(storageKey);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    // 隐私模式或存储受限时继续跟随系统。
    return "system";
  }
}

export function saveThemePreference(pref: ThemePreference): ThemePreference {
  try {
    localStorage.setItem(storageKey, pref);
    return pref;
  } catch {
    // 写入失败时，界面状态与回退的实际主题保持一致。
    return "system";
  }
}

export function applyTheme(pref: ThemePreference): void {
  const root = document.documentElement;
  if (pref === "system") {
    root.removeAttribute("data-theme");
  } else {
    root.dataset.theme = pref;
  }

  const updateBrowserTheme = (): void => {
    const dark = pref === "dark" || (pref === "system" && systemDark.matches);
    document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
      ?.setAttribute("content", dark ? "#0d100f" : "#f1f1ee");
    document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
      ?.setAttribute("content", dark ? "dark" : "light");
  };

  // 显式选择主题后移除监听；只有跟随系统时同步浏览器顶栏。
  if (systemThemeListener) {
    systemDark.removeEventListener("change", systemThemeListener);
    systemThemeListener = null;
  }
  updateBrowserTheme();
  if (pref === "system") {
    systemThemeListener = updateBrowserTheme;
    systemDark.addEventListener("change", systemThemeListener);
  }
}
