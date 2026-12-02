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
