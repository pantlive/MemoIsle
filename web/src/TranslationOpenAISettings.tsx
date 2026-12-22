import { useEffect, useState, type FormEvent } from "react";
import {
  getTranslationOpenAISetting,
  listTranslationOpenAIModels,
  saveTranslationOpenAISetting,
  testTranslationOpenAIConnection,
} from "./api";
import { t } from "./i18n";
import type {
  OpenAIApiMode,
  TranslationOpenAISetting,
  TranslationOpenAIUpdate,
} from "./types";

type PromptMode = "default" | "custom";

interface OpenAIForm {
  apiMode: OpenAIApiMode;
  baseUrl: string;
  apiKey: string;
  /** 勾选后保存、测试和拉取模型都不使用已保存的密钥。 */
  clearApiKey: boolean;
  model: string;
  promptMode: PromptMode;
  prompt: string;
}

function toForm(saved: TranslationOpenAISetting): OpenAIForm {
  return {
    apiMode: saved.api_mode,
    baseUrl: saved.base_url ?? "",
    apiKey: "",
    clearApiKey: false,
    model: saved.model ?? "",
    promptMode: saved.text_prompt ? "custom" : "default",
    prompt: saved.text_prompt ?? saved.default_text_prompt,
  };
}

/** 与后端一致：「#」结尾原样使用，否则按 API 模式拼接端点。 */
export function previewOpenAIEndpoint(baseUrl: string, mode: OpenAIApiMode): string {
  const cleaned = baseUrl.trim();
  if (!cleaned) return "";
  if (cleaned.endsWith("#")) return cleaned.slice(0, -1).trim();
  let base = cleaned.replace(/\/+$/, "");
  for (const suffix of ["/chat/completions", "/responses"]) {
    if (base.endsWith(suffix)) {
      base = base.slice(0, -suffix.length).replace(/\/+$/, "");
      break;
    }
  }
  return `${base}/${mode === "responses" ? "responses" : "chat/completions"}`;
}

