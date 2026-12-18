import { useState, type ClipboardEvent, type KeyboardEvent } from "react";

import { useI18n } from "./I18nProvider";
import { MAX_TAGS, mergeTags, parseTagInput } from "./resourceTags";

// 输入框内按这些键会把当前文字转成关键词。
// 建议词最多显示这么多个，避免占满表单。
const MAX_SUGGESTIONS = 12;
const COMMIT_KEYS = new Set(["Enter", ",", "，", "、", " "]);

export default function TagInput({
  value,
  onChange,
  suggestions = [],
  suggestionLabel,
  placeholder,
  disabled = false,
  className = "",
  autoFocus = false,
}: {
  value: string[];
  onChange: (tags: string[]) => void;
  suggestions?: string[];
  /** 建议词区域前的小标题，例如「最近用过」。 */
  suggestionLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  autoFocus?: boolean;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  const full = value.length >= MAX_TAGS;
  const pendingSuggestions = mergeTags([], suggestions).filter((tag) => !value.includes(tag))
    .slice(0, MAX_SUGGESTIONS);

  const commit = (text: string) => {
    const incoming = parseTagInput(text);
    setDraft("");
    if (incoming.length > 0) onChange(mergeTags(value, incoming));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // 中文输入法组字期间的回车/空格是在选字，不能提交。
    if (event.nativeEvent.isComposing || event.key === "Process") return;
    if (COMMIT_KEYS.has(event.key)) {
      // 回车不能触发外层表单提交。
      if (event.key === "Enter" || draft.trim()) event.preventDefault();
      if (event.key === "Enter" && !draft.trim()) return;
      if (draft.trim()) commit(draft);
      return;
    }
    if (event.key === "Backspace" && !draft && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData("text");
    if (!/[,，、\s]/.test(text.trim())) return;
    event.preventDefault();
    commit(`${draft} ${text}`);
  };

  return (
    <div className={`tag-input ${className}`.trim()}>
      <div className="tag-input-box">
        {value.map((tag) => (
          <span className="tag-input-chip" key={tag}>
            #{tag}
            <button
              type="button"
              aria-label={t("删除关键词「{tag}」", { tag })}
              onClick={() => onChange(value.filter((item) => item !== tag))}
              disabled={disabled}
            >
              ×
            </button>
          </span>
        ))}
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onBlur={() => commit(draft)}
          placeholder={value.length === 0 ? placeholder : undefined}
          aria-label={t("关键词")}
          disabled={disabled || full}
          maxLength={50}
          autoFocus={autoFocus}
        />
      </div>
      {full && <small>{t("最多 {MAX_TAGS} 个。", { MAX_TAGS })}</small>}
      {!full && pendingSuggestions.length > 0 && (
        <div className="tag-input-suggestions">
          {suggestionLabel && <span className="tag-input-suggestions-label">{suggestionLabel}</span>}
          {pendingSuggestions.map((tag) => (
            <button
              type="button"
              key={tag}
              className="tag-input-suggestion"
              onClick={() => onChange(mergeTags(value, [tag]))}
              disabled={disabled}
            >
              +{tag}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
