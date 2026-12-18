const MAX_TRANSLATE_TEXT_LENGTH = 2000;
const TRANSLATE_FETCH_TIMEOUT_MS = 30_000;
const SELECTION_TRANSLATE_STORAGE_KEY = "selectionTranslateEnabled";

function normalizeTranslateText(value) {
  return String(value || "").trim();
}

async function requestTranslation(text) {
  const source = normalizeTranslateText(text);
  if (!source) {
    return { ok: false, code: "empty", message: "请选择要翻译的文字" };
  }
  if (source.length > MAX_TRANSLATE_TEXT_LENGTH) {
    return { ok: false, code: "too_long", message: "选中文字过长，请缩短后再试" };
  }
  const config = await readConfig();
  const headers = await requestHeaders();
  if (!headers.Authorization) {
    return {
      ok: false,
      code: "not_authenticated",
      message: "请先登录 MemoIsle，再到设置中配置翻译渠道",
    };
  }
  try {
    const local = await readLocalModelConfig(config.apiBaseUrl, headers);
    const result = await translateLocally(local, source);
    if (result?.translation) return { ok: true, result };
  } catch {
    // 本机超时、拒绝访问或响应无效时静默回退，只展示远程请求的错误。
  }
  try {
    const response = await fetchWithTimeout(
      `${config.apiBaseUrl}/translate`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ text: source }),
      },
      TRANSLATE_FETCH_TIMEOUT_MS,
    );
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        code: "not_authenticated",
        message: "登录状态已失效，请先在 MemoIsle 网页端重新登录",
      };
    }
    if (response.status === 409) {
      const payload = await response.json().catch(() => null);
      const message =
        (typeof payload?.detail?.message === "string" && payload.detail.message.trim())
        || "该翻译渠道尚未配置，请到 MemoIsle 设置中启用并填写 API Key";
      return { ok: false, code: "translation_unavailable", message };
    }
    if (response.status === 502) {
      const payload = await response.json().catch(() => null);
      const message =
        (typeof payload?.detail === "string" && payload.detail.trim())
        || "翻译服务暂时不可用，请稍后重试";
      return { ok: false, code: "upstream_failed", message };
    }
    if (!response.ok) {
      return {
        ok: false,
        code: "request_failed",
        message: `翻译失败（${response.status}），请稍后重试`,
      };
    }
    const result = await response.json();
    return { ok: true, result };
  } catch {
    return {
      ok: false,
      code: "connection_failed",
      message: "无法连接 MemoIsle，请确认服务已启动",
    };
  }
}
