// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { readSidebarCollapsed, saveSidebarCollapsed } from "../sidebarPreference";

function breakStorage(): void {
  const fail = (): never => {
    throw new Error("denied");
  };
  vi.stubGlobal("localStorage", { getItem: fail, setItem: fail });
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("sidebar preference", () => {
  it("defaults to expanded and falls back on invalid values", () => {
    expect(readSidebarCollapsed()).toBe(false);
    localStorage.setItem("memoisle_sidebar_collapsed", "true");
    expect(readSidebarCollapsed()).toBe(false);
    localStorage.setItem("memoisle_sidebar_collapsed", "0");
    expect(readSidebarCollapsed()).toBe(false);
  });

  it("round-trips collapsed and expanded states", () => {
    expect(saveSidebarCollapsed(true)).toBe(true);
    expect(readSidebarCollapsed()).toBe(true);
    expect(saveSidebarCollapsed(false)).toBe(false);
    expect(readSidebarCollapsed()).toBe(false);
  });

  it("falls back to expanded when reading storage throws", () => {
    breakStorage();
    expect(readSidebarCollapsed()).toBe(false);
  });

  it("reports expanded when writing storage throws", () => {
    breakStorage();
    expect(saveSidebarCollapsed(true)).toBe(false);
    expect(saveSidebarCollapsed(false)).toBe(false);
  });
});
