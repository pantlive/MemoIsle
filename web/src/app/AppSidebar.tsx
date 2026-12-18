import { Fragment } from "react";

import BrandLogo from "../BrandLogo";
import DataMenu from "../DataMenu";
import Icon from "../Icon";
import MemoBatchToolbar from "../MemoBatchToolbar";
import { ImageCard, MemoListRow } from "../MemoListRow";
import QuickAccess from "../QuickAccess";
import ResourceClassificationInsight from "../ResourceClassificationInsight";
import { ResourceLinkGlyph } from "../ResourceIcon";
import SpeechPronunciation from "../SpeechPronunciation";
import WordPronunciation from "../WordPronunciation";
import { isMeetingRecording } from "../audioFiles";
import {
  browserExtensionArchiveFilename,
  browserExtensionDownloadUrl,
} from "../api";
import { categoryDepth } from "../categoryTree";
import { imageUploadErrorText } from "../hooks/useImageUpload";
import { IMAGE_OCR_STATUS_LABELS } from "../hooks/useMemoEditor";
import { formatImageBytes, imageInfoLabel, imageOcrSourceLabel } from "../imageFiles";
import {
  BookmarkImportDialog,
  BrowserHistoryDialog,
  CategoryGenerator,
  CategoryTemplatePanel,
  CloudAccountDialog,
  EbookCollectDialog,
  ForgetPanel,
  ImageOrganizationPanel,
  LedgerPanel,
  LinkHealthDialog,
  ModelSettingsDialog,
  RelayPanel,
  ResourceClassificationPanel,
  ResourcePreviewDialog,
  ReviewPanel,
  ShortcutHelpDialog,
  VaultPanel,
  VoiceLevelMeter,
  WeeklyDigest,
  WordDictionaryPreview,
  preloadClassificationTools,
  preloadNavigationTarget,
} from "../lazyAppPanels";
import { supportsMeetingAudio } from "../meetingAudioSupport";
import {
  memoCategoryCodes,
  memoCategoryLabels,
} from "../memoCategories";
import { TRASH_RETENTION_DAYS, effectiveSort } from "../memoListHelpers";
import { lockVaultSession } from "../vaultSession";
import { saveVaultReminderCount } from "../vaultReminderBadge";
import { highlightMentionMatch } from "../webMention";
import { sourceHost } from "../webUrl";
import {
  formatNavCount,
  greetingForHour,
  headingDateFormatter,
  navigation,
  timeFormatter,
  viewCopy,
} from "../workspaceViews";
import { useAppView } from "./appView";

