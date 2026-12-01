import { useEffect, useRef } from "react";

import Icon from "./Icon";
import { useI18n } from "./I18nProvider";

/**
 * 传输页收到图片后的全屏预览。复制和下载由面板现有逻辑负责（取走即删）。
 */
export default function RelayImagePreview({
  src,
  filename,
  busy,
  onCopy,
  onDownload,
  onClose,
}: {
  src: string;
  filename: string;
  busy: boolean;
  onCopy: () => void;
  onDownload: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  return (
    <div
      className="relay-preview-overlay"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="relay-preview-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="relay-preview-title"
      >
        <img className="relay-preview-image" src={src} alt={filename} />
        <p id="relay-preview-title" className="relay-preview-name">{filename}</p>
        <div className="relay-actions">
          <button type="button" className="primary" disabled={busy} onClick={onCopy}>
            <Icon name="copy" size={16} />{t(" 复制图片")}
          </button>
          <button type="button" disabled={busy} onClick={onDownload}>
            <Icon name="download" size={16} />{t(" 下载")}
          </button>
          <button type="button" ref={closeRef} onClick={onClose} aria-label={t("关闭")}>
            <Icon name="close" size={16} />{t("关闭")}
          </button>
        </div>
      </div>
    </div>
  );
}
