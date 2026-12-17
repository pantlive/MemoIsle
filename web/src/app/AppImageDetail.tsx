import { Fragment } from "react";

import BrandLogo from "../BrandLogo";
import DataMenu from "../DataMenu";
import Icon from "../Icon";
import MemoBatchToolbar from "../MemoBatchToolbar";
import MemoImageGallery from "../MemoImageGallery";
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
import { useAppView } from "./appView";

export function AppImageDetail() {
  const {
    prepareImageUpload,
    setMemos,
    setMessage,
    editorBody,
    editorTitle,
    handleDownloadImage,
    handleImageOcrTagClick,
    handleMoveToTrash,
    handleRecognizeImageOcr,
    handleReplaceImage,
    handleUpdate,
    handleViewOriginal,
    imageFullUrl,
    imagePreviewBusy,
    imagePreviewFailed,
    imagePreviewUrl,
    imageReplaceInputRef,
    ocrBusy,
    ocrError,
    replaceImageBusy,
    resourceCategories,
    saveState,
    selectedMemo,
    setEditorBody,
    setEditorTitle,
    setImageFullUrl,
    setImagePreviewFailed,
    setSelectedId,
    t,
    updateResourceOrganization,
    updatingResourceId
  } = useAppView();

  return (
    <>
      {selectedMemo && selectedMemo.type === "image" && (
        <aside className="editor-panel image-detail-panel" aria-label={t("图片详情")}>
          <div className="editor-header">
            <div>
              <span className="type-label"><Icon name="image" size={16} />{t(" 图片")}</span>
              <h2>{t("图片详情")}</h2>
            </div>
            <button
              className="icon-button"
              aria-label={t("关闭图片详情")}
              onClick={() => setSelectedId(null)}
            ><Icon name="close" size={16} /></button>
          </div>
          <div className="image-detail-preview">
            {selectedMemo.image_mime_type ? (
              (imagePreviewUrl || imageFullUrl) && !imagePreviewFailed ? (
                <img
                  src={imageFullUrl || imagePreviewUrl}
                  alt={selectedMemo.title}
                  onError={() => {
                    if (imageFullUrl) {
                      setImageFullUrl("");
                      return;
                    }
                    setImagePreviewFailed(true);
                  }}
                />
              ) : (
                <div className="image-preview-loading">
                  {imagePreviewBusy
                    ? t("正在读取图片……")
                    : imagePreviewFailed
                      ? t("图片读取失败，可尝试查看原图或替换图片。")
                      : t("暂时无法显示图片")}
                </div>
              )
            ) : (
              <div className="image-preview-empty">
                <span>{t("这张图片还没有上传文件。")}</span>
                <button
                  type="button"
                  onClick={() => imageReplaceInputRef.current?.click()}
                  disabled={replaceImageBusy}
                >
                  {replaceImageBusy ? t("上传中…") : t("上传图片")}
                </button>
              </div>
            )}
          </div>
          {selectedMemo.image_mime_type && (
            <MemoImageGallery
              memo={selectedMemo}
              prepareImage={prepareImageUpload}
              onUpdated={(updated) => setMemos((current) =>
                current.map((memo) => (memo.id === updated.id ? updated : memo)))}
              onMessage={setMessage}
            />
          )}
          <ResourceClassificationInsight memo={selectedMemo} />
          <div className="image-detail-toolbar">
            <label>{t("图片分类")}<select aria-label={t("图片分类")} value={selectedMemo.resource_category || ""}
              disabled={updatingResourceId === selectedMemo.id || replaceImageBusy}
              onChange={(event) => void updateResourceOrganization(selectedMemo, { resource_categories: event.target.value ? [event.target.value] : [] })}>
              <option value="">{t("未分类")}</option>{resourceCategories.filter((item) => item.is_active).map((item) => <option key={item.code} value={item.code}>{item.path || item.name}</option>)}
              {selectedMemo.resource_category && !resourceCategories.some((item) => item.code === selectedMemo.resource_category && item.is_active) &&
                <option value={selectedMemo.resource_category} disabled>{selectedMemo.resource_category_label || selectedMemo.resource_category}{t("（已停用）")}</option>}
            </select></label>
            <span className="image-detail-meta">{imageInfoLabel(selectedMemo)}</span>
            {selectedMemo.image_mime_type && (
              <span className="image-detail-actions">
                <button
                  type="button"
                  onClick={() => void handleViewOriginal(selectedMemo)}
                  disabled={imagePreviewBusy}
                >
                  {t("查看原图")}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadImage(selectedMemo)}
                  disabled={imagePreviewBusy}
                >
                  {t("下载")}
                </button>
              </span>
            )}
          </div>
          <div className="image-ocr-section">
            <div className="image-ocr-header">
              <span className="image-ocr-title">{t("图片文字识别")}</span>
              <span
                className={`image-ocr-status ${selectedMemo.image_ocr_status}`}
              >
                {IMAGE_OCR_STATUS_LABELS[selectedMemo.image_ocr_status] ?? t("未识别")}
              </span>
            </div>
            {selectedMemo.image_ocr_status === "ready" && (
              <p className="image-ocr-meta">
                {[
                  imageOcrSourceLabel(selectedMemo.image_ocr_source),
                  selectedMemo.image_ocr_updated_at
                    ? t("更新于 {value}", { value: timeFormatter().format(new Date(selectedMemo.image_ocr_updated_at)) })
                    : "",
                ]
                  .filter((part) => part.length > 0)
                  .join(" · ") || t("识别完成")}
              </p>
            )}
            {(selectedMemo.image_ocr_status === "failed" ||
              selectedMemo.image_ocr_status === "disabled") &&
              selectedMemo.image_ocr_error && (
                <p className="image-ocr-error" role="alert">
                  {selectedMemo.image_ocr_error}
                </p>
              )}
            {selectedMemo.image_ocr_status === "disabled" &&
              !selectedMemo.image_ocr_error && (
                <p className="image-ocr-error" role="status">
                  {t("服务端未启用图片文字识别")}
                </p>
              )}
            {selectedMemo.image_ocr_status === "ready" &&
              (selectedMemo.image_ocr_text?.trim() ? (
                <pre className="image-ocr-text">
                  {selectedMemo.image_ocr_text}
                </pre>
              ) : (
                <p className="image-ocr-empty">{t("没有识别到文字")}</p>
              ))}
            {(selectedMemo.image_auto_tags ?? []).length > 0 && (
              <div className="image-ocr-tags">
                {(selectedMemo.image_auto_tags ?? []).map((tag) => (
                  <button
                    type="button"
                    key={tag}
                    className="image-ocr-tag"
                    title={t("搜索标签「{tag}」", { tag })}
                    onClick={() => handleImageOcrTagClick(tag)}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            )}
            <div className="image-ocr-actions">
              <button
                type="button"
                onClick={() => void handleRecognizeImageOcr()}
                disabled={
                  ocrBusy ||
                  !selectedMemo.image_mime_type ||
                  selectedMemo.image_ocr_status === "pending" ||
                  selectedMemo.image_ocr_status === "processing"
                }
              >
                {ocrBusy
                  ? t("识别中…")
                  : selectedMemo.image_ocr_status === "none"
                    ? t("识别文字")
                    : t("重新识别")}
              </button>
              {ocrError && (
                <span className="image-ocr-error" role="alert">
                  {ocrError}
                </span>
              )}
            </div>
          </div>
          <form onSubmit={handleUpdate}>
            <label>{t("标题")}
              <input
                value={editorTitle}
                onChange={(event) => setEditorTitle(event.target.value)}
                maxLength={200}
                placeholder={t("给这张图片起个名字")}
              />
            </label>
            <label>{t("备注")}
              <textarea
                value={editorBody}
                onChange={(event) => setEditorBody(event.target.value)}
                rows={6}
                maxLength={50_000}
                placeholder={t("记下这张图片的来历或想法（可留空）")}
              />
            </label>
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
              <button
                type="button"
                disabled={replaceImageBusy || saveState === "saving"}
                onClick={() => imageReplaceInputRef.current?.click()}
              >
                {replaceImageBusy ? t("替换中…") : t("替换图片")}
              </button>
              <button type="submit" disabled={saveState === "saving" || !editorTitle.trim()}>
                {t("保存修改")}
              </button>
            </div>
            <input
              ref={imageReplaceInputRef}
              className="sr-only"
              type="file"
              accept="image/*"
              aria-label={t("替换图片文件")}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) {
                  void handleReplaceImage(file);
                }
              }}
            />
          </form>
        </aside>
      )}
    </>
  );
}
