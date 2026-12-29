import { useEffect, useState } from "react";

import { useI18n } from "./I18nProvider";
import {
  cancelLocalSpeechDownload,
  resetLocalSpeechDownload,
  startLocalSpeechDownload,
  useLocalSpeechDownload,
} from "./localSpeech/assetDownload";
import {
  deleteLocalSpeechAssets,
  hasLocalSpeechAssets,
  isLocalSpeechSupported,
  LOCAL_SPEECH_TOTAL_BYTES,
} from "./localSpeech/assets";
import { readLocalSpeechEnabled, saveLocalSpeechEnabled } from "./localSpeech/preference";

function megabytes(bytes: number): string {
  return (bytes / 1_000_000).toFixed(0);
}

/** 设置「通用」页里的本地识别：下载、启用和删除模型。打开设置不会触发下载。 */
export default function LocalSpeechSection() {
  const { t } = useI18n();
  const [supported] = useState(isLocalSpeechSupported);
  const [enabled, setEnabled] = useState(readLocalSpeechEnabled);
  /** null 表示还在检查。 */
  const [downloaded, setDownloaded] = useState<boolean | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState("");
  const download = useLocalSpeechDownload();
  const downloading = download.status === "downloading";

  // 首次打开和每次下载结束后都以缓存的实际内容为准。
  useEffect(() => {
    if (!supported || downloading) {
      return;
    }
    let cancelled = false;
    hasLocalSpeechAssets()
      .catch(() => false)
      .then((found) => {
        if (!cancelled) {
          setDownloaded(found);
          setEnabled(readLocalSpeechEnabled());
        }
      });
    return () => { cancelled = true; };
  }, [supported, downloading]);

  function toggle(next: boolean): void {
    resetLocalSpeechDownload();
    const saved = saveLocalSpeechEnabled(next);
    setEnabled(saved);
    setMessage(saved === next ? "" : t("浏览器禁止保存设置，无法启用本地识别。"));
  }

  async function remove(): Promise<void> {
    setDeleting(true);
    setMessage("");
    try {
      await deleteLocalSpeechAssets();
      resetLocalSpeechDownload();
      setEnabled(saveLocalSpeechEnabled(false));
      setDownloaded(false);
      setMessage(t("本机模型已删除。"));
    } catch {
      setMessage(t("删除失败，请重试。"));
    } finally {
      setDeleting(false);
    }
  }

  function start(): void {
    setMessage("");
    void startLocalSpeechDownload();
  }

  const total = megabytes(LOCAL_SPEECH_TOTAL_BYTES);
  let status = message;
  if (!status && download.status === "error") {
    status = download.code === "network"
      ? t("下载失败，请检查网络后重试。已下载完的文件不会重复下载。")
      : download.code === "checksum"
        ? t("下载的文件校验未通过，没有保存。请稍后重试。")
        : t("无法保存模型，请检查浏览器的存储空间后重试。");
  } else if (!status && download.status === "done") {
    status = download.enabled
      ? t("模型已下载，本地识别已启用。")
      : t("浏览器禁止保存设置，无法启用本地识别。");
  } else if (!status && enabled && downloaded === false && !downloading) {
    status = t("模型文件已被浏览器清理，录音时会改用浏览器识别。请重新下载。");
  }

  return (
    <section className="settings-section" aria-labelledby="settings-local-speech-title">
      <div className="settings-section-heading">
        <div>
          <h3 id="settings-local-speech-title">{t("本地识别（中文）")}</h3>
          <p>{t("录音时在这台电脑上转成文字，不把语音交给浏览器厂商；会议录音也能转写对方的话。支持中文和夹杂的英文，电脑较慢时出字会延迟。")}</p>
          <p>
            {t("首次启用需下载约 {size} MB，文件只存在当前浏览器。", { size: total })}
            {" "}
            <a href="https://github.com/dkaraush/tinyasr" target="_blank" rel="noreferrer">
              {t("识别程序和模型来自 {name}，采用 GPL-3.0 许可证。", { name: "tinyasr" })}
            </a>
          </p>
        </div>
      </div>
      {!supported && (
        <p className="model-settings-message">
          {t("当前浏览器无法运行本地识别，请用 HTTPS 地址打开，或换用新版 Chrome / Edge。")}
        </p>
      )}
      {supported && downloaded === null && !downloading && (
        <p className="model-settings-message">{t("正在检查本机模型…")}</p>
      )}
      {downloading && (
        <div className="local-speech-progress">
          <progress
            aria-label={t("本地识别下载进度")}
            value={download.receivedBytes}
            max={LOCAL_SPEECH_TOTAL_BYTES}
          />
          <p className="model-settings-message">
            {t("已下载 {received} / {total} MB，可以先关闭设置，下载会继续。", {
              received: megabytes(download.receivedBytes),
              total,
            })}
          </p>
          <div className="model-settings-actions">
            <button type="button" onClick={cancelLocalSpeechDownload}>{t("取消下载")}</button>
          </div>
        </div>
      )}
      {!downloading && (downloaded === true || enabled) && (
        // 模型被清理或浏览器不再支持时，也要能关掉开关。
        <label className="model-settings-enable">
          <input
            type="checkbox"
            checked={enabled}
            disabled={deleting}
            onChange={(event) => toggle(event.target.checked)}
          />
          {t("录音时使用本地识别")}
        </label>
      )}
      {supported && !downloading && downloaded !== null && (
        <div className="model-settings-actions">
          {downloaded
            ? (
              <button type="button" disabled={deleting} onClick={() => void remove()}>
                {t("删除本机模型")}
              </button>
            )
            : <button type="button" onClick={start}>{t("下载并启用")}</button>}
        </div>
      )}
      {status && <p className="model-settings-message" role="status">{status}</p>}
    </section>
  );
}
