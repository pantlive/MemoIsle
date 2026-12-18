import { useEffect, useRef, useState, type FormEvent } from "react";

import "./styles/resource-preview.css";

import Icon from "./Icon";
import ResourceClassificationInsight from "./ResourceClassificationInsight";
import type { Memo, MemoType } from "./types";
import { normalizeWebUrl, sourceHost } from "./webUrl";
import { useI18n } from "./I18nProvider";
import { dateTimeFormat } from "./i18n";
import TagInput from "./TagInput";
const openedFormatter = (): Intl.DateTimeFormat => dateTimeFormat({
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export type ResourceEditChanges = {
  title: string;
  body: string;
  source_url: string;
  tags: string[];
};

function resourceNote(memo: Memo): string {
  return memo.body === memo.source_url ? "" : memo.body;
}

function hasClassificationDetail(memo: Memo): boolean {
  return Boolean(
    memo.resource_ai_confirmation
    || (memo.resource_ai_assessment && memo.resource_category_source !== "manual"),
  );
}

export default function ResourcePreviewDialog({
  memo,
  categoryLabels,
  busy,
  typeChanging,
  onClose,
  onSave,
  onCopyLink,
  onArchive,
  onTrash,
  onChangeType,
  onTagSearch,
  onOpenSource,
  onQuickAccessHiddenChange,
  recentTags = [],
  initialEditing = false,
}: {
  memo: Memo;
  categoryLabels: string[];
  busy: boolean;
  typeChanging: boolean;
  onClose: () => void;
  // 返回错误文案；保存成功返回 null。
  onSave: (changes: ResourceEditChanges) => Promise<string | null>;
  onCopyLink: () => void;
  onArchive: () => void;
  onTrash: () => void;
  onChangeType: (type: MemoType) => void;
  onTagSearch: (tag: string) => void;
  // 每次打开原网页都要回报，用于快速访问计数。
  onOpenSource: () => void;
  onQuickAccessHiddenChange: (hidden: boolean) => void;
  // 从列表按 E 打开时直接进入编辑。
  /** 最近保存的网页资料用过的关键词，排在自动关键词之后。 */
  recentTags?: string[];
  initialEditing?: boolean;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [note, setNote] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  // 不进入整张编辑表单，只在详情里增删关键词。
  const [quickTagging, setQuickTagging] = useState(false);
  const [quickTags, setQuickTags] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const savedNote = resourceNote(memo);
  const tagSuggestions = [...memo.resource_auto_tags, ...recentTags];

  const startEditing = () => {
    setTitle(memo.title);
    setUrl(memo.source_url ?? "");
    setNote(resourceNote(memo));
    setTags(memo.tags);
    setQuickTagging(false);
    setError("");
    setEditing(true);
  };
  const startEditingRef = useRef(startEditing);
  startEditingRef.current = startEditing;

  useEffect(() => {
    if (initialEditing) {
      startEditingRef.current();
    } else {
      setEditing(false);
      setQuickTagging(false);
      setError("");
    }
  }, [memo.id, initialEditing]);

  useEffect(() => {
    // 不在编辑时把焦点放在弹窗上，避免键盘事件继续落在背后的列表行上。
    if (editing) titleRef.current?.focus();
    else dialogRef.current?.focus();
  }, [editing]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (saving) return;
      if (event.key === "Escape") {
        if (editing) {
          setEditing(false);
          setError("");
        } else {
          onClose();
        }
        return;
      }
      const target = event.target as HTMLElement | null;
      const typing = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA"
        || target?.tagName === "SELECT" || target?.isContentEditable;
      if (editing || typing || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "e" && !busy) {
        event.preventDefault();
        startEditingRef.current();
      } else if (key === "o" && memo.source_url) {
        event.preventDefault();
        window.open(memo.source_url, "_blank", "noopener,noreferrer");
        onOpenSource();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [editing, saving, busy, memo.source_url, onClose, onOpenSource]);

  const startQuickTagging = () => {
    setQuickTags(memo.tags);
    setError("");
    setQuickTagging(true);
  };

  // 只改关键词：标题、正文、网址按原值传回，网址不变就不会重新分类。
  const saveQuickTags = async () => {
    setSaving(true);
    setError("");
    const failure = await onSave({
      title: memo.title,
      body: memo.body,
      source_url: memo.source_url ?? "",
      tags: quickTags,
    });
    setSaving(false);
    if (failure) {
      setError(failure);
    } else {
      setQuickTagging(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const sourceUrl = normalizeWebUrl(url);
    if (!sourceUrl) {
      setError(t("请输入有效的网址，例如 https://example.com/article。"));
      return;
    }
    const cleanedNote = note.trim();
    setSaving(true);
    setError("");
    const failure = await onSave({
      title: title.trim() || sourceHost(sourceUrl),
      // 没有备注时正文沿用网址，与新建网页资料的约定一致。
      body: cleanedNote || sourceUrl,
      source_url: sourceUrl,
      tags,
    });
    setSaving(false);
    if (failure) {
      setError(failure);
    } else {
      setEditing(false);
    }
  };

  return (
    <div className="dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="resource-preview-dialog dialog-shell"
        role="dialog"
        aria-modal="true"
        aria-labelledby="resource-preview-title"
      >
        <div className="dialog-header">
          <div>
            <span className="type-label"><Icon name="link" size={16} />{t(" 网页资料")}</span>
            <h2 id="resource-preview-title">{editing ? t("编辑网页资料") : memo.title}</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label={t("关闭网页资料预览")}
            onClick={onClose}
            disabled={saving}
          >
            <Icon name="close" size={16} />
          </button>
        </div>

        {editing ? (
          <form className="resource-edit-form" onSubmit={(event) => void handleSubmit(event)}>
            <div className="dialog-body">
            <label>
              {t("标题")}
              <input
                ref={titleRef}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={t("留空时使用站点名")}
                maxLength={200}
              />
            </label>
            <label>
              {t("网址")}
              <input
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                inputMode="url"
                autoCapitalize="none"
                maxLength={2_048}
                required
              />
              {normalizeWebUrl(url) !== memo.source_url && normalizeWebUrl(url) && (
                <small>{t("修改网址后会重新读取网页信息并重新分类。")}</small>
              )}
            </label>
            <label>
              {t("备注")}
              <textarea
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={4}
                maxLength={50_000}
              />
            </label>
            <div className="resource-edit-tags">
              <span>{t("关键词")}</span>
              <TagInput
                value={tags}
                onChange={setTags}
                suggestions={tagSuggestions}
                placeholder={t("输入后按回车添加，例如：React")}
                disabled={saving}
              />
            </div>
            </div>
            <div className="dialog-actions resource-preview-actions">
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  setEditing(false);
                  setError("");
                }}
                disabled={saving}
              >
                {t("取消")}
              </button>
              <button type="submit" className="primary" disabled={saving}>
                {saving ? t("保存中…") : t("保存")}
              </button>
            </div>
            {error && <div className="dialog-error" role="alert">{error}</div>}
          </form>
        ) : (
          <>
            <div className="dialog-body">
            <div className="resource-preview-content">
              {memo.resource_ai_summary && (
                <p className="resource-ai-summary">
                  <span>{t("用途")}</span>
                  {memo.resource_ai_summary}
                </p>
              )}
              {memo.resource_description && <p>{memo.resource_description}</p>}
              {savedNote && (
                <div className="resource-preview-note">
                  <span>{t("个人备注")}</span>
                  <p>{savedNote}</p>
                </div>
              )}
              {quickTagging ? (
                <div className="resource-quick-tags">
                  <TagInput
                    value={quickTags}
                    onChange={setQuickTags}
                    suggestions={tagSuggestions}
                    placeholder={t("输入后按回车添加，例如：React")}
                    disabled={saving}
                    autoFocus
                  />
                  <div className="resource-quick-tags-actions">
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => {
                        setQuickTagging(false);
                        setError("");
                      }}
                      disabled={saving}
                    >
                      {t("取消")}
                    </button>
                    <button
                      type="button"
                      className="primary"
                      onClick={() => void saveQuickTags()}
                      disabled={saving}
                    >
                      {saving ? t("保存中…") : t("保存")}
                    </button>
                  </div>
                  {error && <div className="dialog-error" role="alert">{error}</div>}
                </div>
              ) : (
                <div className="resource-user-tags" aria-label={t("我的标签")}>
                  {memo.tags.map((tag) => (
                    <button
                      type="button"
                      key={tag}
                      className="resource-user-tag"
                      title={t("在网页资料中搜索「{tag}」", { tag })}
                      onClick={() => onTagSearch(tag)}
                    >
                      #{tag}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="resource-user-tag resource-add-tag"
                    onClick={startQuickTagging}
                    disabled={busy}
                  >
                    {memo.tags.length > 0 ? t("编辑关键词") : t("+ 关键词")}
                  </button>
                </div>
              )}
              <p className="resource-preview-categories">
                {t("分类：")}{categoryLabels.length > 0 ? categoryLabels.join(" · ") : t("分类中")}
              </p>
              <a
                className="resource-preview-url"
                href={memo.source_url ?? undefined}
                target="_blank"
                rel="noreferrer"
                onClick={() => memo.source_url && onOpenSource()}
                onAuxClick={(event) => event.button === 1 && memo.source_url && onOpenSource()}
              >
                {memo.source_url || t("暂无来源网址")}
              </a>
              <span className="resource-preview-meta">
                {memo.resource_site_name || sourceHost(memo.source_url)}
                {memo.resource_open_count > 0 && t(" · 已打开 {resource_open_count} 次", { resource_open_count: memo.resource_open_count })}
                {memo.resource_last_opened_at && t(" · 最近 {value}", { value: openedFormatter().format(new Date(memo.resource_last_opened_at)) })}
                {memo.link_health_status !== "unchecked" && t(" · 巡检：{link_health_status}", { link_health_status: memo.link_health_status })}
              </span>
              {(memo.resource_open_count > 0 || memo.resource_quick_access_hidden) && (
                <p className="resource-preview-quick-access">
                  {memo.resource_quick_access_hidden
                    ? t("已从快速访问移除。")
                    : t("会按打开次数出现在快速访问。")}
                  <button
                    type="button"
                    onClick={() => onQuickAccessHiddenChange(!memo.resource_quick_access_hidden)}
                  >
                    {memo.resource_quick_access_hidden ? t("重新显示") : t("从快速访问移除")}
                  </button>
                </p>
              )}
              {hasClassificationDetail(memo) && (
                <details className="resource-preview-insight">
                  <summary>{t("分类依据")}</summary>
                  <ResourceClassificationInsight memo={memo} />
                </details>
              )}
              <label className="resource-preview-type">
                {t("转换为")}
                <select
                  value={memo.type}
                  disabled={typeChanging}
                  onChange={(event) => onChangeType(event.target.value as MemoType)}
                >
                  <option value="resource">{t("网页资料")}</option>
                  <option value="idea">{t("灵感")}</option>
                  <option value="word">{t("英语单词")}</option>
                </select>
              </label>
            </div>
            </div>
            <div className="dialog-actions resource-preview-actions">
              <button type="button" className="ghost" onClick={startEditing} disabled={busy}>{t("编辑")}</button>
              <details className="resource-preview-more">
                <summary aria-label={t("更多操作")}>
                  <Icon name="more" size={16} />
                </summary>
                <div
                  className="resource-preview-more-menu"
                  onClick={(event) => event.currentTarget.closest("details")?.removeAttribute("open")}
                >
                  <button type="button" onClick={onCopyLink} disabled={!memo.source_url}>{t("复制链接")}</button>
                  <button type="button" onClick={onArchive} disabled={busy}>
                    {busy ? t("处理中…") : t("归档")}
                  </button>
                </div>
              </details>
              <button type="button" className="danger-button" onClick={onTrash}>{t("回收站")}</button>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  if (memo.source_url) {
                    window.open(memo.source_url, "_blank", "noopener,noreferrer");
                    onOpenSource();
                  }
                }}
                disabled={!memo.source_url}
              >
                {t("打开原网页")}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
