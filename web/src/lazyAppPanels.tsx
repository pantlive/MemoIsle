import { lazyComponent } from "./lazyComponent";
import { type MessageKey, msg } from "./i18n";
import { useI18n } from "./I18nProvider";
import type { NavigationItem } from "./workspaceViews";

/** 懒加载占位文案在渲染时才翻译，切换语言后也能跟上。 */
function LazyLoadingStatus({ text, className }: { text: MessageKey; className?: string }) {
  const { t } = useI18n();
  return <p className={className} role="status">{t(text)}</p>;
}

export const BookmarkImportDialog = lazyComponent(() => import("./BookmarkImportDialog"));
export const CloudAccountDialog = lazyComponent(() => import("./CloudAccountDialog"));
export const ModelSettingsDialog = lazyComponent(() => import("./ModelSettingsDialog"));
export const EbookCollectDialog = lazyComponent(() => import("./EbookCollectDialog"));
export const LinkHealthDialog = lazyComponent(() => import("./LinkHealthDialog"));
export const BrowserHistoryDialog = lazyComponent(() => import("./BrowserHistoryDialog"));
export const ShortcutHelpDialog = lazyComponent(() => import("./ShortcutHelpDialog"));

export const VaultPanel = lazyComponent(() => import("./VaultPanel"), <LazyLoadingStatus className="vault-loading" text={msg("正在打开密码库…")} />);
export const LedgerPanel = lazyComponent(() => import("./LedgerPanel"), <LazyLoadingStatus text={msg("正在打开记账…")} />);
export const RelayPanel = lazyComponent(() => import("./RelayPanel"), <LazyLoadingStatus text={msg("正在打开传输…")} />);
export const ForgetPanel = lazyComponent(() => import("./ForgetPanel"), <LazyLoadingStatus text={msg("正在打开易忘事项…")} />);
export const VehiclePanel = lazyComponent(() => import("./VehiclePanel"), <LazyLoadingStatus text={msg("正在打开车辆保养…")} />);
export const CategoryTemplatePanel = lazyComponent(() => import("./CategoryTemplatePanel"));
export const ImageOrganizationPanel = lazyComponent(() => import("./ImageOrganizationPanel"));
export const WeeklyDigest = lazyComponent(() => import("./WeeklyDigest"));
export const StoragePanel = lazyComponent(() => import("./StoragePanel"));
export const ImageDuplicatesDialog = lazyComponent(() => import("./ImageDuplicatesDialog"));
export const AdminBackupPanel = lazyComponent(() => import("./AdminBackupPanel"));
// 切到对应视图才需要的组件，同样不进首屏包。
export const ReviewPanel = lazyComponent(() => import("./ReviewPanel"));
export const ResourcePreviewDialog = lazyComponent(() => import("./ResourcePreviewDialog"));
export const WordDictionaryPreview = lazyComponent(() => import("./WordDictionaryPreview"));
export const VoiceLevelMeter = lazyComponent(() => import("./VoiceLevelMeter"));
// 分类生成器默认折叠着显示，等这块代码块下载好再渲染出来。
export const CategoryGenerator = lazyComponent(() => import("./CategoryGenerator"));
// 「智能分类」整理工具：第一次展开才挂载，展开过就一直留着。
export const ResourceClassificationPanel = lazyComponent(() => import("./ResourceClassificationPanel"));

/** 悬停或聚焦「智能分类」入口时，先把整理工具的代码块下载好。 */
export function preloadClassificationTools(): void {
  void ResourceClassificationPanel.preload().catch(() => undefined);
}

/**
 * 导航项对应的代码块预取。
 *
 * 鼠标悬停或键盘聚焦到某个入口时就把那块代码下载好，点击时就不用等。
 */
export function preloadNavigationTarget(
  action: NavigationItem["action"],
  view: NavigationItem["view"],
): void {
  // 预取失败不影响正常使用，忽略即可。
  const ignore = (): void => undefined;
  if (action === "vault") {
    void VaultPanel.preload().catch(ignore);
  } else if (action === "ledger") {
    void LedgerPanel.preload().catch(ignore);
  } else if (action === "relay") {
    void RelayPanel.preload().catch(ignore);
  } else if (action === "forget") {
    void ForgetPanel.preload().catch(ignore);
  } else if (action === "vehicle") {
    void VehiclePanel.preload().catch(ignore);
  } else if (action === "history") {
    void BrowserHistoryDialog.preload().catch(ignore);
  } else if (action === "health") {
    void LinkHealthDialog.preload().catch(ignore);
  } else if (action === "settings") {
    void ModelSettingsDialog.preload().catch(ignore);
  } else if (view === "review") {
    void ReviewPanel.preload().catch(ignore);
    void WeeklyDigest.preload().catch(ignore);
  } else if (view === "resource") {
    void CategoryTemplatePanel.preload().catch(ignore);
  } else if (view === "image") {
    void ImageOrganizationPanel.preload().catch(ignore);
  }
}
