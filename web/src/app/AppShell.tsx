import { AppImageDetail } from "./AppImageDetail";
import { AppMemoEditor } from "./AppMemoEditor";
import { AppOverlays } from "./AppOverlays";
import { AppSidebar } from "./AppSidebar";
import { AppWorkspace } from "./AppWorkspace";
import { useAppView } from "./appView";

export function AppShell() {
  const { sidebarCollapsed } = useAppView();
  return (
    <div className={sidebarCollapsed ? "app-shell sidebar-collapsed" : "app-shell"}>
      <AppSidebar />
      <AppWorkspace />
      <AppImageDetail />
      <AppMemoEditor />
      <AppOverlays />
    </div>
  );
}