/** 划词翻译专用的 OpenAI 兼容服务，与上方分类模型配置互不影响。 */
export default function TranslationOpenAISettings() {
  const [saved, setSaved] = useState<TranslationOpenAISetting | null>(null);
  const [form, setForm] = useState<OpenAIForm | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [editingPrompt, setEditingPrompt] = useState(false);
  const [busy, setBusy] = useState<"save" | "models" | "test" | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    void getTranslationOpenAISetting()
      .then((setting) => {
        if (cancelled) return;
        setSaved(setting);
        setForm(toForm(setting));
        if (setting.error) setMessage(setting.error);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setMessage(
            error instanceof Error ? error.message : t("读取 OpenAI 兼容服务设置失败"),
          );
        }
      });
    return () => { cancelled = true; };
  }, []);

  if (!saved || !form) {
    return message ? <p className="model-settings-message" role="status">{message}</p> : null;
  }

  function update(patch: Partial<OpenAIForm>): void {
    setForm((current) => (current ? { ...current, ...patch } : current));
    setMessage("");
  }

  function choosePromptMode(mode: PromptMode): void {
    if (!form || !saved) return;
    update({
      promptMode: mode,
      prompt: form.prompt.trim() ? form.prompt : saved.default_text_prompt,
    });
    if (mode === "default") setEditingPrompt(false);
  }

  function togglePromptEditor(): void {
    if (!form) return;
    // 默认模板不可改，点「编辑」即切到自定义并以默认内容为起点。
    if (form.promptMode === "default") choosePromptMode("custom");
    setEditingPrompt((current) => !current);
  }

  async function fetchModels(): Promise<void> {
    if (!form || busy) return;
    setBusy("models");
    setMessage("");
    try {
      const key = form.apiKey.trim();
      const list = await listTranslationOpenAIModels({
        base_url: form.baseUrl.trim() || null,
        ...(key ? { api_key: key } : {}),
        ...(!key && form.clearApiKey ? { clear_api_key: true } : {}),
      });
      setModels(list);
      setMessage(t("已获取 {count} 个模型，可在模型输入框中选择。", { count: String(list.length) }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("获取模型列表失败"));
    } finally {
      setBusy(null);
    }
  }

  /** 保存和测试共用同一套表单取值规则：空密钥不提交，保留已保存的凭据，除非勾选了清除。 */
  function buildPayload(current: OpenAIForm): TranslationOpenAIUpdate {
    const key = current.apiKey.trim();
    return {
      api_mode: current.apiMode,
      base_url: current.baseUrl.trim() || null,
      model: current.model.trim() || null,
      text_prompt: current.promptMode === "custom" ? current.prompt.trim() || null : null,
      ...(key ? { api_key: key } : {}),
      ...(!key && current.clearApiKey ? { clear_api_key: true } : {}),
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!form || busy) return;
    setBusy("save");
    setMessage("");
    try {
      const next = await saveTranslationOpenAISetting(buildPayload(form));
      setSaved(next);
      setForm(toForm(next));
      setEditingPrompt(false);
      setMessage(t("OpenAI 兼容服务已保存。"));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("保存 OpenAI 兼容服务失败"));
    } finally {
      setBusy(null);
    }
  }

  async function handleTest(): Promise<void> {
    if (!form || busy) return;
    setBusy("test");
    setMessage("");
    try {
      const result = await testTranslationOpenAIConnection(buildPayload(form));
      setMessage(
        t("{message}，示例译文：{translation}。测试不会保存修改。", {
          message: result.message,
          translation: result.translation,
        }),
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("测试 OpenAI 兼容服务失败"));
    } finally {
      setBusy(null);
    }
  }

  const endpoint = previewOpenAIEndpoint(form.baseUrl, form.apiMode);

  return (
    <form
      className="cloud-bind-form translation-openai-form"
      aria-label={t("OpenAI 兼容翻译服务")}
      onSubmit={(event) => void submit(event)}
    >
      <div className="model-settings-card-header">
        <h4>{t("OpenAI 兼容翻译服务")}</h4>
        <p className="cloud-dialog-hint">
          {t("仅供划词翻译使用，在上方渠道中选择「OpenAI 兼容」后生效。")}
        </p>
      </div>
      <label>
        <span>{t("API 模式")}</span>
        <small className="cloud-dialog-hint">
          {t("Chat Completions 兼容更多 OpenAI 格式服务，Responses 使用新版 Responses API。")}
        </small>
        <select
          aria-label={t("API 模式")}
          value={form.apiMode}
          disabled={busy !== null}
          onChange={(event) => update({ apiMode: event.target.value as OpenAIApiMode })}
        >
          <option value="chat">Chat Completions</option>
          <option value="responses">Responses</option>
        </select>
      </label>
      <label>
        <span>{t("接口")}</span>
        <small className="cloud-dialog-hint">{t("以「#」结尾强制使用输入地址")}</small>
        <input
          aria-label={t("接口")}
          value={form.baseUrl}
          placeholder="https://api.example.com/v1"
          maxLength={2048}
          autoComplete="off"
          spellCheck={false}
          disabled={busy !== null}
          onChange={(event) => update({ baseUrl: event.target.value })}
        />
        {endpoint && (
          <small className="translation-openai-endpoint" data-testid="openai-endpoint">
            {endpoint}
          </small>
        )}
      </label>
      <label>
        <span>{t("密钥")}</span>
        <input
          aria-label={t("密钥")}
          type="password"
          value={form.apiKey}
          autoComplete="new-password"
          spellCheck={false}
          maxLength={4000}
          disabled={busy !== null}
          placeholder={saved.has_api_key
            ? t("已配置 {key_hint}，留空保留", { key_hint: saved.key_hint })
            : t("可选，无鉴权服务可留空")}
          // 输入新密钥即恢复使用新密钥，不再处于「清除」状态。
          onChange={(event) => update({ apiKey: event.target.value, clearApiKey: false })}
        />
      </label>
      {saved.has_api_key && (
        <label className="model-settings-enable">
          <input
            type="checkbox"
            aria-label={t("清除已保存密钥")}
            checked={form.clearApiKey}
            disabled={busy !== null}
            onChange={(event) =>
              update({ clearApiKey: event.target.checked, ...(event.target.checked ? { apiKey: "" } : {}) })
            }
          />
          <span>{t("清除已保存密钥")}</span>
        </label>
      )}
      {form.clearApiKey && (
        <p className="cloud-dialog-hint">
          {t("保存、测试连接和获取模型时将不使用已保存的密钥；点击「保存设置」后清除。")}
        </p>
      )}
      <label>
        <span>{t("模型")}</span>
        <div className="translation-openai-row">
          <input
            aria-label={t("模型")}
            value={form.model}
            list="translation-openai-models"
            placeholder={t("请选择或输入模型")}
            maxLength={200}
            autoComplete="off"
            spellCheck={false}
            disabled={busy !== null}
            onChange={(event) => update({ model: event.target.value })}
          />
          <button
            type="button"
            className="secondary-button"
            disabled={busy !== null}
            onClick={() => void fetchModels()}
          >
            {t("获取模型")}
          </button>
        </div>
        <datalist id="translation-openai-models">
          {models.map((model) => <option key={model} value={model} />)}
        </datalist>
      </label>
      <label>
        <span>{t("提示词配置")}</span>
        <small className="cloud-dialog-hint">
          {t("选择或编辑句子翻译使用的提示词；单词仍使用内置词典提示词。")}
        </small>
        <div className="translation-openai-row">
          <select
            aria-label={t("提示词配置")}
            value={form.promptMode}
            disabled={busy !== null}
            onChange={(event) => choosePromptMode(event.target.value as PromptMode)}
          >
            <option value="default">{t("默认翻译")}</option>
            <option value="custom">{t("自定义")}</option>
          </select>
          <button
            type="button"
            className="secondary-button"
            aria-expanded={editingPrompt}
            disabled={busy !== null}
            onClick={togglePromptEditor}
          >
            {editingPrompt ? t("收起") : t("编辑")}
          </button>
        </div>
      </label>
      {editingPrompt && (
        <label>
          <span>{t("自定义提示词")}</span>
          <textarea
            aria-label={t("自定义提示词")}
            value={form.prompt}
            rows={5}
            maxLength={4000}
            disabled={busy !== null}
            onChange={(event) => update({ prompt: event.target.value, promptMode: "custom" })}
          />
        </label>
      )}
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
      <p className="cloud-dialog-hint">
        {t("连接测试会发送一条固定短文本，可能产生少量 API 费用。")}
      </p>
      {busy === "save" && <p role="status">{t("正在保存…")}</p>}
      {busy === "models" && <p role="status">{t("正在获取模型…")}</p>}
      {busy === "test" && <p role="status">{t("正在测试连接…")}</p>}
      {message && <p className="model-settings-message" role="status">{message}</p>}
    </form>
  );
}
