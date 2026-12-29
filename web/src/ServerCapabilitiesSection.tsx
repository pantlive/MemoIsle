import { useEffect, useMemo, useState } from "react";

import { getServerCapabilities } from "./api";
import { isBrowserSpeechRecognitionSupported } from "./browserSpeechRecognition";
import { msg, t } from "./i18n";
import { readLocalSpeechEnabled } from "./localSpeech/preference";
import { describeError } from "./memoListHelpers";
import type {
  ServerCapability,
  ServerCapabilityKey,
  ServerCapabilityStatus,
} from "./types";

const CAPABILITY_LABELS = {
  image_ocr: msg("图片文字识别"),
  speech_transcription: msg("语音转写"),
  tts: msg("服务端语音合成"),
  meeting_summary: msg("会议纪要"),
  resource_summary: msg("网页摘要"),
} satisfies Record<ServerCapabilityKey, string>;

const STATUS_LABELS = {
  available: msg("可用"),
  disabled: msg("未启用"),
  unavailable: msg("不可用"),
  not_implemented: msg("暂未支持"),
} satisfies Record<ServerCapabilityStatus, string>;

/** 设置里的「服务端功能」区块：列出各项功能状态，并说明缺少的配置。 */
export default function ServerCapabilitiesSection() {
  const [items, setItems] = useState<ServerCapability[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);
  const browserTranscription = useMemo(
    () => isBrowserSpeechRecognitionSupported(),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getServerCapabilities()
      .then((result) => {
        if (!cancelled) setItems(result);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(describeError(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  return (
    <section
      className="settings-section server-capabilities"
      aria-labelledby="settings-server-capabilities-title"
    >
      <div className="settings-section-heading">
        <div>
          <h3 id="settings-server-capabilities-title">{t("服务端功能")}</h3>
          <p>{t("当前服务端未启用或暂未支持的功能会在这里说明原因。")}</p>
        </div>
      </div>
      {loading && !items && (
        <p className="server-capabilities-hint">{t("正在读取服务端功能…")}</p>
      )}
      {error && (
        <div className="server-capabilities-error" role="alert">
          <span>{t("服务端功能读取失败：{reason}", { reason: error })}</span>
          <button
            type="button"
            className="secondary-button"
            disabled={loading}
            onClick={() => setReloadToken((value) => value + 1)}
          >
            {t("重试")}
          </button>
        </div>
      )}
      {items && (
        <ul className="server-capabilities-list">
          {items.map((item) => {
            const label = CAPABILITY_LABELS[item.key];
            const statusLabel = STATUS_LABELS[item.status];
            return (
              <li key={item.key} className="server-capability">
                <div className="server-capability-header">
                  <span className="server-capability-name">
                    {label ? t(label) : item.key}
                  </span>
                  <span className={`server-capability-badge ${item.status}`}>
                    {statusLabel ? t(statusLabel) : item.status}
                  </span>
                </div>
                {item.reason && (
                  <p className="server-capability-reason">{item.reason}</p>
                )}
                {item.key === "speech_transcription" && (
                  <p className="server-capability-browser">
                    {readLocalSpeechEnabled()
                      ? t("已启用本地识别，录音时优先在本机转写。")
                      : browserTranscription
                      ? t("当前浏览器支持自动转写，录音时会在本机识别。")
                      : t("当前浏览器也不支持自动转写，录音后需手动填写文字。")}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
