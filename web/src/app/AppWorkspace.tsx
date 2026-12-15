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
import { parseClipboardWord } from "../clipboardWord";
import { TRASH_RETENTION_DAYS, effectiveSort } from "../memoListHelpers";
import type { MemoSort } from "../types";
import { lockVaultSession } from "../vaultSession";
import { saveVaultReminderCount } from "../vaultReminderBadge";
import { highlightMentionMatch } from "../webMention";
import { sourceHost } from "../webUrl";
import {
  greetingForHour,
  headingDateFormatter,
  navigation,
  timeFormatter,
  viewCopy,
} from "../workspaceViews";
import { useAppView } from "./appView";

export function AppWorkspace() {
  const {
    activeType,
    applyCaptureTypeSuggestion,
    applyWordLookup,
    authUser,
    batchBusy,
    batchSelection,
    browserHistoryOpen,
    captureHasContent,
    captureRef,
    captureTypeSuggestion,
    clearWordLookup,
    categoryRules,
    categorySettingsLoading,
    categorySettingsOpen,
    categorySettingsRef,
    changeQuickAccessHidden,
    chooseOpenBrowserTab,
    classificationPanelMounted,
    classificationReviewCount,
    classificationToolsOpen,
    copy,
    creating,
    currentResultCount,
    currentTheme,
    debouncedResourceQuery,
    dismissedSuggestionKey,
    duplicateResource,
    duplicateWord,
    effectiveClassificationCount,
    enterWordCapture,
    fillWordFromClipboard,
    finishedImageTaskIds,
    forgetOpen,
    handleCancelImageUpload,
    handleCaptureBodyChange,
    handleCreate,
    handleExport,
    handleForceDuplicateResource,
    handleForceDuplicateWord,
    handleLibraryImport,
    handleLookupWord,
    handleMergeDuplicateWord,
    handleResourceOpened,
    handleReviewArchiveIdea,
    handleReviewOpenResource,
    handleReviewOrganizeIdea,
    handleReviewSkip,
    handleReviewStarResource,
    handleReviewWord,
    handleSaveReviewSettings,
    handleSearchChange,
    handleThemeChange,
    handleTrashBulkAction,
    handleUndoSave,
    handleViewDuplicateResource,
    handleViewDuplicateWord,
    handleWordImport,
    healthIssueCount,
    imageCategoryFilter,
    imageDragActive,
    imageDuplicateNotice,
    imageInputRef,
    imageUploadTasks,
    isExporting,
    isImporting,
    languageButtonLabel,
    ledgerOpen,
    libraryImportInputRef,
    loadCurrentMemos,
    loadReviewQueue,
    loadState,
    matchedOpenBrowserTabs,
    memoCounts,
    memoRowActions,
    memoSort,
    memos,
    message,
    newBody,
    newExample,
    newPhonetic,
    newTitle,
    newUrl,
    nextLanguageOption,
    nextTheme,
    openBrowserTabs,
    openBrowserTabsError,
    openBrowserTabsLoading,
    openLinkedMemo,
    openRelay,
    pageSize,
    queueImageFiles,
    quickAccessItems,
    quickAccessLoaded,
    quickAccessUndo,
    refreshCategorySettings,
    refreshMemoCounts,
    relayBadgeText,
    relayInbox,
    relayOpen,
    relayUnread,
    relayUnreadLabel,
    removeImageUploadTasks,
    removeWebAttachment,
    resourceCategories,
    resourceCategoryFilter,
    resourcePage,
    resourcePageCount,
    resourceQuery,
    resourceSearchRef,
    resourceStarredOnly,
    resourceViewMode,
    retryImageUploadTasks,
    retryableImageTaskIds,
    reviewBusy,
    reviewDueCount,
    reviewFilter,
    reviewQueue,
    reviewScheduledCount,
    reviewSettings,
    reviewSettingsBusy,
    searchActive,
    searchQuery,
    searchRef,
    searchSort,
    selectedId,
    setBatchBusy,
    setBatchSelection,
    setBookmarkImportOpen,
    setBrowserHistoryOpen,
    setCategorySettingsOpen,
    setClassificationReviewCount,
    setClassificationToolsMounted,
    setClassificationToolsOpen,
    setCloudAccountOpen,
    setDismissedSuggestionKey,
    setEbookCollectOpen,
    setForgetOpen,
    setHealthCenterOpen,
    setImageCategoryFilter,
    setImageDragActive,
    setLanguagePreference,
    setLedgerOpen,
    setMemoSort,
    setMessage,
    setModelSettingsOpen,
    setNewBody,
    setNewExample,
    setNewPhonetic,
    setNewTitle,
    setNewUrl,
    setPageSize,
    setRelayOpen,
    setResourceCategoryFilter,
    setResourcePage,
    setResourceQuery,
    setResourceStarredOnly,
    setResourceViewMode,
    setReviewFilter,
    setSearchQuery,
    setSearchSort,
    setSelectedId,
    setShortcutHelpOpen,
    setVaultOpen,
    setVoicePanelOpen,
    setWebAttachmentHelp,
    setWordLookupSelection,
    showBrowserPageHelp,
    showMemo,
    showRelayNotice,
    switchType,
    t,
    themeButtonLabel,
    trashBulkAction,
    trashTotalCount,
    undoMemo,
    updatingResourceId,
    urlRef,
    vaultOpen,
    vaultReminderCount,
    viewQuery,
    webAttachment,
    webAttachmentHelp,
    webCommandOpen,
    webMentionQuery,
    wordImportInputRef,
    wordLookup,
    wordLookupBusy,
    wordLookupSelection,
    wordRef
  } = useAppView();

  return (
      <div className="workspace">
        <header className="top-bar">
          <div className="search-box">
            <Icon name="search" size={18} />
            <input
              ref={searchRef}
              aria-label={t("搜索全部内容")}
              value={searchQuery}
              onChange={(event) => handleSearchChange(event.target.value)}
              // 网页资料页的 / 聚焦本页搜索框，顶栏不再标注快捷键。
              placeholder={activeType === "resource" ? t("搜索全部内容") : t("搜索全部内容（/）")}
              maxLength={200}
            />
            {searchQuery && (
              <button
                type="button"
                aria-label={t("清除搜索")}
                onClick={() => setSearchQuery("")}
              ><Icon name="close" size={16} /></button>
            )}
          </div>
          <span className="sync-status"><span className="sync-dot" />{t(" 已同步")}</span>
          <button
            type="button"
            className="top-bar-button theme-toggle"
            onClick={() => handleThemeChange(nextTheme.value)}
            aria-label={themeButtonLabel}
            title={themeButtonLabel}
          ><Icon name={currentTheme.icon} size={18} /></button>
          <button
            type="button"
            className="top-bar-button theme-toggle language-toggle"
            onClick={() => setLanguagePreference(nextLanguageOption.value)}
            aria-label={languageButtonLabel}
            title={languageButtonLabel}
          ><Icon name="language" size={18} /></button>
          <button
            type="button"
            className="model-settings-open"
            onClick={() => setModelSettingsOpen(true)}
            aria-label={t("打开设置")}
          ><Icon name="settings" size={18} /><span className="top-bar-label">{t("设置")}</span></button>
          <div className="data-export-controls">
            <input
              ref={wordImportInputRef}
              className="sr-only"
              type="file"
              accept=".json,.csv,application/json,text/csv"
              aria-label={t("导入单词文件")}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) {
                  void handleWordImport(file);
                }
              }}
            />
            <input
              ref={libraryImportInputRef}
              className="sr-only"
              type="file"
              accept=".json,.csv,application/json,text/csv"
              aria-label={t("导入备份文件")}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) {
                  void handleLibraryImport(file);
                }
              }}
            />
            <DataMenu
              busyLabel={isImporting ? t("导入中…") : isExporting ? t("导出中…") : ""}
              onImportLibrary={() => libraryImportInputRef.current?.click()}
              onImportWords={() => wordImportInputRef.current?.click()}
              onExport={(format) => void handleExport(format)}
            />
          </div>
          <button
            className={`trash-shortcut${!vaultOpen && !ledgerOpen && !relayOpen && !forgetOpen && activeType === "inbox" ? " active" : ""}`}
            type="button"
            onClick={() => switchType("inbox")}
            aria-label={t("收件箱")}
          >
            <Icon name="inbox" size={18} /><span className="top-bar-label">{t("收件箱")}</span>
          </button>
          <button
            className={`trash-shortcut${!vaultOpen && !ledgerOpen && !relayOpen && !forgetOpen && activeType === "trash" ? " active" : ""}`}
            type="button"
            onClick={() => switchType("trash")}
            aria-label={t("回收站")}
          >
            <Icon name="trash" size={18} /><span className="top-bar-label">{t("回收站")}</span>
          </button>
          <button
            className={`trash-shortcut${vaultOpen ? " active" : ""}`}
            type="button"
            onClick={() => {
              setSelectedId(null);
              setLedgerOpen(false);
              setRelayOpen(false);
              setForgetOpen(false);
              setVaultOpen(true);
            }}
            aria-label={vaultReminderCount > 0 ? t("密码库，{vaultReminderCount} 条提醒", { vaultReminderCount }) : t("密码库")}
          >
            <Icon name="vault" size={18} /><span className="top-bar-label">{t("密码库")}</span>
            {vaultReminderCount > 0 && <span className="vault-shortcut-badge" aria-hidden="true">{vaultReminderCount}</span>}
          </button>
          <button className={`trash-shortcut${ledgerOpen ? " active" : ""}`} type="button"
            aria-label={t("记账")} onClick={() => {
              setSelectedId(null); setVaultOpen(false); setRelayOpen(false); setForgetOpen(false); setLedgerOpen(true);
            }}>
            <Icon name="ledger" size={18} /><span className="top-bar-label">{t("记账")}</span>
          </button>
          <button className={`trash-shortcut${forgetOpen ? " active" : ""}`} type="button"
            aria-label={t("易忘事项")} onClick={() => {
              setSelectedId(null); setVaultOpen(false); setLedgerOpen(false); setRelayOpen(false); setForgetOpen(true);
            }}>
            <Icon name="forget" size={18} /><span className="top-bar-label">{t("易忘事项")}</span>
          </button>
          <button className={`trash-shortcut${relayOpen ? " active" : ""}`} type="button"
            aria-label={relayUnreadLabel ?? t("传输")} onClick={openRelay}>
            <Icon name="swap" size={18} /><span className="top-bar-label">{t("传输")}</span>
            {relayUnread > 0 && <span className="relay-badge" aria-hidden="true">{relayBadgeText}</span>}
          </button>
          <button
            className={`trash-shortcut${browserHistoryOpen ? " active" : ""}`}
            type="button"
            onClick={() => setBrowserHistoryOpen(true)}
            aria-label={t("浏览历史")}
          >
            <Icon name="history" size={18} /><span className="top-bar-label">{t("浏览历史")}</span>
          </button>
        </header>

        {showRelayNotice && !relayOpen && (
          <div className="status-message relay-status">
            <span role="status">{t("收到新的传输内容")}</span>
            <button type="button" onClick={openRelay}>{t("打开传输")}</button>
          </div>
        )}

        <main className="main-content">
          {forgetOpen ? <ForgetPanel /> : relayOpen ? <RelayPanel inbox={relayInbox} /> : ledgerOpen ? <LedgerPanel /> : vaultOpen ? <VaultPanel /> : <>
          <div className="page-heading">
            {activeType === "all" ? (
              <div>
                <h1>{t("{value}，{display_name}", { value: greetingForHour(new Date().getHours()), display_name: authUser.display_name })}</h1>
                <p className="page-subtitle">{headingDateFormatter().format(new Date())} · {copy.eyebrow}</p>
              </div>
            ) : (
              <div>
                <h1>{copy.title}</h1>
                <p className="page-subtitle">{copy.eyebrow}</p>
              </div>
            )}
            <span className="page-count">
              {activeType === "review" && reviewQueue
                ? t("今日计划 {reviewScheduledCount} 条 · 待处理 {reviewDueCount} 条", { reviewScheduledCount, reviewDueCount })
                : activeType === "inbox"
                  ? t("{currentResultCount} 条待整理", { currentResultCount })
                : activeType === "trash"
                  ? t("{currentResultCount} 条待恢复", { currentResultCount })
                : activeType === "resource" && memoCounts !== null
                  ? t("{resource_count} 条资料", { resource_count: memoCounts.resource_count })
                : activeType === "image" && memoCounts !== null
                  ? t("{image_count} 张图片", { image_count: memoCounts.image_count })
                  : t("{currentResultCount} 条内容", { currentResultCount })}
            </span>
          </div>

          {activeType === "trash" && (
            <section className="trash-bulk-toolbar" aria-label={t("回收站批量操作")}>
              <div>
                <strong>{t("回收站操作")}</strong>
                <p>{t("共 {trashTotalCount} 条，一键操作覆盖回收站全部内容。", { trashTotalCount })}</p>
              </div>
              <div className="trash-bulk-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={loadState === "loading" || trashBulkAction !== null || trashTotalCount === 0}
                  onClick={() => void handleTrashBulkAction("restore")}
                >{trashBulkAction === "restore" ? t("正在还原…") : t("一键还原")}</button>
                <button
                  type="button"
                  className="danger"
                  disabled={loadState === "loading" || trashBulkAction !== null || trashTotalCount === 0}
                  onClick={() => void handleTrashBulkAction("empty")}
                >{trashBulkAction === "empty" ? t("正在清空…") : t("一键清空")}</button>
              </div>
            </section>
          )}

          {activeType === "all" && !searchQuery.trim() && (
            <QuickAccess
              items={quickAccessItems}
              loaded={quickAccessLoaded}
              onOpen={handleResourceOpened}
              onRemove={(memo) => void changeQuickAccessHidden(memo, true)}
            />
          )}

          {activeType === "all" && !searchQuery.trim() && reviewQueue && (
            <section className="today-review-card">
              <div className="today-review-copy">
                <span className="today-review-icon" aria-hidden="true"><Icon name="review" size={20} /></span>
                <div>
                  <p className="today-review-label">{t("今日回顾")}</p>
                  <h2>{reviewScheduledCount === 0 ? t("今天的回顾都完成了") : t("今天计划 {reviewScheduledCount} 条", { reviewScheduledCount })}</h2>
                </div>
              </div>
              <div className="today-review-stats">
                <span><strong>{reviewQueue.word_count}</strong>{t("个单词")}</span>
                <span><strong>{reviewQueue.resource_count}</strong>{t("篇待读")}</span>
                <button
                  type="button"
                  className="today-review-inbox-link"
                  onClick={() => switchType("inbox")}
                >
                  <strong>{reviewQueue.idea_count}</strong>{t("条待整理")}
                </button>
              </div>
              <button
                type="button"
                className="today-review-start"
                onClick={() => switchType("review")}
                disabled={reviewScheduledCount === 0}
              >
                {reviewScheduledCount === 0 ? t("今天已完成") : t("开始回顾")}
              </button>
            </section>
          )}

          {activeType === "review" && <WeeklyDigest onOpen={showMemo} />}

          {activeType === "review" && (
            <ReviewPanel
              queue={reviewQueue}
              filter={reviewFilter}
              loading={loadState === "loading"}
              busy={reviewBusy}
              onFilterChange={(nextFilter) => {
                setReviewFilter(nextFilter);
                void loadReviewQueue(nextFilter);
              }}
              onSkip={(memo) => void handleReviewSkip(memo)}
              onReviewWord={(memo, feedback) => void handleReviewWord(memo, feedback)}
              onOpenResource={(memo) => void handleReviewOpenResource(memo)}
              onStarResource={(memo) => void handleReviewStarResource(memo)}
              onOrganizeIdea={(memo, title, body) =>
                void handleReviewOrganizeIdea(memo, title, body)
              }
              onArchiveIdea={(memo) => void handleReviewArchiveIdea(memo)}
              reviewSettings={reviewSettings}
              reviewSettingsBusy={reviewSettingsBusy}
              onSaveReviewSettings={handleSaveReviewSettings}
            />
          )}

          {activeType === "image" && (
            <section className="image-capture-card" aria-label={t("收藏图片")}>
              <input
                ref={imageInputRef}
                className="sr-only"
                type="file"
                accept="image/*"
                multiple
                aria-label={t("选择图片文件")}
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  if (files.length > 0) {
                    queueImageFiles(files);
                  }
                }}
              />
              <div
                className={`image-dropzone${imageDragActive ? " dragging" : ""}`}
                role="button"
                tabIndex={0}
                onClick={() => imageInputRef.current?.click()}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    imageInputRef.current?.click();
                  }
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  setImageDragActive(true);
                }}
                onDragEnter={(event) => {
                  event.preventDefault();
                  setImageDragActive(true);
                }}
                onDragLeave={(event) => {
                  if (event.currentTarget.contains(event.relatedTarget as Node)) {
                    return;
                  }
                  setImageDragActive(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setImageDragActive(false);
                  queueImageFiles(Array.from(event.dataTransfer.files));
                }}
              >
                <span className="image-dropzone-icon" aria-hidden="true"><Icon name="image" size={20} /></span>
                <strong>{t("点击选择、拖入或按 Ctrl/⌘+V 粘贴图片")}</strong>
                <span>
                  {t("支持 PNG、JPEG、WebP、GIF，单张不超过 20 MB，可一次选择多张。")}
                </span>
              </div>
              {imageUploadTasks.length > 0 && (
                <>
                  {(retryableImageTaskIds.length > 0 || finishedImageTaskIds.length > 0) && (
                    <div className="image-upload-toolbar">
                      {retryableImageTaskIds.length > 0 && (
                        <button
                          type="button"
                          className="image-upload-action"
                          onClick={() => retryImageUploadTasks(retryableImageTaskIds)}
                        >
                          {t("全部重试（{count}）", { count: retryableImageTaskIds.length })}
                        </button>
                      )}
                      {finishedImageTaskIds.length > 0 && (
                        <button
                          type="button"
                          className="image-upload-action"
                          onClick={() => removeImageUploadTasks(finishedImageTaskIds)}
                        >
                          {t("清除已完成")}
                        </button>
                      )}
                    </div>
                  )}
                  <ul className="image-upload-list">
                    {imageUploadTasks.map((task) => (
                      <li className={`image-upload-item ${task.status}`} key={task.id}>
                        <span className="image-upload-name">{task.name}</span>
                        <span className="image-upload-state" role={task.status === "error" ? "alert" : undefined}>
                          {task.status === "pending" && t("等待上传")}
                          {task.status === "uploading" && t("正在上传…")}
                          {task.status === "done" && t("已收藏")}
                          {task.status === "cancelling" && t("正在取消…")}
                          {task.status === "cancelled" && t("已取消")}
                          {task.status === "error" && imageUploadErrorText(task)}
                        </span>
                        {task.note && (
                          <span className="image-upload-note">{task.note}</span>
                        )}
                        {(task.status === "pending" || task.status === "error") && (
                          <span className="image-upload-actions">
                            {task.status === "error" && task.retryable && (
                              <button
                                type="button"
                                className="image-upload-action"
                                aria-label={t("重试上传 {name}", { name: task.name })}
                                onClick={() => retryImageUploadTasks([task.id])}
                              >
                                {t("重试")}
                              </button>
                            )}
                            {task.status === "error" && !task.retryable ? (
                              <button
                                type="button"
                                className="image-upload-action"
                                aria-label={t("移除上传任务 {name}", { name: task.name })}
                                onClick={() => removeImageUploadTasks([task.id])}
                              >
                                {t("移除")}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="image-upload-action"
                                aria-label={t("取消上传 {name}", { name: task.name })}
                                onClick={() => void handleCancelImageUpload(task.id)}
                              >
                                {t("取消")}
                              </button>
                            )}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          )}

          {activeType !== "all" && activeType !== "review" && activeType !== "inbox" && activeType !== "trash" && activeType !== "image" && (
          <form
            className={`capture-card capture-${activeType}${captureHasContent ? " has-content" : ""}`}
            onSubmit={handleCreate}
          >
            <label
              className="capture-label"
              htmlFor={
                activeType === "idea"
                  ? "quick-capture"
                  : activeType === "resource" ? "resource-url" : "word-lemma"
              }
            >
              {activeType === "idea"
                ? t("快速记录")
                : activeType === "resource" ? t("保存网页资料") : t("收藏英语单词")}
            </label>
            {captureTypeSuggestion &&
              captureTypeSuggestion.type !== activeType &&
              captureTypeSuggestion.key !== dismissedSuggestionKey && (
                <div className="capture-type-suggestion" role="status">
                  <span>{captureTypeSuggestion.reason}</span>
                  <button
                    type="button"
                    onClick={() => applyCaptureTypeSuggestion(captureTypeSuggestion)}
                  >
                    {t("切换为{itemLabel}", { itemLabel: viewCopy[captureTypeSuggestion.type].itemLabel })}
                  </button>
                  <button
                    type="button"
                    className="capture-type-suggestion-dismiss"
                    aria-label={t("暂不切换内容类型")}
                    onClick={() => setDismissedSuggestionKey(captureTypeSuggestion.key)}
                  >
                    {t("暂不")}
                  </button>
                </div>
              )}
            {activeType === "resource" && (
              <div className="resource-fields">
                <input
                  id="resource-url"
                  ref={urlRef}
                  value={newUrl}
                  onChange={(event) => setNewUrl(event.target.value)}
                  placeholder={t("粘贴网址，例如 https://example.com/article")}
                  inputMode="url"
                  autoCapitalize="none"
                  maxLength={2_048}
                />
                <input
                  className="capture-extra"
                  value={newTitle}
                  onChange={(event) => setNewTitle(event.target.value)}
                  placeholder={t("标题（可选）")}
                  maxLength={200}
                />
              </div>
            )}
            {activeType === "resource" && webAttachment && (
              <div className="web-attachment-card capture-extra">
                {webAttachment.favicon_url ? (
                  <img
                    src={webAttachment.favicon_url}
                    alt=""
                    onError={(event) => {
                      event.currentTarget.style.display = "none";
                    }}
                  />
                ) : (
                  <span className="web-attachment-icon"><ResourceLinkGlyph /></span>
                )}
                <span>
                  <em>{t("@网页")}</em>
                  <strong>{webAttachment.page_title}</strong>
                  <small>{sourceHost(webAttachment.page_url)} · {webAttachment.page_url}</small>
                </span>
                <button type="button" aria-label={t("移除网页附件")} onClick={removeWebAttachment}><Icon name="close" size={16} /></button>
              </div>
            )}
            {activeType === "resource" && webAttachmentHelp && !webAttachment && (
              <div className="web-attachment-help capture-extra">
                <div className="web-attachment-help-copy">
                  <strong>{t("@网页暂未读取到可收藏的网页")}</strong>
                  <span>{t("这不代表扩展未安装。请先打开普通公网 HTTP(S) 网页，再输入 @ 重试；浏览器设置页、新标签页和本地页面不会出现在列表中。")}</span>
                  <small>{t("已安装扩展：请确认扩展已启用、允许访问本站，并刷新 MemoIsle 页面。更新扩展文件后需在扩展管理中点击重新加载。")}</small>
                </div>
                <div className="web-attachment-help-actions">
                  <a
                    href={browserExtensionDownloadUrl()}
                    download={browserExtensionArchiveFilename()}
                  >{t("下载扩展")}</a>
                  <button
                    type="button"
                    onClick={() => {
                      setWebAttachmentHelp(false);
                      urlRef.current?.focus();
                    }}
                  >{t("粘贴网址")}</button>
                </div>
              </div>
            )}
            {activeType === "word" && (
              <div className="word-fields">
                <input
                  id="word-lemma"
                  ref={wordRef}
                  value={newTitle}
                  onChange={(event) => {
                    setNewTitle(event.target.value);
                    clearWordLookup();
                  }}
                  onPaste={(event) => {
                    const text = event.clipboardData.getData("text");
                    const draft = parseClipboardWord(text);
                    if (!draft || (!draft.phonetic && !draft.meaning)) {
                      return;
                    }
                    event.preventDefault();
                    setNewTitle(draft.lemma);
                    clearWordLookup();
                    if (draft.phonetic) {
                      setNewPhonetic(draft.phonetic);
                    }
                    if (draft.meaning) {
                      setNewBody(draft.meaning);
                    }
                    setMessage(t("已从剪贴板填入「{lemma}」，确认后保存。", { lemma: draft.lemma }));
                  }}
                  placeholder={t("单词或短语，输入后自动填入中文释义")}
                  autoCapitalize="none"
                  maxLength={200}
                />
                <div className="word-phonetic-play-row capture-extra">
                  <input
                    value={newPhonetic}
                    onChange={(event) => setNewPhonetic(event.target.value)}
                    placeholder={t("音标（输入后点右侧播放）")}
                    maxLength={120}
                  />
                  <WordPronunciation
                    lemma={newTitle}
                    usAudioUrl={wordLookup?.us_audio_url}
                    ukAudioUrl={wordLookup?.uk_audio_url}
                  />
                </div>
              </div>
            )}
            {activeType === "word" && (
              <div className="capture-extra">
                <div className="word-lookup-toolbar">
                  <span className="word-lookup-hint">
                    {wordLookupBusy
                      ? t("正在填入中文释义、音标和例句…")
                      : t("输入单词后自动填入中文释义、音标和例句")}
                  </span>
                  <button
                    type="button"
                    className="word-lookup-button"
                    disabled={!newTitle.trim() || wordLookupBusy || creating}
                    onClick={() => void handleLookupWord()}
                  >
                    {wordLookupBusy ? t("正在查词…") : t("重新查词")}
                  </button>
                  {wordLookup && (
                    <button
                      type="button"
                      className="word-lookup-clear"
                      onClick={clearWordLookup}
                    >
                      {t("清除预览")}
                    </button>
                  )}
                </div>
                {wordLookup && (
                  <WordDictionaryPreview
                    preview={wordLookup}
                    selectedIndices={wordLookupSelection}
                    busy={wordLookupBusy || creating}
                    onToggle={(index) => {
                      setWordLookupSelection((current) =>
                        current.includes(index)
                          ? current.filter((item) => item !== index)
                          : [...current, index],
                      );
                    }}
                    onApply={applyWordLookup}
                    onClose={clearWordLookup}
                  />
                )}
              </div>
            )}
            <div className="capture-textarea-area">
              <textarea
                id="quick-capture"
                ref={captureRef}
                value={newBody}
                onChange={(event) => handleCaptureBodyChange(event.target.value)}
                placeholder={
                  activeType === "idea"
                    ? t("写下此刻的想法，稍后再整理……")
                    : activeType === "resource"
                      ? t("添加备注，输入 @ 后可继续打字筛选当前浏览器打开的网页")
                      : t("中文释义（输入单词后自动填入，也可手改）")
                }
                rows={activeType === "idea" ? 3 : 2}
                maxLength={50_000}
              />
              {activeType === "resource" && webCommandOpen && (
                <div className="capture-command-menu" role="menu">
                  <div className="capture-command-heading">
                    <strong>
                      {webMentionQuery
                        ? t("@网页 · 匹配“{webMentionQuery}”", { webMentionQuery })
                        : t("@网页 · 当前浏览器")}
                    </strong>
                    <small>
                      {webMentionQuery
                        ? t("按标题、网址或站点名筛选，点选后即可附加")
                        : t("选择当前浏览器打开的网页，不限标签页 · 按 Ctrl/⌘+Shift+Alt+B 直接收藏最近浏览的网页")}
                    </small>
                  </div>
                  {openBrowserTabsLoading && (
                    <div className="capture-command-empty">{t("正在读取当前浏览器网页……")}</div>
                  )}
                  {!openBrowserTabsLoading &&
                    matchedOpenBrowserTabs.map((tab) => (
                    <div className="capture-open-tab" key={tab.id}>
                      <button
                        type="button"
                        role="menuitem"
                        className="capture-open-tab-select"
                        onClick={() => chooseOpenBrowserTab(tab)}
                      >
                        {tab.favicon_url ? (
                          <img src={tab.favicon_url} alt="" loading="lazy" decoding="async" />
                        ) : (
                          <span className="capture-command-icon"><ResourceLinkGlyph /></span>
                        )}
                        <span>
                          <strong>
                            {highlightMentionMatch(tab.page_title, webMentionQuery)}
                          </strong>
                          <small>
                            {highlightMentionMatch(
                              sourceHost(tab.page_url),
                              webMentionQuery,
                            )}{" "}
                            · {t("最近同步 {time}", { time: timeFormatter().format(new Date(tab.last_seen_at)) })}
                          </small>
                        </span>
                      </button>
                    </div>
                  ))}
                  {!openBrowserTabsLoading &&
                    openBrowserTabs.length > 0 &&
                    matchedOpenBrowserTabs.length === 0 && (
                    <div className="capture-command-empty">
                      <span>{t("没有标题或网址包含“{webMentionQuery}”的打开网页", { webMentionQuery })}</span>
                    </div>
                  )}
                  {!openBrowserTabsLoading &&
                    openBrowserTabs.length === 0 &&
                    openBrowserTabsError && (
                    <div className="capture-command-empty">
                      <span>{t("无法读取当前浏览器网页：{openBrowserTabsError}", { openBrowserTabsError })}</span>
                      <button type="button" onClick={showBrowserPageHelp}>{t("查看连接方式")}</button>
                    </div>
                  )}
                  {!openBrowserTabsLoading &&
                    openBrowserTabs.length === 0 &&
                    !openBrowserTabsError && (
                    <div className="capture-command-empty">
                      <span>{t("未发现当前浏览器打开的网页")}</span>
                      <button type="button" onClick={showBrowserPageHelp}>{t("查看连接方式")}</button>
                    </div>
                  )}
                </div>
              )}
            </div>
            {activeType === "word" && (
              <textarea
                className="word-example capture-extra"
                value={newExample}
                onChange={(event) => setNewExample(event.target.value)}
                placeholder={t("例句（输入单词后自动填入，也可手改）")}
                rows={2}
                maxLength={5_000}
              />
            )}
            {activeType === "word" && (
              <button
                type="button"
                className="clipboard-fill capture-extra"
                onClick={() => void fillWordFromClipboard({ overwrite: true, silent: false })}
              >
                {t("从剪贴板填入")}
              </button>
            )}
            <div className="capture-footer">
              <div className="capture-types" role="group" aria-label={t("内容类型")}>
                <button
                  type="button"
                  className={activeType === "idea" ? "type-pill active" : "type-pill"}
                  onClick={() => switchType("idea")}
                ><Icon name="idea" size={16} />{t(" 灵感")}</button>
                <button
                  type="button"
                  className={activeType === "word" ? "type-pill active" : "type-pill"}
                  onClick={enterWordCapture}
                ><Icon name="word" size={16} />{t(" 单词")}</button>
                <button
                  type="button"
                  className={activeType === "resource" ? "type-pill active" : "type-pill"}
                  onClick={() => switchType("resource")}
                >
                  <Icon name="link" size={16} />
                  {t("资料")}
                </button>
                <button
                  type="button"
                  className="type-pill voice-pill"
                  onClick={() => setVoicePanelOpen(true)}
                >
                  <Icon name="audio" size={16} />
                  {t("语音")}
                </button>
              </div>
              <button
                type="submit"
                disabled={
                  creating ||
                  (activeType === "idea"
                    ? !newBody.trim()
                    : activeType === "resource" ? !newUrl.trim() : !newTitle.trim())
                }
              >
                {creating ? t("保存中…") : t("保存{itemLabel}", { itemLabel: copy.itemLabel })}
              </button>
            </div>
          </form>
          )}

          {activeType === "resource" && (
            <div className="resource-library-tools" role="toolbar" aria-label={t("整理工具")}>
              <span className="resource-tool-actions">
                <button type="button" onClick={() => setHealthCenterOpen(true)}>
                  <Icon name="health" size={16} />{t(" 网页巡检")}{healthIssueCount > 0 ? ` ${healthIssueCount}` : ""}
                </button>
                <button type="button" onClick={() => setBookmarkImportOpen(true)}>
                  <Icon name="upload" size={16} />{t(" 导入浏览器书签")}
                </button>
                <button type="button" onClick={() => setCloudAccountOpen(true)}>
                  <Icon name="cloud" size={16} />{t(" 云盘绑定")}
                </button>
                <button type="button" onClick={() => setEbookCollectOpen(true)}>
                  <Icon name="book" size={16} />{t(" 收藏电子书")}
                </button>
                <button
                  type="button"
                  aria-expanded={categorySettingsOpen}
                  aria-controls="category-settings-panel"
                  onClick={() => setCategorySettingsOpen((open) => !open)}
                >
                  <Icon name="settings" size={16} />{t(" 分类模板")}
                </button>
                <button
                  type="button"
                  aria-expanded={classificationToolsOpen}
                  aria-controls="classification-tools"
                  onClick={() => {
                    // 第一次展开才挂载整理工具，顺带把它的代码块下载好。
                    setClassificationToolsMounted(true);
                    setClassificationToolsOpen((open) => !open);
                  }}
                  onMouseEnter={preloadClassificationTools}
                  onFocus={preloadClassificationTools}
                >
                  <Icon name="idea" size={16} />{t(" 智能分类")}{effectiveClassificationCount > 0 ? t(" · 待确认 {classificationReviewCount}", { classificationReviewCount: effectiveClassificationCount }) : ""}
                </button>
              </span>
            </div>
          )}

          {activeType === "resource" && categorySettingsOpen && (
            <section
              id="category-settings-panel"
              ref={categorySettingsRef}
              className="category-settings-panel"
              aria-label={t("自定义分类模板和规则")}
            >
              <CategoryTemplatePanel
                categories={resourceCategories}
                rules={categoryRules}
                loading={categorySettingsLoading}
                onRefresh={refreshCategorySettings}
              />
            </section>
          )}

          {/* 第一次展开才挂载；之后折叠时保持挂载，后台分类进度与待确认数仍会刷新。 */}
          {classificationPanelMounted && (
            <div id="classification-tools" hidden={!classificationToolsOpen}>
              <ResourceClassificationPanel
                onChanged={() => {
                  void loadCurrentMemos(false);
                  void refreshMemoCounts();
                }}
                onReviewCount={setClassificationReviewCount}
              />
              <CategoryGenerator
                categories={resourceCategories}
                onAdded={refreshCategorySettings}
              />
            </div>
          )}

          {activeType === "image" && <ImageOrganizationPanel
            selected={memos.filter((memo) => batchSelection.has(memo.id)).map((memo) => batchSelection.get(memo.id)!)}
            onChanged={() => { void loadCurrentMemos(false); void refreshMemoCounts(); }} />}

          {message && (
            <div className="status-message" role="status">
              <span>{message}</span>
              {undoMemo && !duplicateWord && !duplicateResource && (
                <button type="button" onClick={() => void handleUndoSave()}>{t("撤销")}</button>
              )}
              {quickAccessUndo?.message === message && (
                <button
                  type="button"
                  onClick={() => void changeQuickAccessHidden(quickAccessUndo.memo, false)}
                >{t("撤销")}</button>
              )}
              {imageDuplicateNotice?.message === message && (
                <button
                  type="button"
                  onClick={() => openLinkedMemo(imageDuplicateNotice.memoId)}
                >{t("查看已有")}</button>
              )}
              {duplicateWord && (
                <span className="status-actions">
                  <button type="button" onClick={handleViewDuplicateWord}>{t("查看")}</button>
                  <button type="button" onClick={() => void handleMergeDuplicateWord()}>{t("合并例句")}</button>
                  <button type="button" onClick={() => void handleForceDuplicateWord()}>{t("仍然保存")}</button>
                </span>
              )}
              {duplicateResource && (
                <span className="status-actions">
                  <button type="button" onClick={handleViewDuplicateResource}>{t("查看已有")}</button>
                  <button type="button" onClick={() => void handleForceDuplicateResource()}>{t("仍然保存")}</button>
                </span>
              )}
            </div>
          )}

          {activeType === "resource" && !resourceQuery.trim() && resourcePage === 1 && (
            <QuickAccess
              compact
              items={quickAccessItems.slice(0, 4)}
              loaded={quickAccessLoaded}
              onOpen={handleResourceOpened}
              onRemove={(memo) => void changeQuickAccessHidden(memo, true)}
            />
          )}

          {activeType !== "review" && (
          <section className="recent-section" aria-labelledby="recent-title">
            <div className="section-heading">
              <h2
                id="recent-title"
                className={
                  !viewQuery.trim() && activeType !== "resource" && activeType !== "all"
                    ? "section-title-quiet"
                    : undefined
                }
              >
                {viewQuery.trim()
                  ? t("“{trim}”的搜索结果", { trim: viewQuery.trim() })
                  : activeType === "resource"
                    ? t("收藏列表")
                    : activeType === "all"
                      ? t("全部内容")
                      : copy.title}
              </h2>
              <div className="section-actions">
                {activeType === "image" && <select aria-label={t("筛选图片分类")} value={imageCategoryFilter}
                  disabled={batchBusy} onChange={(event) => { setImageCategoryFilter(event.target.value); setResourcePage(1); }}>
                  <option value="">{t("全部分类")}</option>
                  {resourceCategories.filter((item) => item.is_active).map((item) =>
                    <option key={item.code} value={item.code}>{item.path || item.name}</option>)}
                </select>}
                <label>
                  <span className="sr-only">{t("排序方式")}</span>
                  <select
                    value={effectiveSort(searchActive ? searchSort : memoSort, activeType === "resource")}
                    onChange={(event) => {
                      const next = event.target.value as MemoSort;
                      if (searchActive) setSearchSort(next);
                      else setMemoSort(next);
                      setResourcePage(1);
                    }}
                  >
                    {searchActive && <option value="relevance">{t("最相关")}</option>}
                    <option value="updated_desc">{t("最近更新")}</option>
                    <option value="updated_asc">{t("最早更新")}</option>
                    <option value="created_desc">{t("最近收藏")}</option>
                    <option value="created_asc">{t("最早收藏")}</option>
                    <option value="title_asc">{t("标题 A–Z")}</option>
                    <option value="title_desc">{t("标题 Z–A")}</option>
                    {activeType === "resource" && <option value="opened_desc">{t("最常打开")}</option>}
                  </select>
                </label>
                {activeType === "resource" && (
                  <span className="view-switch" aria-label={t("资料显示方式")}>
                    <button
                      className={resourceViewMode === "list" ? "active" : ""}
                      onClick={() => setResourceViewMode("list")}
                      aria-label={t("列表视图")}
                      title={t("列表视图")}
                    ><Icon name="list" size={16} /></button>
                    <button
                      className={resourceViewMode === "cards" ? "active" : ""}
                      onClick={() => setResourceViewMode("cards")}
                      aria-label={t("卡片视图")}
                      title={t("卡片视图")}
                    ><Icon name="collection" size={16} /></button>
                  </span>
                )}
                {activeType === "resource" && (
                  <button
                    type="button"
                    className="shortcut-help-button"
                    onClick={() => setShortcutHelpOpen(true)}
                    title={t("查看键盘快捷键（?）")}
                  ><Icon name="keyboard" size={16} />{t(" 快捷键")}</button>
                )}
                <button onClick={() => void loadCurrentMemos()}><Icon name="refresh" size={16} />{t(" 刷新")}</button>
              </div>
            </div>
            {activeType === "resource" && (
              <div className="resource-filter-panel" aria-label={t("资料组合筛选")}>
                <div className="resource-search">
                  <Icon name="search" size={18} />
                  <input
                    ref={resourceSearchRef}
                    aria-label={t("搜索网页收藏")}
                    value={resourceQuery}
                    onChange={(event) => setResourceQuery(event.target.value)}
                    placeholder={t("搜索网页收藏：标题、网址、描述、标签（/）")}
                    maxLength={200}
                  />
                  {resourceQuery && (
                    <button
                      type="button"
                      aria-label={t("清除网页收藏搜索")}
                      onClick={() => setResourceQuery("")}
                    ><Icon name="close" size={16} /></button>
                  )}
                </div>
                <div className="category-filter">
                  <span>{t("分类")}</span>
                  <button
                    className={!resourceCategoryFilter ? "active" : ""}
                    onClick={() => {
                      setResourceCategoryFilter("");
                      setResourcePage(1);
                    }}
                  >{t("全部")}</button>
                  {resourceCategories
                    .filter((category) => category.is_active)
                    .map((category) => (
                      <button
                        className={
                          resourceCategoryFilter === category.code ? "active" : ""
                        }
                        key={category.code}
                        title={category.path || category.name}
                        style={{
                          marginLeft: `${Math.max(0, categoryDepth(category) - 1) * 8}px`,
                        }}
                        onClick={() => {
                          setResourceCategoryFilter(category.code);
                          setResourcePage(1);
                        }}
                      >{category.path || category.name}</button>
                    ))}
                  <label className="star-filter-toggle">
                    <input
                      type="checkbox"
                      checked={resourceStarredOnly}
                      onChange={(event) => {
                        setResourceStarredOnly(event.target.checked);
                        setResourcePage(1);
                      }}
                    />
                    {t("只看星标")}
                  </label>
                </div>
                <div className="resource-filter-result-count" role="status">
                  {debouncedResourceQuery
                    ? <>{t("“{debouncedResourceQuery}”找到 ", { debouncedResourceQuery })}<strong>{currentResultCount}</strong>{t(" 条资料")}</>
                    : <>{t("筛选结果 ")}<strong>{currentResultCount}</strong>{t(" 条资料")}</>}
                </div>
              </div>
            )}
            {loadState === "loading" && (
              <div className="state-panel">
                {viewQuery.trim() ? t("正在搜索资料库……") : t("正在从共享资料库读取{itemLabel}……", { itemLabel: copy.itemLabel })}
              </div>
            )}
            {loadState === "error" && (
              <div className="state-panel error-state">
                <p>{t("暂时无法连接资料库。")}</p>
                <button onClick={() => void loadCurrentMemos()}>{t("重试")}</button>
              </div>
            )}
            {loadState === "ready" && memos.length === 0 && (
              <div className="state-panel empty-state">
                <span className={`empty-icon ${activeType}`}>
                  <Icon name={copy.icon} size={20} />
                </span>
                <h3>{viewQuery.trim() ? t("没有找到匹配内容") : copy.emptyTitle}</h3>
                <p>
                  {viewQuery.trim()
                    ? t("换个关键词，或清除搜索后浏览全部收藏。")
                    : copy.emptyBody}
                </p>
              </div>
            )}
            {loadState === "ready" && <MemoBatchToolbar key={activeType} rows={memos} selected={batchSelection}
              trash={activeType === "trash"} onSelection={setBatchSelection} onBusy={setBatchBusy} onChanged={() => {
                void loadCurrentMemos(false); void refreshMemoCounts();
              }} />}
            {loadState === "ready" && memos.length > 0 && activeType === "image" && (
              <div className={`image-grid${batchSelection.size > 0 ? " multiselect" : ""}`}>
                {memos.map((memo) => (
                  <ImageCard
                    key={memo.id}
                    memo={memo}
                    selected={memo.id === selectedId}
                    batchSelected={batchSelection.has(memo.id)}
                    batchBusy={batchBusy}
                    actions={memoRowActions}
                  />
                ))}
              </div>
            )}
            {loadState === "ready" && memos.length > 0 && activeType !== "image" && (
              <div
                className={
                  (activeType === "resource" && resourceViewMode === "cards"
                    ? "memo-list card-view"
                    : "memo-list")
                  + (batchSelection.size > 0 ? " multiselect" : "")
                }
              >
                {memos.map((memo) => (
                  <MemoListRow
                    key={memo.id}
                    memo={memo}
                    view={activeType}
                    selected={memo.id === selectedId}
                    batchSelected={batchSelection.has(memo.id)}
                    batchBusy={batchBusy}
                    updating={updatingResourceId === memo.id}
                    trashBusy={trashBulkAction !== null}
                    categories={resourceCategories}
                    actions={memoRowActions}
                  />
                ))}
              </div>
            )}
            {loadState === "ready" && (
              <nav className="resource-pagination" aria-label={activeType === "resource" ? t("网页资料分页") : activeType === "trash" ? t("回收站分页") : t("内容列表分页")}>
                <label>{t("每页条数")}<select aria-label={t("每页条数")} value={pageSize} disabled={batchBusy} onChange={(event) => {
                  setPageSize(Number(event.target.value)); setResourcePage(1);
                }}>{[10, 25, 50, 100].map((size) => <option key={size} value={size}>{t("{size} 条", { size })}</option>)}</select></label>
                <button
                  type="button"
                  disabled={resourcePage === 1 || batchBusy}
                  onClick={() => setResourcePage((page) => Math.max(1, page - 1))}
                >
                  {t("上一页")}
                </button>
                <span>
                  {t("第 {resourcePage} / {resourcePageCount} 页 · 共 {currentResultCount} 条", { resourcePage, resourcePageCount, currentResultCount })}
                </span>
                <button
                  type="button"
                  disabled={
                    resourcePage >= resourcePageCount ||
                    batchBusy
                  }
                  onClick={() => setResourcePage((page) => page + 1)}
                >
                  {t("下一页")}
                </button>
              </nav>
            )}
          </section>
          )}
          </>}
        </main>
      </div>
  );
}
