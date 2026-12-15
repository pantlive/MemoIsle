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
  greetingForHour,
  headingDateFormatter,
  navigation,
  timeFormatter,
  viewCopy,
} from "../workspaceViews";
import type { MemoType } from "../types";
import { useAppView } from "./appView";

export function AppMemoEditor() {
  const {
    audioDownloadBusy,
    audioUrl,
    editorBody,
    editorExample,
    editorPhonetic,
    editorTitle,
    handleArchiveInboxItem,
    handleChangeMemoType,
    handleDownloadAudio,
    handleMoveToTrash,
    handleOrganizeInboxItem,
    handleReview,
    handleUpdate,
    reviewing,
    saveState,
    selectedCopy,
    selectedMemo,
    setEditorBody,
    setEditorExample,
    setEditorPhonetic,
    setEditorTitle,
    setSelectedId,
    setShowWordAnswer,
    showWordAnswer,
    t,
    typeChangingId
  } = useAppView();

  return (
    <>
      {selectedMemo && selectedMemo.type !== "resource" && selectedMemo.type !== "image" && (
        <aside className="editor-panel" aria-label={t("编辑{itemLabel}", { itemLabel: selectedCopy.itemLabel })}>
          <div className="editor-header">
            <div>
              <span className="type-label">
                <Icon name={selectedCopy.icon} size={16} /> {selectedCopy.itemLabel}
              </span>
              <h2>
                {selectedMemo.type === "word" ? t("学习单词") : t("继续整理")}
              </h2>
            </div>
            <button className="icon-button" aria-label={t("关闭编辑")} onClick={() => setSelectedId(null)}><Icon name="close" size={16} /></button>
          </div>
          {selectedMemo.audio_mime_type && (
            <div className="audio-player-card">
              <div className="audio-player-heading">
                <div>
                  <strong>
                    {isMeetingRecording(selectedMemo) ? t("会议录音") : t("原始录音")}
                  </strong>
                  <span>
                    {selectedMemo.audio_duration_ms
                      ? t("{value} 秒", { value: Math.round(selectedMemo.audio_duration_ms / 1_000) })
                      : t("语音记录")}
                  </span>
                </div>
                <button
                  type="button"
                  className="audio-download-button"
                  onClick={() => void handleDownloadAudio(selectedMemo)}
                  disabled={audioDownloadBusy}
                >
                  <Icon name="download" size={14} />
                  {audioDownloadBusy ? t("下载中…") : t("下载录音")}
                </button>
              </div>
              <audio controls preload="metadata" src={audioUrl || undefined} />
            </div>
          )}
          {selectedMemo.transcript && (
            <details className="meeting-transcript-card">
              <summary>{t("会议转写（我 / 对方）")}</summary>
              <pre>{selectedMemo.transcript}</pre>
            </details>
          )}
          <form onSubmit={handleUpdate}>
            <label>
              {t("内容类型")}
              <select
                value={selectedMemo.type}
                disabled={typeChangingId === selectedMemo.id || saveState === "saving"}
                onChange={(event) =>
                  void handleChangeMemoType(
                    selectedMemo,
                    event.target.value as MemoType,
                  )
                }
              >
                <option value="idea">{t("灵感")}</option>
                <option value="word">{t("英语单词")}</option>
                <option value="resource" disabled={!selectedMemo.source_url}>
                  {t("网页资料")}{selectedMemo.source_url ? "" : t("（需要网址）")}
                </option>
              </select>
            </label>
            <label>{selectedMemo.type === "word" ? t("单词或短语") : t("标题")}
              <input value={editorTitle} onChange={(event) => setEditorTitle(event.target.value)} maxLength={200} />
            </label>
            {selectedMemo.type === "word" && (
              <>
                <p className="review-schedule">
                  {t("上次复习 ")}{selectedMemo.last_review_at
                    ? timeFormatter().format(new Date(selectedMemo.last_review_at))
                    : t("尚未复习")}
                  {" · "}{t("下次 ")}{selectedMemo.next_review_at
                    ? timeFormatter().format(new Date(selectedMemo.next_review_at))
                    : t("待安排")}
                </p>
                <label>{t("音标（点右侧播放）")}
                  <div className="word-phonetic-play-row">
                    <input
                      value={editorPhonetic}
                      onChange={(event) => setEditorPhonetic(event.target.value)}
                      maxLength={120}
                      placeholder={t("音标（可选）")}
                    />
                    <WordPronunciation
                      lemma={editorTitle || selectedMemo.title}
                      usAudioUrl={selectedMemo.word_us_audio_url}
                      ukAudioUrl={selectedMemo.word_uk_audio_url}
                    />
                  </div>
                </label>
              </>
            )}
            {selectedMemo.type === "word" && !showWordAnswer ? (
              <div className="word-answer-hidden">
                <span>Aa</span>
                <p>{t("先回想释义和例句，再显示答案。")}</p>
                <button type="button" onClick={() => setShowWordAnswer(true)}>
                  {t("显示释义与例句")}
                </button>
              </div>
            ) : (
              <>
            <label>
              {selectedMemo.type === "word" ? t("释义") : t("内容")}
              <textarea
                value={editorBody}
                onChange={(event) => setEditorBody(event.target.value)}
                rows={12}
                maxLength={50_000}
              />
            </label>
                {selectedMemo.type === "idea" && (
                  <SpeechPronunciation text={editorBody} label={t("播放内容")} />
                )}
                {selectedMemo.type === "word" && (
                  <label>{t("例句或上下文")}
                    <textarea
                      value={editorExample}
                      onChange={(event) => setEditorExample(event.target.value)}
                      rows={4}
                      maxLength={5_000}
                    />
                  </label>
                )}
                {selectedMemo.type === "word" && (
                  <SpeechPronunciation text={editorExample} label={t("播放例句")} />
                )}
                {selectedMemo.type === "word" && (
                  <div className="review-panel">
                    <div>
                      <strong>{t("这次记得怎么样？")}</strong>
                      <span>{t("熟悉度 {familiarity}/5", { familiarity: selectedMemo.familiarity })}</span>
                    </div>
                    <div className="review-actions">
                      <button type="button" disabled={reviewing} onClick={() => void handleReview("forgot")}>{t("忘记")}</button>
                      <button type="button" disabled={reviewing} onClick={() => void handleReview("fuzzy")}>{t("模糊")}</button>
                      <button type="button" disabled={reviewing} onClick={() => void handleReview("remembered")}>{t("记得")}</button>
                    </div>
                  </div>
                )}
              </>
            )}
            <div className="editor-meta">
              <span>{t("服务端版本 {version}", { version: selectedMemo.version })}</span>
              <span>{t("更新于 {value}", { value: timeFormatter().format(new Date(selectedMemo.updated_at)) })}</span>
            </div>
            <div className="editor-actions">
              <span className={`save-state ${saveState}`}>
                {saveState === "saving" && t("正在保存…")}
                {saveState === "saved" && t("已保存")}
                {saveState === "error" && t("保存失败")}
              </span>
              <button
                type="button"
                className="danger"
                disabled={saveState === "saving"}
                onClick={() => void handleMoveToTrash(selectedMemo)}
              >
                {t("移入回收站")}
              </button>
              {selectedMemo.status === "inbox" && (
                <>
                  <button
                    type="button"
                    disabled={saveState === "saving"}
                    onClick={() => void handleArchiveInboxItem(selectedMemo)}
                  >
                    {t("归档")}
                  </button>
                  <button
                    type="button"
                    disabled={
                      saveState === "saving" ||
                      (selectedMemo.type === "idea" && !editorBody.trim())
                    }
                    onClick={() => void handleOrganizeInboxItem(selectedMemo)}
                  >
                    {t("整理完成")}
                  </button>
                </>
              )}
              <button
                type="submit"
                disabled={
                  saveState === "saving" || !editorTitle.trim() ||
                  (selectedMemo.type === "idea"
                    ? !editorBody.trim()
                    : false)
                }
              >{t("保存修改")}</button>
            </div>
          </form>
        </aside>
      )}
    </>
  );
}
