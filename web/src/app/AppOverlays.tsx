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
  AdminBackupPanel,
  BookmarkImportDialog,
  BrowserHistoryDialog,
  CategoryGenerator,
  CategoryTemplatePanel,
  CloudAccountDialog,
  EbookCollectDialog,
  ForgetPanel,
  ImageDuplicatesDialog,
  ImageOrganizationPanel,
  LedgerPanel,
  LinkHealthDialog,
  ModelSettingsDialog,
  RelayPanel,
  ResourceClassificationPanel,
  ResourcePreviewDialog,
  ReviewPanel,
  ShortcutHelpDialog,
  StoragePanel,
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
  greetingForHour,
  headingDateFormatter,
  navigation,
  timeFormatter,
  viewCopy,
} from "../workspaceViews";
import { useAppView } from "./appView";

export function AppOverlays() {
  const {
    backupOpen,
    deferConflict,
    duplicatesOpen,
    isAdmin,
    refreshAfterMaintenance,
    setBackupOpen,
    setDuplicatesOpen,
    setStorageOpen,
    storageOpen,
    activeType,
    authUser,
    bookmarkImportOpen,
    browserHistoryOpen,
    changeQuickAccessHidden,
    closeResourcePreview,
    closeShortcutHelp,
    cloudAccountOpen,
    conflictMemo,
    discardVoiceCapture,
    downloadVoiceCapture,
    ebookCollectOpen,
    enterWordCapture,
    focusCapture,
    forgetOpen,
    vehicleOpen,
    handleArchiveResource,
    handleChangeMemoType,
    handleCopyResourceLink,
    handleMoveToTrash,
    handleResourceTagSearch,
    handleThemeChange,
    healthCenterOpen,
    keepLocalConflict,
    languagePreference,
    ledgerOpen,
    loadCurrentMemos,
    meetingMode,
    meetingRemoteLevel,
    meetingRemoteMissing,
    modelSettingsOpen,
    modelSettingsTab,
    openModelSettings,
    onPasswordChanged,
    openPreviewSource,
    openSavedHistoryMemo,
    pauseVoiceCapture,
    refreshHealthSummary,
    recentResourceTags,
    refreshMemoCounts,
    relayOpen,
    requestVoiceClose,
    resetVoiceCapture,
    resourceCategories,
    resourcePreviewEditing,
    resourcePreviewMemo,
    resumeVoiceCapture,
    saveResourceEdits,
    saveVoiceCapture,
    setBookmarkImportOpen,
    setBrowserHistoryOpen,
    setCloudAccountOpen,
    setEbookCollectOpen,
    setHealthCenterOpen,
    setLanguagePreference,
    setMeetingMode,
    setMessage,
    setModelSettingsOpen,
    setVoiceDiscardConfirmOpen,
    setVoiceText,
    shortcutHelpOpen,
    startVoiceCapture,
    stopVoiceCapture,
    switchType,
    t,
    themePreference,
    typeChangingId,
    updatingResourceId,
    useServerConflict,
    vaultOpen,
    voiceCloseRef,
    voiceDiscardConfirmOpen,
    voiceEngineNotice,
    voiceLevel,
    voicePanelOpen,
    voiceSeconds,
    voiceState,
    voiceText,
    voiceTranscriptionMessage,
    voiceUsesLocalSpeech
  } = useAppView();

  return (
    <>
      {resourcePreviewMemo && (
        <ResourcePreviewDialog
          memo={resourcePreviewMemo}
          categoryLabels={memoCategoryLabels(resourcePreviewMemo, resourceCategories)}
          busy={updatingResourceId === resourcePreviewMemo.id}
          typeChanging={typeChangingId === resourcePreviewMemo.id}
          onClose={closeResourcePreview}
          onSave={(changes) => saveResourceEdits(resourcePreviewMemo, changes)}
          onCopyLink={() => void handleCopyResourceLink(resourcePreviewMemo)}
          onArchive={() => void handleArchiveResource(resourcePreviewMemo)}
          onTrash={() => void handleMoveToTrash(resourcePreviewMemo)}
          onChangeType={(type) => void handleChangeMemoType(resourcePreviewMemo, type)}
          onTagSearch={handleResourceTagSearch}
          onOpenSource={openPreviewSource}
          onQuickAccessHiddenChange={(hidden) =>
            void changeQuickAccessHidden(resourcePreviewMemo, hidden)}
          recentTags={recentResourceTags}
          initialEditing={resourcePreviewEditing}
        />
      )}

      {shortcutHelpOpen && <ShortcutHelpDialog onClose={closeShortcutHelp} />}
      {storageOpen && <StoragePanel
        onClose={() => setStorageOpen(false)}
        onChanged={refreshAfterMaintenance}
      />}
      {duplicatesOpen && <ImageDuplicatesDialog
        initialKind="all"
        onClose={() => setDuplicatesOpen(false)}
        onChanged={refreshAfterMaintenance}
      />}
      {backupOpen && isAdmin && <AdminBackupPanel onClose={() => setBackupOpen(false)} />}

      {conflictMemo && (
        <div className="dialog-backdrop conflict-backdrop" role="presentation">
          <section
            className="conflict-dialog dialog-shell"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                deferConflict();
              }
            }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="conflict-title"
          >
            <div className="dialog-header">
              <div>
                <span className="type-label"><Icon name="health" size={16} />{t(" 编辑冲突")}</span>
                <h2 id="conflict-title">{t("发现其他设备的修改")}</h2>
              </div>
              <button
                autoFocus
                className="icon-button"
                aria-label={t("稍后处理编辑冲突")}
                onClick={deferConflict}
              ><Icon name="close" size={16} /></button>
            </div>
            <div className="dialog-body">
              <p>
                {t("“{title}”已经在其他设备更新。当前编辑框中的修改仍然保留， 请选择要继续使用的版本。", { title: conflictMemo.title })}
              </p>
            </div>
            <div className="dialog-actions conflict-actions">
              <button type="button" className="conflict-later" onClick={deferConflict}>{t("稍后处理")}</button>
              <button type="button" onClick={useServerConflict}>
                {t("采用服务端版本")}
              </button>
              <button type="button" className="primary" onClick={keepLocalConflict}>
                {t("保留我的修改")}
              </button>
            </div>
          </section>
        </div>
      )}

      {voicePanelOpen && (
        <div className="dialog-backdrop voice-backdrop" role="presentation">
          <section
            className="voice-dialog dialog-shell"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                requestVoiceClose();
              }
            }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="voice-title"
          >
            <div className="dialog-header">
              <div>
                <span className="type-label"><Icon name="audio" size={16} /> {meetingMode ? t("会议录音") : t("语音灵感")}</span>
                <h2 id="voice-title">
                  {meetingMode ? t("记录这场会议") : t("记录此刻的想法")}
                </h2>
              </div>
              <button
                autoFocus
                type="button"
                className="icon-button"
                aria-label={t("关闭语音记录")}
                ref={voiceCloseRef}
                disabled={voiceState === "saving"}
                onClick={requestVoiceClose}
              ><Icon name="close" size={16} /></button>
            </div>

            <div className="dialog-body">
              <div
                className={`voice-orb ${
                  voiceState === "recording"
                    ? "recording"
                    : voiceState === "paused" ? "paused" : ""
                }`}
              >
                <span><Icon name="audio" size={24} /></span>
                <strong>{t("{voiceSeconds} 秒", { voiceSeconds })}</strong>
                <small>
                  {voiceState === "recording"
                    ? t("正在录音")
                    : voiceState === "paused"
                      ? t("已暂停")
                    : voiceState === "ready"
                      ? t("录音已就绪")
                    : voiceState === "finalizing" ? t("正在整理文字…") : t("等待开始")}
                </small>
              </div>

              <VoiceLevelMeter
                store={voiceLevel}
                label={meetingMode ? t("我的声音") : t("输入音量")}
                ariaSubject={t("我的麦克风音量")}
              />

              {meetingMode && (
                <VoiceLevelMeter
                  store={meetingRemoteLevel}
                  label={t("对方声音")}
                  ariaSubject={t("对方声音音量")}
                  missing={meetingRemoteMissing}
                />
              )}

              <label className="voice-note-label">
                {t("转写/配套文字（可选）")}
                <textarea
                  value={voiceText}
                  onChange={(event) => setVoiceText(event.target.value)}
                  placeholder={t("录音时会尝试自动转写，也可以手动补充……")}
                  rows={4}
                  maxLength={50_000}
                  disabled={voiceState === "saving"}
                />
              </label>
              {voiceEngineNotice && (
                <p className="voice-transcription-status" role="status">
                  {voiceEngineNotice}
                </p>
              )}
              {voiceTranscriptionMessage && (
                <p className="voice-transcription-status" aria-live="polite">
                  {voiceTranscriptionMessage}
                </p>
              )}

              {(voiceState === "idle" || voiceState === "ready") && (
                <label className="voice-meeting-toggle">
                  <input
                    type="checkbox"
                    checked={meetingMode}
                    onChange={(event) => {
                      const next = event.target.checked;
                      setMeetingMode(next);
                      if (next && !supportsMeetingAudio()) {
                        setMessage(
                          t("当前浏览器不支持抓取系统音频，会议录音只能录到你的麦克风。建议改用 Chrome 或 Edge。"),
                        );
                      }
                    }}
                  />
                  <span>
                    <strong>{t("会议录音（含对方声音）")}</strong>
                    <small>
                      {supportsMeetingAudio()
                        ? t("开始时会请你共享屏幕并勾选「分享系统音频」，把会议客户端的声音一起录进来。Windows 上的 Chrome / Edge 支持最好。")
                        : t("当前浏览器不支持抓取系统音频，只能录到你的麦克风。")}
                    </small>
                  </span>
                </label>
              )}

              <p className="voice-privacy">
                {voiceUsesLocalSpeech
                  ? t("已启用本地识别，语音只在这台电脑上转成文字；无法使用时会改用浏览器识别并提示。原始录音始终只保存到你的私人资料库。")
                  : t("Android 使用设备端 SenseVoice；Web 端使用浏览器语音识别（可能由浏览器服务处理）。 原始录音始终只保存到你的私人资料库。")}
              </p>
            </div>
            <div className="dialog-actions voice-actions">
              {voiceState !== "saving" && (
                <button type="button" onClick={requestVoiceClose}>{t("取消")}</button>
              )}
              {voiceState === "idle" && (
                <button className="primary" onClick={() => void startVoiceCapture()}>
                  {meetingMode ? t("开始会议录音") : t("开始录音")}
                </button>
              )}
              {voiceState === "requesting" && <button disabled>{t("正在请求麦克风权限…")}</button>}
              {(voiceState === "recording" || voiceState === "paused") && (
                <>
                  <button
                    type="button"
                    onClick={voiceState === "recording" ? pauseVoiceCapture : resumeVoiceCapture}
                  >
                    {voiceState === "recording" ? t("暂停") : t("继续")}
                  </button>
                  <button type="button" className="primary" onClick={stopVoiceCapture}>
                    {t("结束录音")}
                  </button>
                </>
              )}
              {voiceState === "finalizing" && (
                <>
                  <button type="button" onClick={downloadVoiceCapture}>{t("下载录音")}</button>
                  <button type="button" className="primary" disabled>{t("正在整理文字…")}</button>
                </>
              )}
              {voiceState === "ready" && (
                <>
                  <button type="button" onClick={resetVoiceCapture}>{t("重新录制")}</button>
                  <button type="button" onClick={downloadVoiceCapture}>{t("下载录音")}</button>
                  <button type="button" className="primary" onClick={() => void saveVoiceCapture()}>
                    {meetingMode ? t("保存会议记录") : t("保存语音灵感")}
                  </button>
                </>
              )}
              {voiceState === "saving" && <button disabled>{t("正在保存录音…")}</button>}
            </div>
          </section>
        </div>
      )}

      {voiceDiscardConfirmOpen && (
        <div className="dialog-backdrop voice-discard-backdrop" role="presentation">
          <section
            className="voice-discard-dialog dialog-shell"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setVoiceDiscardConfirmOpen(false);
              }
            }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="voice-discard-title"
          >
            <div className="dialog-header">
              <div>
                <span className="type-label"><Icon name="health" size={16} />{t(" 放弃记录")}</span>
                <h2 id="voice-discard-title">{t("放弃这段记录？")}</h2>
              </div>
              <button type="button" autoFocus className="icon-button" aria-label={t("关闭放弃记录确认")} onClick={() => setVoiceDiscardConfirmOpen(false)}><Icon name="close" size={16} /></button>
            </div>
            <div className="dialog-body"><p>{t("录音和当前文字不会保存，确定要放弃吗？")}</p></div>
            <div className="dialog-actions voice-discard-actions">
              <button type="button" onClick={() => setVoiceDiscardConfirmOpen(false)}>
                {t("继续编辑")}
              </button>
              <button type="button" className="danger" onClick={discardVoiceCapture}>
                {t("放弃记录")}
              </button>
            </div>
          </section>
        </div>
      )}

      {bookmarkImportOpen && (
        <BookmarkImportDialog
          onClose={() => setBookmarkImportOpen(false)}
          onImported={() => {
            void loadCurrentMemos();
            void refreshMemoCounts();
          }}
        />
      )}

      {browserHistoryOpen && (
        <BrowserHistoryDialog
          onClose={() => setBrowserHistoryOpen(false)}
          onSaved={() => {
            // 历史面板只负责收藏，列表与计数交给主界面刷新。
            void loadCurrentMemos(false);
            void refreshMemoCounts();
          }}
          onOpenSaved={(memoId) => void openSavedHistoryMemo(memoId)}
          onOpenSettings={() => {
            // 关掉历史面板再进设置，避免两个弹窗叠在一起。
            setBrowserHistoryOpen(false);
            openModelSettings("data");
          }}
        />
      )}

      {healthCenterOpen && (
        <LinkHealthDialog
          onClose={() => setHealthCenterOpen(false)}
          onChanged={() => {
            void refreshHealthSummary();
            void loadCurrentMemos();
            void refreshMemoCounts();
          }}
        />
      )}

      {cloudAccountOpen && (
        <CloudAccountDialog
          onClose={() => setCloudAccountOpen(false)}
          onChanged={() => setMessage(t("云盘绑定已更新"))}
        />
      )}

      {modelSettingsOpen && (
        <ModelSettingsDialog
          initialTab={modelSettingsTab}
          themePreference={themePreference}
          onThemeChange={handleThemeChange}
          languagePreference={languagePreference}
          onLanguageChange={setLanguagePreference}
          onClose={() => setModelSettingsOpen(false)}
          accountEmail={authUser.email}
          onPasswordChanged={() => {
            lockVaultSession();
            saveVaultReminderCount(0);
            onPasswordChanged();
          }}
        />
      )}

      {ebookCollectOpen && (
        <EbookCollectDialog
          onClose={() => setEbookCollectOpen(false)}
          onChanged={() => {
            void loadCurrentMemos();
            void refreshMemoCounts();
          }}
        />
      )}

      <nav className="mobile-navigation" aria-label={t("移动端主导航")}>
        <button className={!vaultOpen && !ledgerOpen && !relayOpen && !forgetOpen && !vehicleOpen && activeType === "all" ? "active" : ""} onClick={() => switchType("all")}><Icon name="home" size={20} /><span>{t("首页")}</span></button>
        <button className={!vaultOpen && !ledgerOpen && !relayOpen && !forgetOpen && !vehicleOpen && activeType === "resource" ? "active" : ""} onClick={() => switchType("resource")}>
          <Icon name="link" size={20} />
          <span>{t("资料 @@nav")}</span>
        </button>
        <button className={!vaultOpen && !ledgerOpen && !relayOpen && !forgetOpen && !vehicleOpen && activeType === "image" ? "active" : ""} onClick={() => switchType("image")}><Icon name="image" size={20} /><span>{t("图片 @@nav")}</span></button>
        <button className="mobile-create" onClick={focusCapture}><Icon name="plus" size={20} /><span>{t("新建")}</span></button>
        <button className={!vaultOpen && !ledgerOpen && !relayOpen && !forgetOpen && !vehicleOpen && activeType === "idea" ? "active" : ""} onClick={() => switchType("idea")}><Icon name="idea" size={20} /><span>{t("灵感")}</span></button>
        <button className={!vaultOpen && !ledgerOpen && !relayOpen && !forgetOpen && !vehicleOpen && activeType === "word" ? "active" : ""} onClick={enterWordCapture}><Icon name="word" size={20} /><span>{t("单词 @@nav")}</span></button>
      </nav>
    </>
  );
}
