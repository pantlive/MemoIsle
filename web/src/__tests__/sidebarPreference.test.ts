// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  readCollapsedNavGroups,
  readSidebarCollapsed,
  saveCollapsedNavGroups,
  saveSidebarCollapsed,
} from "../sidebarPreference";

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

describe("sidebar group preference", () => {
  it("defaults to all groups expanded", () => {
    expect(readCollapsedNavGroups().size).toBe(0);
  });

  it("round-trips collapsed group ids", () => {
    saveCollapsedNavGroups(new Set(["life", "tools"]));
    expect([...readCollapsedNavGroups()].sort()).toEqual(["life", "tools"]);
    saveCollapsedNavGroups([]);
    expect(readCollapsedNavGroups().size).toBe(0);
  });

  it("falls back to empty on invalid JSON or wrong shape", () => {
    localStorage.setItem("memoisle_sidebar_groups_collapsed", "{oops");
    expect(readCollapsedNavGroups().size).toBe(0);
    localStorage.setItem("memoisle_sidebar_groups_collapsed", JSON.stringify([1, "life"]));
    expect(readCollapsedNavGroups().size).toBe(0);
    localStorage.setItem("memoisle_sidebar_groups_collapsed", JSON.stringify({ life: true }));
    expect(readCollapsedNavGroups().size).toBe(0);
  });

  it("does not throw when storage is unavailable", () => {
    breakStorage();
    expect(readCollapsedNavGroups().size).toBe(0);
    expect(() => saveCollapsedNavGroups(["life"])).not.toThrow();
  });
});
