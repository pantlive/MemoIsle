const DEFAULT_CONFIG = {
  apiBaseUrl: "http://127.0.0.1:8000/api/v1",
  webBaseUrl: "http://localhost:5173/",
};
const WEB_CONTEXT_STORAGE_KEY = "memoisle_web_context";
// 本地开发端口由 DevDeck 之类的启动器动态分配，扩展信任这段端口上的 MemoIsle Web。
// 修改这里时必须同步 manifest.json 的 content_scripts.matches。
const LOCAL_WEB_PORTS = [5173, 5174, 5175, 5176, 5177, 5178];
const LOCAL_WEB_HOSTS = ["localhost", "127.0.0.1"];
const LOCAL_WEB_ORIGINS = new Set(
  LOCAL_WEB_HOSTS.flatMap((host) =>
    LOCAL_WEB_PORTS.map((port) => `http://${host}:${port}`),
  ),
);

function readHttpOrigin(value) {
  try {
    const parsed = new URL(String(value || "").trim());
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function normalizeApiBaseUrl(value) {
  try {
    const parsed = new URL(String(value || "").trim());
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

function isTrustedWebSender(tabUrl, webBaseUrl) {
  try {
    const tabOrigin = new URL(tabUrl).origin;
    const configured = new URL(webBaseUrl);
    if (tabOrigin === configured.origin) {
      return true;
    }
    const configuredHost = configured.hostname.toLowerCase();
    const isLocalWeb =
      configuredHost === "localhost" || configuredHost === "127.0.0.1";
    return isLocalWeb && LOCAL_WEB_ORIGINS.has(tabOrigin);
  } catch {
    return false;
  }
}

async function readStoredWebContext() {
  const stored = await chrome.storage.local.get(WEB_CONTEXT_STORAGE_KEY);
  const context = stored?.[WEB_CONTEXT_STORAGE_KEY];
  if (!context || typeof context !== "object") {
    return null;
  }
  const webBaseUrl = readHttpOrigin(context.webBaseUrl);
  if (!webBaseUrl) {
    return null;
  }
  return { webBaseUrl, apiBaseUrl: normalizeApiBaseUrl(context.apiBaseUrl) };
}

async function saveWebContext(webBaseUrl, apiBaseUrl) {
  await chrome.storage.local.set({
    [WEB_CONTEXT_STORAGE_KEY]: {
      webBaseUrl,
      apiBaseUrl: apiBaseUrl || null,
      updatedAt: new Date().toISOString(),
    },
  });
}

// 只有真正跑过内容脚本的 MemoIsle 页面才能登记地址，且只能登记自己所在的源。
async function rememberWebContext(sender, message, config) {
  const senderOrigin = readHttpOrigin(sender?.tab?.url);
  if (!senderOrigin || !isTrustedWebSender(sender.tab.url, config.webBaseUrl)) {
    return false;
  }
  const reportedOrigin = readHttpOrigin(message?.webOrigin) || senderOrigin;
  if (reportedOrigin !== senderOrigin) {
    return false;
  }
  const previous = await readStoredWebContext();
  const sameOriginAsBefore = previous?.webBaseUrl === senderOrigin;
  const reportedApiBaseUrl = normalizeApiBaseUrl(message?.apiBaseUrl);
  // 页面只报来源不报 API 地址时，沿用同一来源上一次登记的 API 地址。
  const apiBaseUrl =
    reportedApiBaseUrl || (sameOriginAsBefore ? previous.apiBaseUrl : null);
  if (sameOriginAsBefore && previous.apiBaseUrl === apiBaseUrl) {
    return true;
  }
  await saveWebContext(senderOrigin, apiBaseUrl);
  return true;
}

function pickLearnedApiBaseUrl(context, learnedWebBaseUrl, explicitWebBaseUrl) {
  if (!context?.apiBaseUrl || !learnedWebBaseUrl) {
    return null;
  }
  if (readHttpOrigin(context.apiBaseUrl) === readHttpOrigin(learnedWebBaseUrl)) {
    // 本地开发走 Vite 代理，页面与 API 同源，直接沿用。
    return context.apiBaseUrl;
  }
  // 跨源 API 只在用户显式配置过同一个 Web 地址时才采用，避免被同机其他服务冒充。
  if (
    explicitWebBaseUrl &&
    readHttpOrigin(explicitWebBaseUrl) === readHttpOrigin(learnedWebBaseUrl)
  ) {
    return context.apiBaseUrl;
  }
  return null;
}

async function readConfig() {
  const [stored, context] = await Promise.all([
    chrome.storage.sync.get(["apiBaseUrl", "webBaseUrl"]),
    readStoredWebContext(),
  ]);
  const explicitApiBaseUrl = normalizeApiBaseUrl(stored?.apiBaseUrl);
  const explicitWebBaseUrl =
    typeof stored?.webBaseUrl === "string" && stored.webBaseUrl.trim()
      ? stored.webBaseUrl.trim()
      : null;
  const learnedWebBaseUrl =
    context &&
    isTrustedWebSender(
      context.webBaseUrl,
      explicitWebBaseUrl || DEFAULT_CONFIG.webBaseUrl,
    )
      ? context.webBaseUrl
      : null;
  return {
    // 显式配置 > 页面登记的地址 > 内置默认值。
    apiBaseUrl:
      explicitApiBaseUrl ||
      pickLearnedApiBaseUrl(context, learnedWebBaseUrl, explicitWebBaseUrl) ||
      DEFAULT_CONFIG.apiBaseUrl,
    webBaseUrl:
      explicitWebBaseUrl || learnedWebBaseUrl || DEFAULT_CONFIG.webBaseUrl,
  };
}