export function AppSidebar() {
  const {
    activeType,
    authUser,
    browserHistoryOpen,
    enterWordCapture,
    focusCapture,
    forgetOpen,
    vehicleOpen,
    vehicleReminderCount,
    healthIssueCount,
    ledgerOpen,
    memoCounts,
    modelConnectionFailures,
    onLogout,
    openRelay,
    relayBadgeText,
    relayOpen,
    relayUnread,
    relayUnreadLabel,
    reviewQueue,
    setBrowserHistoryOpen,
    setForgetOpen,
    setVehicleOpen,
    setHealthCenterOpen,
    setLedgerOpen,
    setModelSettingsOpen,
    setRelayOpen,
    setSelectedId,
    setVaultOpen,
    sidebarCollapsed,
    switchType,
    t,
    toggleSidebar,
    vaultOpen,
    vaultReminderCount
  } = useAppView();

  return (
      <aside className="side-navigation" id="side-navigation" aria-label={t("主导航")}>
        <div className="brand-block">
          <BrandLogo className="brand-mark" />
          <strong>MemoIsle</strong>
          <button
            className="sidebar-toggle"
            onClick={toggleSidebar}
            type="button"
            aria-expanded={!sidebarCollapsed}
            aria-controls="side-navigation"
            aria-label={sidebarCollapsed ? t("展开侧边栏") : t("收起侧边栏")}
            title={sidebarCollapsed ? t("展开侧边栏") : t("收起侧边栏")}
          >
            <Icon name="sidebar" size={18} />
          </button>
        </div>
        <button className="new-button" onClick={focusCapture}>
          <Icon name="plus" size={18} />{t(" 新建")}
        </button>
        <nav>
          {navigation.map((item) => {
            const enabled = item.view !== undefined || item.action !== undefined;
            // 首页现在是与「全部内容」合并后的唯一入口，需要正常显示选中态。
            const active = item.action === "vault"
              ? vaultOpen
              : item.action === "ledger"
                ? ledgerOpen
                : item.action === "relay"
                  ? relayOpen
                  : item.action === "forget"
                    ? forgetOpen
                    : item.action === "vehicle"
                      ? vehicleOpen
                      : item.action === "history"
                        ? browserHistoryOpen
                        : !vaultOpen && !ledgerOpen && !relayOpen && !forgetOpen && !vehicleOpen && item.view === activeType;
            return (
              <Fragment key={item.label}>
              {item.group && <span className="nav-group" aria-hidden="true">{item.group}</span>}
              <button
                className={active ? "nav-item active" : "nav-item"}
                disabled={!enabled}
                aria-label={item.action === "relay"
                  ? relayUnreadLabel
                  : item.action === "settings" && modelConnectionFailures.length > 0
                    ? t("设置（模型服务异常）")
                    : undefined}
                onClick={() => {
                  if (item.view === "word") {
                    enterWordCapture();
                  } else if (item.view) {
                    switchType(item.view);
                  } else if (item.action === "health") {
                    setHealthCenterOpen(true);
                  } else if (item.action === "settings") {
                    setModelSettingsOpen(true);
                  } else if (item.action === "vault") {
                    setSelectedId(null);
                    setLedgerOpen(false);
                    setRelayOpen(false);
                    setForgetOpen(false);
                    setVehicleOpen(false);
                    setVaultOpen(true);
                  } else if (item.action === "ledger") {
                    setSelectedId(null);
                    setVaultOpen(false);
                    setRelayOpen(false);
                    setForgetOpen(false);
                    setVehicleOpen(false);
                    setLedgerOpen(true);
                  } else if (item.action === "relay") {
                    openRelay();
                  } else if (item.action === "forget") {
                    setSelectedId(null);
                    setVaultOpen(false);
                    setLedgerOpen(false);
                    setRelayOpen(false);
                    setVehicleOpen(false);
                    setForgetOpen(true);
                  } else if (item.action === "vehicle") {
                    setSelectedId(null);
                    setVaultOpen(false);
                    setLedgerOpen(false);
                    setRelayOpen(false);
                    setForgetOpen(false);
                    setVehicleOpen(true);
                  } else if (item.action === "history") {
                    setBrowserHistoryOpen(true);
                  }
                }}
                onMouseEnter={() => preloadNavigationTarget(item.action, item.view)}
                onFocus={() => preloadNavigationTarget(item.action, item.view)}
                title={enabled ? item.label : t("将在后续里程碑开放")}
              >
                <span className="nav-icon" aria-hidden="true">
                  <Icon name={item.icon} size={18} />
                </span>
                <span className="nav-label">{item.label}</span>
                {item.action === "relay" && relayUnread > 0 && (
                  <span className="relay-badge" aria-hidden="true">{relayBadgeText}</span>
                )}
                {item.action === "settings" && modelConnectionFailures.length > 0 && (
                  <span className="model-settings-alert-dot" aria-hidden="true" />
                )}
                {item.view === "inbox" && memoCounts !== null && (
                  <span className="nav-count">{memoCounts.inbox_count}</span>
                )}
                {item.view === "resource" && memoCounts !== null && (
                  <span className="nav-count">{memoCounts.resource_count}</span>
                )}
                {item.view === "image" && memoCounts !== null && (
                  <span className="nav-count">{memoCounts.image_count}</span>
                )}
                {item.view === "review" && reviewQueue !== null && (
                  <span className="nav-count">
                    {reviewQueue.word_count +
                      reviewQueue.resource_count +
                      reviewQueue.idea_count}
                  </span>
                )}
                {item.action === "health" && healthIssueCount > 0 && (
                  <span className="nav-count" title={t("{healthIssueCount} 个网页需要检查", { healthIssueCount })}>
                    {formatNavCount(healthIssueCount)}
                  </span>
                )}
                {item.action === "vault" && vaultReminderCount > 0 && (
                  <span className="nav-count" title={t("上次解锁时有 {vaultReminderCount} 条密码提醒", { vaultReminderCount })}>
                    {vaultReminderCount}
                  </span>
                )}
                {item.action === "vehicle" && vehicleReminderCount > 0 && (
                  <span className="nav-count" title={t("有 {vehicleReminderCount} 条保养提醒", { vehicleReminderCount })}>
                    {vehicleReminderCount}
                  </span>
                )}
              </button>
              </Fragment>
            );
          })}
        </nav>
        <div className="account-block">
          <span className="avatar">{authUser.display_name.slice(0, 1)}</span>
          <span>{authUser.email ?? authUser.display_name}</span>
          <button
            className="account-logout"
            onClick={() => {
              // 退出登录前先锁定，内存里不留解锁后的库密钥。
              lockVaultSession();
              saveVaultReminderCount(0);
              void onLogout();
            }}
            type="button"
          >{t("退出")}</button>
        </div>
      </aside>
  );
}
