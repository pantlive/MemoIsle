const storageKey = "memoisle_sidebar_collapsed";

export function readSidebarCollapsed(): boolean {
  try {
    // 只有明确存下折叠标记时才折叠，非法值时回到展开状态。
    return localStorage.getItem(storageKey) === "1";
  } catch {
    // 存储受限时使用展开状态。
    return false;
  }
}

export function saveSidebarCollapsed(collapsed: boolean): boolean {
  try {
    localStorage.setItem(storageKey, collapsed ? "1" : "0");
    return collapsed;
  } catch {
    // 写入失败时，界面状态与刷新后实际读到的展开状态保持一致。
    return false;
  }
}

const groupsStorageKey = "memoisle_sidebar_groups_collapsed";

/** 读取已收起的侧栏分组 id；解析失败或存储不可用时返回空集合（全部展开）。 */
export function readCollapsedNavGroups(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(groupsStorageKey) ?? "[]");
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
      return new Set();
    }
    return new Set(parsed);
  } catch {
    return new Set();
  }
}

export function saveCollapsedNavGroups(ids: Iterable<string>): void {
  try {
    localStorage.setItem(groupsStorageKey, JSON.stringify([...ids]));
  } catch {
    // 写入失败时只丢失记忆，不影响当前会话。
  }
}
