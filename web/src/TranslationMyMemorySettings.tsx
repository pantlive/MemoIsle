import { useEffect, useState, type FormEvent } from "react";
import {
  getTranslationMyMemorySetting,
  saveTranslationMyMemorySetting,
  testTranslationMyMemoryConnection,
} from "./api";
import { t } from "./i18n";
import type { TranslationMyMemorySetting } from "./types";

/** MyMemory 免密钥翻译渠道：无需注册和 API Key，邮箱选填。 */
export default function TranslationMyMemorySettings() {
  const [saved, setSaved] = useState<TranslationMyMemorySetting | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    void getTranslationMyMemorySetting()
      .then((setting) => {
        if (cancelled) return;
        setSaved(setting);
        setEmail(setting.email ?? "");
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setMessage(error instanceof Error ? error.message : t("读取 MyMemory 设置失败"));
        }
      });
    return () => { cancelled = true; };
  }, []);

  if (!saved) {
    return message ? <p className="model-settings-message" role="status">{message}</p> : null;
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    setBusy("save");
    setMessage("");
    try {
      const next = await saveTranslationMyMemorySetting({
        email: email.trim() || null,
      });
      setSaved(next);
      setEmail(next.email ?? "");
      setMessage(t("MyMemory 设置已保存。"));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("保存 MyMemory 设置失败"));
    } finally {
      setBusy(null);
    }
  }

  async function handleTest(): Promise<void> {
    if (busy) return;
    setBusy("test");
    setMessage("");
    try {
      const result = await testTranslationMyMemoryConnection({
        email: email.trim() || null,
      });
      setMessage(
        t("{message}，示例译文：{translation}。测试不会保存修改。", {
          message: result.message,
          translation: result.translation,
        }),
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("测试 MyMemory 连接失败"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <form
      className="cloud-bind-form translation-openai-form"
      aria-label={t("MyMemory 翻译服务")}
      onSubmit={(event) => void submit(event)}
    >
      <div className="model-settings-card-header">
        <h4>{t("MyMemory 翻译服务")}</h4>
        <p className="cloud-dialog-hint">
          {t("无需注册和 API Key。在上方渠道中选择「MyMemory」后生效。")}
        </p>
      </div>
      <label>
        <span>{t("邮箱（可选）")}</span>
        <input
          aria-label={t("邮箱（可选）")}
          type="email"
          value={email}
          placeholder={t("留空匿名使用，填写后提升每日免费额度")}
          maxLength={320}
          autoComplete="off"
          spellCheck={false}
          disabled={busy !== null}
          onChange={(event) => {
            setEmail(event.target.value);
            setMessage("");
          }}
        />
        <small className="cloud-dialog-hint">
          {t("不填邮箱时每天 5,000 字符，填写后提升到 50,000；额度按出口 IP 计算。邮箱只用于提升额度，会随翻译请求发送给 MyMemory。")}
        </small>
      </label>
      <p className="cloud-dialog-hint">
        {t("法语、韩语等语言会按英语处理。MyMemory 是公共翻译记忆库，请勿发送密钥、账号等隐私内容。")}
      </p>
      <div className="model-settings-actions">
        <button type="submit" className="primary" disabled={busy !== null}>
          {t("保存设置")}
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={busy !== null}
          onClick={() => void handleTest()}
        >
          {t("测试连接")}
        </button>
      </div>
      {busy === "save" && <p role="status">{t("正在保存…")}</p>}
      {busy === "test" && <p role="status">{t("正在测试连接…")}</p>}
      {message && <p className="model-settings-message" role="status">{message}</p>}
    </form>
  );
}
