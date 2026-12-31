importScripts(
  "lib/config.js",
  "lib/api.js",
  "lib/local-model.js",
  "lib/translate.js",
  "lib/history-sync.js",
  "lib/bookmark-sync.js",
  "lib/image-capture.js",
  "lib/clipboard-capture.js",
);

const MAX_SELECTED_TEXT_LENGTH = 10000;
const TRANSLATE_MENU_ID = "memoisle-selection-translate";
const CAPTURE_NOTIFICATION_ID = "memoisle-capture-result";
const CAPTURE_NOTIFICATION_PREFIX = `${CAPTURE_NOTIFICATION_ID}-`;
const PAGE_MENU_ID = "memoisle-capture-page";
let tabSyncTimer = null;
let badgeClearTimer = null;
let captureNotificationSequence = 0;
let pageToastSequence = 0;
const TAB_SYNC_DEBOUNCE_MS = 400;
const TAB_SYNC_FETCH_TIMEOUT_MS = 2_500;
const CAPTURE_FETCH_TIMEOUT_MS = 12_000;

// 两个待发送队列落盘保存。MV3 后台空闲约 30 秒就会被回收，只放内存里的话，
// 还没发出去的书签改动和浏览记录会随之丢失。
const PENDING_QUEUE_STORAGE_KEY = "memoisle_pending_queues";
let pendingQueuePersistTimer = null;
// 恢复完成前不能落盘，否则会用空队列覆盖掉上次保存的内容。
let pendingQueuesRestored = false;
const pendingQueuesReady = restorePendingQueues();

function persistPendingQueues() {
  if (!pendingQueuesRestored) {
    return;
  }
  if (pendingQueuePersistTimer !== null) {
    return;
  }
  // 同一轮事件里的多次改动合并成一次写入。
  pendingQueuePersistTimer = setTimeout(() => {
    pendingQueuePersistTimer = null;
    void writePendingQueues();
  }, 50);
}

async function writePendingQueues() {
  // 内存里的新改动优先：同一网址/书签在两边都有时，用待发队列里那份。
  const history = new Map(inFlightHistoryVisits);
  for (const [key, visit] of pendingHistoryVisits) {
    history.set(key, visit);
  }
  const bookmarks = new Map(inFlightBookmarkChanges);
  for (const [key, change] of pendingBookmarkChanges) {
    bookmarks.set(key, change);
  }
  if (history.size === 0 && bookmarks.size === 0) {
    await chrome.storage.local.remove(PENDING_QUEUE_STORAGE_KEY);
    return;
  }
  await chrome.storage.local.set({
    [PENDING_QUEUE_STORAGE_KEY]: {
      history: [...history.values()].slice(0, HISTORY_PENDING_LIMIT),
      bookmarks: [...bookmarks.values()],
      bookmarkSequence: bookmarkChangeSequence,
    },
  });
}

async function restorePendingQueues() {
  try {
    const stored = await chrome.storage.local.get(PENDING_QUEUE_STORAGE_KEY);
    const saved = stored?.[PENDING_QUEUE_STORAGE_KEY];
    if (saved && typeof saved === "object") {
      for (const visit of Array.isArray(saved.history) ? saved.history : []) {
        // 恢复期间已经有新访问进来时，以内存里更新的为准。
        if (visit?.page_url && !pendingHistoryVisits.has(visit.page_url)) {
          pendingHistoryVisits.set(visit.page_url, visit);
        }
      }
      const savedSequence = Number(saved.bookmarkSequence) || 0;
      // 序号只能前进：恢复出来的旧改动不能比新改动的序号更大。
      bookmarkChangeSequence = Math.max(bookmarkChangeSequence, savedSequence);
      for (const change of Array.isArray(saved.bookmarks) ? saved.bookmarks : []) {
        if (change?.client_item_id && !pendingBookmarkChanges.has(change.client_item_id)) {
          pendingBookmarkChanges.set(change.client_item_id, change);
        }
      }
    }
  } catch {
    // 存储读不出来时按空队列继续，最坏情况等同于改动前的行为。
  } finally {
    pendingQueuesRestored = true;
  }
  if (pendingHistoryVisits.size > 0 || pendingBookmarkChanges.size > 0) {
    // 恢复期间可能已有新改动，需要把合并结果写回去。
    persistPendingQueues();
  }
  return pendingHistoryVisits.size + pendingBookmarkChanges.size;
}
// 最近一次由扩展直接收藏的条目，用于通知里的撤销动作。
let lastCapturedMemo = null;

function normalizeClientId(value) {
  return String(value || "").replaceAll("-", "").toLowerCase();
}

function isPrivateIpv4(hostname) {
  const parts = hostname.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
    return false;
  }
  return (
    parts[0] === 0 ||
    parts[0] === 10 ||
    parts[0] === 127 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}

// URL 解析出的 IPv6 主机名带方括号，且已统一为压缩的小写十六进制写法。
function isPrivateIpv6(hostname) {
  if (!hostname.startsWith("[")) {
    return false;
  }
  const address = hostname.slice(1, -1);
  // 回环 ::1 与未指定地址 ::。
  if (address === "::1" || address === "::") {
    return true;
  }
  // IPv4 映射地址（::ffff:x:y）按内嵌的 IPv4 判断。
  const mapped = address.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const high = Number.parseInt(mapped[1], 16);
    const low = Number.parseInt(mapped[2], 16);
    return isPrivateIpv4(
      [high >> 8, high & 0xff, low >> 8, low & 0xff].join("."),
    );
  }
  const first = Number.parseInt(address.split(":")[0] || "0", 16);
  // 唯一本地 fc00::/7；链路本地 fe80::/10 和已废弃的站点本地 fec0::/10。
  return (first & 0xfe00) === 0xfc00 || (first & 0xff80) === 0xfe80;
}

function isSupportedPage(pageUrl) {
  try {
    const parsed = new URL(pageUrl);
    const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (!["http:", "https:"].includes(parsed.protocol) || !hostname) {
      return false;
    }
    if (
      hostname === "localhost" ||
      hostname.endsWith(".localhost") ||
      isPrivateIpv4(hostname) ||
      isPrivateIpv6(hostname)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function sanitizeSelectedText(value) {
  // 只保留用户明确选中的文字，不读取页面正文或其他 DOM 内容。
  return String(value || "")
    .replaceAll("\u0000", "")
    .trim()
    .slice(0, MAX_SELECTED_TEXT_LENGTH);
}

async function readSelectedText(tabId) {
  if (!Number.isInteger(tabId) || !chrome.scripting?.executeScript) {
    return "";
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => window.getSelection?.().toString() || "",
    });
    return sanitizeSelectedText(results?.[0]?.result);
  } catch {
    // 页面拒绝脚本注入时仍可收藏网址，不阻断主流程。
    return "";
  }
}

function isTranslateScriptTarget(tab) {
  if (!Number.isInteger(tab?.id)) {
    return false;
  }
  try {
    const pageUrl = new URL(tab.url);
    if (pageUrl.protocol !== "http:" && pageUrl.protocol !== "https:") {
      return false;
    }
    const hostname = pageUrl.hostname.toLowerCase();
    return !(
      hostname === "chrome.google.com" ||
      hostname.endsWith(".chrome.google.com") ||
      hostname === "chromewebstore.google.com" ||
      hostname === "microsoftedge.microsoft.com" ||
      hostname.endsWith(".microsoftedge.microsoft.com")
    );
  } catch {
    return false;
  }
}

async function injectSelectionTranslateIntoOpenTabs() {
  const tabs = await new Promise((resolve) => {
    try {
      chrome.tabs.query({}, (openTabs) => {
        resolve(chrome.runtime?.lastError ? [] : (openTabs || []));
      });
    } catch {
      resolve([]);
    }
  });
  await Promise.all(tabs.filter(isTranslateScriptTarget).map(async (tab) => {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ["translate-content.js"],
      });
    } catch {
      // 每个页面单独处理：受限页面不能阻断其他标签页的注入。
    }
  }));
}

function scheduleOpenTabSync() {
  if (tabSyncTimer !== null) {
    clearTimeout(tabSyncTimer);
  }
  tabSyncTimer = setTimeout(() => {
    tabSyncTimer = null;
    void syncOpenTabs();
  }, TAB_SYNC_DEBOUNCE_MS);
}

async function openWebCapture(config, token, errorCode, attemptedApiBaseUrl = null) {
  const target = new URL(config.webBaseUrl);
  if (token) {
    target.searchParams.set("memoisle_capture", token);
  }
  if (errorCode) {
    target.searchParams.set("memoisle_capture_error", errorCode);
  }
  if (errorCode === "connection_failed" && attemptedApiBaseUrl) {
    // 带上扩展实际尝试的地址，便于确认后端端口或地址是否对得上。
    target.searchParams.set("memoisle_capture_api", attemptedApiBaseUrl);
  }
  await chrome.tabs.create({ url: target.toString() });
}

async function safeOpenWebCapture(config, token, errorCode, attemptedApiBaseUrl = null) {
  try {
    const resolvedConfig = config?.webBaseUrl ? config : DEFAULT_CONFIG;
    await openWebCapture(resolvedConfig, token, errorCode, attemptedApiBaseUrl);
    return true;
  } catch (error) {
    console.warn("MemoIsle openWebCapture failed:", error);
    return false;
  }
}

function nextCaptureNotificationId() {
  captureNotificationSequence += 1;
  return `${CAPTURE_NOTIFICATION_PREFIX}${Date.now()}-${captureNotificationSequence}`;
}

function isCaptureNotificationId(notificationId) {
  return (
    typeof notificationId === "string" &&
    (notificationId === CAPTURE_NOTIFICATION_ID ||
      notificationId.startsWith(CAPTURE_NOTIFICATION_PREFIX))
  );
}

async function createCaptureNotification(notificationId, options) {
  if (!chrome.notifications?.create) {
    return null;
  }
  try {
    return await new Promise((resolve) => {
      chrome.notifications.create(notificationId, options, (createdId) => {
        const lastError = chrome.runtime?.lastError;
        if (lastError) {
          console.warn(
            "MemoIsle notification failed:",
            lastError.message || lastError,
          );
          resolve(null);
          return;
        }
        if (!createdId) {
          console.warn("MemoIsle notification returned empty id");
          resolve(null);
          return;
        }
        resolve(createdId);
      });
    });
  } catch (error) {
    console.warn("MemoIsle notification threw:", error);
    return null;
  }
}

async function showPageToast(tabId, kind, title, message) {
  if (!Number.isInteger(tabId) || tabId < 0 || !chrome.scripting?.executeScript) {
    return false;
  }
  const seq = (pageToastSequence += 1);
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      // 注入函数必须完全自包含：Chrome 会序列化其源码并在页面隔离环境执行。
      func: (toastKind, toastTitle, toastMessage, toastSeq) => {
        if (typeof document === "undefined") {
          return;
        }
        const HOST_ID = "memoisle-capture-toast-host";
        const existing = document.getElementById(HOST_ID);
        if (existing) {
          const currentSeq = Number(existing.dataset?.memoisleSeq || 0);
          if (Number.isFinite(toastSeq) && currentSeq > toastSeq) {
            return;
          }
          if (existing._memoisleTimer) {
            clearTimeout(existing._memoisleTimer);
          }
          existing.remove();
        }
        const container = document.body || document.documentElement;
        if (!container) {
          return;
        }
        const palette = {
          pending: { accent: "#4A90D9", badgeBg: "#EBF3FC", badgeFg: "#1D4ED8", glyph: "…" },
          success: { accent: "#177A72", badgeBg: "#E2F2EE", badgeFg: "#177A72", glyph: "✓" },
          info: { accent: "#2563EB", badgeBg: "#EFF6FF", badgeFg: "#1D4ED8", glyph: "=" },
          error: { accent: "#DC2626", badgeBg: "#FEF2F2", badgeFg: "#DC2626", glyph: "!" },
        }[toastKind] || { accent: "#177A72", badgeBg: "#E2F2EE", badgeFg: "#177A72", glyph: "✓" };

        const host = document.createElement("div");
        host.id = HOST_ID;
        if (host.dataset) {
          host.dataset.memoisleSeq = String(toastSeq || 0);
        }
        host.style.cssText =
          "all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;pointer-events:none;display:block;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;";
        const shadow =
          typeof host.attachShadow === "function"
            ? host.attachShadow({ mode: "closed" })
            : host;

        const card = document.createElement("div");
        card.setAttribute("role", "status");
        card.setAttribute("aria-live", "polite");
        card.style.cssText =
          `pointer-events:auto;display:flex;align-items:flex-start;gap:10px;min-width:240px;max-width:360px;padding:12px 14px;border-radius:12px;background:#FFFFFF;color:#111827;border:1px solid #E5E7EB;border-left:4px solid ${palette.accent};box-shadow:0 10px 25px rgba(15,23,42,0.16);box-sizing:border-box;font-size:13px;line-height:1.45;`;

        const badge = document.createElement("span");
        badge.textContent = palette.glyph;
        badge.style.cssText =
          `flex:0 0 auto;width:22px;height:22px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;background:${palette.badgeBg};color:${palette.badgeFg};font-weight:700;font-size:12px;margin-top:1px;`;

        const content = document.createElement("div");
        content.style.cssText = "flex:1 1 auto;min-width:0;";

        const titleEl = document.createElement("div");
        titleEl.textContent = String(toastTitle || "MemoIsle");
        titleEl.style.cssText =
          "font-weight:600;color:#111827;font-size:13px;line-height:1.35;word-break:break-word;";
        content.appendChild(titleEl);

        const bodyText = String(toastMessage || "").trim();
        if (bodyText) {
          const messageEl = document.createElement("div");
          messageEl.textContent = bodyText;
          messageEl.style.cssText =
            "margin-top:2px;color:#4B5563;font-size:12px;line-height:1.4;word-break:break-word;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;";
          content.appendChild(messageEl);
        }

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.textContent = "×";
        closeBtn.setAttribute("aria-label", "关闭提示");
        closeBtn.style.cssText =
          "flex:0 0 auto;border:none;background:transparent;color:#9CA3AF;cursor:pointer;padding:0 2px;font-size:16px;line-height:1;margin-top:-1px;";

        card.appendChild(badge);
        card.appendChild(content);
        card.appendChild(closeBtn);
        shadow.appendChild(card);

        const dismiss = () => {
          if (host._memoisleTimer) {
            clearTimeout(host._memoisleTimer);
            host._memoisleTimer = null;
          }
          host.remove();
        };
        closeBtn.addEventListener("click", dismiss);

        container.appendChild(host);
        const durationMs = toastKind === "pending" ? 15000 : 4000;
        host._memoisleTimer = setTimeout(dismiss, durationMs);
      },
      args: [kind, String(title || ""), String(message || ""), seq],
    });
    return true;
  } catch {
    // 页面拒绝脚本注入（如 chrome://、扩展商店页）时静默忽略，不影响主流程。
    return false;
  }
}

function queryAllTabs() {
  return new Promise((resolve) => {
    chrome.tabs.query({}, resolve);
  });
}

async function syncOpenTabs(config = null) {
  try {
    const resolvedConfig = config || await readConfig();
    const tabs = await queryAllTabs();
    const headers = await requestHeaders();
    const openTabs = tabs
      .filter((tab) => Number.isInteger(tab?.id) && isSupportedPage(tab.url))
      .map((tab) => ({
        tab_id: tab.id,
        window_id: Number.isInteger(tab.windowId) ? tab.windowId : null,
        page_url: tab.url,
        page_title: tab.title || "",
        favicon_url: tab.favIconUrl || null,
      }));
    await fetchWithTimeout(
      `${resolvedConfig.apiBaseUrl}/browser-tabs/sync`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          extension_id: chrome.runtime.id,
          tabs: openTabs,
        }),
      },
      TAB_SYNC_FETCH_TIMEOUT_MS,
    );
  } catch {
    // 浏览器标签页同步失败不阻止当前页的一次性收藏流程。
  }
}

async function failCapture(
  tab,
  config,
  errorCode,
  toastTitle,
  toastMessage,
  attemptedApiBaseUrl = null,
) {
  await setCaptureBadge("!", 4_000);
  await showPageToast(tab?.id, "error", toastTitle, toastMessage);
  await safeOpenWebCapture(config, null, errorCode, attemptedApiBaseUrl);
}

async function captureTab(tab, selectedTextOverride = null) {
  let config = null;
  await setCaptureBadge("…");
  await showPageToast(
    tab?.id,
    "pending",
    "正在收藏到 MemoIsle",
    (tab?.title || tab?.url || "").trim(),
  );
  try {
    config = await readConfig();
    if (!tab?.url || !isSupportedPage(tab.url)) {
      await failCapture(
        tab,
        config,
        "unsupported_page",
        "当前页面不支持收藏",
        "请在普通公网 HTTP(S) 网页使用 MemoIsle 收藏。",
      );
      return;
    }

    // 标签页快照独立刷新，慢请求不应阻塞用户明确触发的收藏。
    void syncOpenTabs(config);

    const headers = await requestHeaders();
    if (!headers.Authorization) {
      // 还没有同步过登录凭证时，直接打开 Web 引导登录。
      await failCapture(
        tab,
        config,
        "not_authenticated",
        "请先登录 MemoIsle",
        "还没有登录 MemoIsle，请先在网页端登录后再收藏。",
      );
      return;
    }

    try {
      const selectedText =
        selectedTextOverride === null
          ? await readSelectedText(tab.id)
          : sanitizeSelectedText(selectedTextOverride);
      const clientId = crypto.randomUUID();
      const response = await fetchWithTimeout(
        `${config.apiBaseUrl}/memos`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            client_id: clientId,
            type: "resource",
            body: selectedText || tab.url,
            source_url: tab.url,
            source_title: (tab.title || "").trim() || undefined,
            tags: [],
          }),
        },
        CAPTURE_FETCH_TIMEOUT_MS,
      );
      if (response.status === 401 || response.status === 403) {
        // 登录已失效，打开 Web 让用户重新登录。
        await failCapture(
          tab,
          config,
          "not_authenticated",
          "登录状态已失效",
          "请先在 MemoIsle 网页端重新登录后再试。",
        );
        return;
      }
      if (response.status === 409) {
        // 后端以冲突响应返回已有资料，重复收藏应展示原条目而不是报错。
        const payload = await response.json().catch(() => null);
        const current = payload?.detail?.current;
        if (
          payload?.detail?.code === "duplicate_resource" &&
          typeof current?.id === "string" &&
          current.id.trim() &&
          Number.isInteger(current.version) &&
          current.version > 0
        ) {
          await showCaptureResult(config, tab, current, true, selectedText);
          return;
        }
      }
      if (!response.ok) {
        const errorCode =
          response.status === 422 ? "unsupported_page" : "capture_failed";
        const toastTitle =
          errorCode === "unsupported_page" ? "当前页面不支持收藏" : "收藏失败";
        const toastMessage =
          errorCode === "unsupported_page"
            ? "该页面无法被 MemoIsle 收藏。"
            : `服务返回异常（${response.status}），请稍后重试。`;
        await failCapture(tab, config, errorCode, toastTitle, toastMessage);
        return;
      }
      const memo = await response.json();
      const duplicated =
        normalizeClientId(memo.client_id) !== normalizeClientId(clientId);
      await showCaptureResult(config, tab, memo, duplicated, selectedText);
    } catch {
      await failCapture(
        tab,
        config,
        "connection_failed",
        "无法连接 MemoIsle",
        `无法连接 ${config.apiBaseUrl}，请确认服务已启动。`,
        config.apiBaseUrl,
      );
    }
  } catch (error) {
    console.warn("MemoIsle capture failed:", error);
    await failCapture(
      tab,
      config,
      "capture_failed",
      "收藏失败",
      "扩展配置或状态读取失败，请重试或打开 MemoIsle 网页端。",
    );
  }
}

async function setCaptureBadge(text, clearAfterMs = 0) {
  if (badgeClearTimer !== null) {
    clearTimeout(badgeClearTimer);
    badgeClearTimer = null;
  }
  try {
    await chrome.action.setBadgeText({ text });
    if (text) {
      await chrome.action.setBadgeBackgroundColor({
        color: text === "!" ? "#DC2626" : "#4A90D9",
      });
    }
  } catch {
    // 角标更新失败不影响收藏结果本身。
  }
  if (text && clearAfterMs > 0) {
    badgeClearTimer = setTimeout(() => {
      badgeClearTimer = null;
      void setCaptureBadge("");
    }, clearAfterMs);
  }
}

async function showCaptureResult(
  config,
  tab,
  memo,
  deduplicated,
  selectedText = "",
) {
  const notificationId = nextCaptureNotificationId();
  lastCapturedMemo = {
    id: memo.id,
    version: memo.version,
    deduplicated,
    notificationId,
  };
  const pageTitle = (tab?.title || tab?.url || "").trim();
  const noticeTitle = deduplicated
    ? "网页已在资料库中"
    : selectedText
      ? "已摘录到 MemoIsle"
      : "已收藏到 MemoIsle";
  const noticeMessage = selectedText
    ? `选中文本：${selectedText.slice(0, 70)}`
    : pageTitle;
  const notice = {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title: noticeTitle,
    message: noticeMessage.slice(0, 80),
    buttons: deduplicated
      ? [{ title: "查看资料" }]
      : [{ title: "撤销" }, { title: "查看资料" }],
  };
  await showPageToast(
    tab?.id,
    deduplicated ? "info" : "success",
    noticeTitle,
    noticeMessage.slice(0, 120),
  );
  await setCaptureBadge(deduplicated ? "=" : "✓", 3_000);
  await createCaptureNotification(notificationId, notice);
}

async function undoLastCapture(notificationId = null) {
  const target = lastCapturedMemo;
  if (
    !target ||
    target.deduplicated ||
    (notificationId !== null && target.notificationId !== notificationId)
  ) {
    return;
  }
  const targetNotificationId = notificationId || target.notificationId;
  try {
    const config = await readConfig();
    const headers = await requestHeaders();
    const response = await fetch(`${config.apiBaseUrl}/memos/${target.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        expected_version: target.version,
        status: "trashed",
      }),
    });
    if (response.ok) {
      await setCaptureBadge("↩", 3_000);
    }
  } catch {
    // 撤销失败时保留通知，用户仍可在资料库中手动处理。
  }
  if (targetNotificationId) {
    chrome.notifications?.clear?.(targetNotificationId);
  }
  if (lastCapturedMemo === target) {
    lastCapturedMemo = null;
  }
}

function openMemoIsleFromNotification(notificationId = null) {
  const targetNotificationId =
    notificationId || lastCapturedMemo?.notificationId;
  if (targetNotificationId) {
    chrome.notifications?.clear?.(targetNotificationId);
  }
  void readConfig()
    .then((config) => safeOpenWebCapture(config, null, null))
    .catch((error) => {
      console.warn("MemoIsle open from notification failed:", error);
      void safeOpenWebCapture(null, null, null);
    });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    !sender?.tab ||
    message?.type !== "set-access-token" ||
    (message.accessToken !== null && typeof message.accessToken !== "string")
  ) {
    return false;
  }

  const accessToken = message.accessToken?.trim() || null;
  void (async () => {
    const config = await readConfig();
    if (!isTrustedWebSender(sender.tab?.url, config.webBaseUrl)) {
      sendResponse({ ok: false });
      return;
    }
    // 先记住页面报出的地址，后面的同步和跳转都按最新地址走。
    const resolvedConfig = (await rememberWebContext(sender, message, config))
      ? await readConfig()
      : config;
    if (accessToken) {
      const previous = await chrome.storage.local.get(ACCESS_TOKEN_STORAGE_KEY);
      await chrome.storage.local.set({
        [ACCESS_TOKEN_STORAGE_KEY]: accessToken,
      });
      // 同一扩展可能切换账号，旧账号的书签版本不能用于新账号增量提交。
      if (previous[ACCESS_TOKEN_STORAGE_KEY] !== accessToken) {
        invalidateLocalModelConfig();
        await clearBookmarkSyncState();
        // 换账号后历史游标也要重来，否则新账号会漏掉这之前的浏览记录。
        await clearHistorySyncState();
      }
      // 登录成功后立即刷新快照，避免 Web 读取到旧的未授权结果。
      // 网页轮询只刷新标签页，避免重复上传书签或等待大型书签树导致握手超时。
      if (previous[ACCESS_TOKEN_STORAGE_KEY] !== accessToken) {
        void syncBookmarks(resolvedConfig);
        void syncHistory(resolvedConfig).catch(() => {});
      }
      await syncOpenTabs(resolvedConfig);
    } else {
      invalidateLocalModelConfig();
      await chrome.storage.local.remove(ACCESS_TOKEN_STORAGE_KEY);
      // 退出登录后清空游标，下次登录重新补 30 天基线。
      await clearHistorySyncState();
      pendingHistoryVisits.clear();
      inFlightHistoryVisits.clear();
      // 退出登录后不能留着上一个账号的待发记录，立刻落盘而不是等去抖。
      await writePendingQueues();
    }
    sendResponse({ ok: true });
  })().catch(() => {
    sendResponse({ ok: false });
  });
  return true;
});

// 页面加载时内容脚本会先登记自己所在的 Web 地址，未登录也能让扩展知道该跳转到哪。
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender?.tab || message?.type !== "set-web-context") {
    return false;
  }
  void (async () => {
    const config = await readConfig();
    sendResponse({ ok: await rememberWebContext(sender, message, config) });
  })().catch(() => {
    sendResponse({ ok: false });
  });
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender?.id !== chrome.runtime.id || !sender?.tab) {
    return false;
  }
  if (message?.type === "test-local-model" || message?.type === "list-local-models" ||
      message?.type === "local-config-changed") {
    void (async () => {
      // 划词脚本会在任意站点运行，只有受信任的设置页主框架可以发起本机测试。
      const config = await readConfig();
      if ((sender.frameId ?? 0) !== 0 ||
          !isTrustedWebSender(sender.tab.url, config.webBaseUrl) ||
          (sender.url && !isTrustedWebSender(sender.url, config.webBaseUrl))) {
        sendResponse({ ok: false });
        return;
      }
      if (message.type === "local-config-changed") {
        invalidateLocalModelConfig();
      } else if (message.type === "list-local-models") {
        sendResponse({ ok: true, models: await listLocalModels(message.base_url) });
        return;
      } else {
        await callLocalChat(message.base_url, message.model, [
          { role: "user", content: "Reply OK." },
        ]);
      }
      sendResponse({ ok: true });
    })().catch((error) => {
      sendResponse({
        ok: false,
        message: error instanceof LocalModelError
          ? error.message
          : "无法连接本机模型，请检查服务是否启动",
      });
    });
    return true;
  }
  if (message?.type !== "translate-selection") {
    return false;
  }
  const text = normalizeTranslateText(message.text);
  if (!text || text.length > MAX_TRANSLATE_TEXT_LENGTH) {
    sendResponse({
      ok: false,
      code: "invalid_text",
      message: "请选择要翻译的文字",
    });
    return false;
  }
  void requestTranslation(text).then(sendResponse).catch(() => {
    sendResponse({
      ok: false,
      code: "connection_failed",
      message: "无法连接 MemoIsle，请确认服务已启动",
    });
  });
  return true;
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details?.reason === "install" || details?.reason === "update") {
    void injectSelectionTranslateIntoOpenTabs();
  }
  // 先清空再注册，避免扩展更新时出现 duplicate id 错误。
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: PAGE_MENU_ID,
      title: "收藏到 MemoIsle",
      contexts: ["page", "selection"],
    });
    chrome.contextMenus.create({
      id: IMAGE_MENU_ID,
      title: "收藏图片到 MemoIsle",
      contexts: ["image"],
    });
    chrome.contextMenus.create({
      id: TRANSLATE_MENU_ID,
      type: "checkbox",
      title: "划词翻译图标",
      contexts: ["action"],
      checked: true,
    });
    void chrome.storage.sync.get([SELECTION_TRANSLATE_STORAGE_KEY]).then((stored) => {
      const enabled = stored?.[SELECTION_TRANSLATE_STORAGE_KEY] !== false;
      chrome.contextMenus.update?.(TRANSLATE_MENU_ID, { checked: enabled });
    }).catch(() => {});
  });
  void readConfig().then((config) => Promise.all([
    syncOpenTabs(config),
    syncBookmarks(config),
    syncHistory(config).catch(() => {}),
  ]));
});

// 后台被唤醒时，把上次没发完的改动接着发出去。
void pendingQueuesReady.then(async (restored) => {
  if (restored === 0) {
    return;
  }
  const config = await readConfig();
  if (pendingBookmarkChanges.size > 0) {
    void enqueueBookmarkSync(() => flushBookmarkChanges()).catch(() => {
      scheduleBookmarkRetry();
    });
  }
  if (pendingHistoryVisits.size > 0) {
    const headers = await requestHeaders();
    if (headers.Authorization) {
      void enqueueHistorySync(() => flushHistoryVisits(config)).catch(() => {});
    }
  }
}).catch(() => {});

if (chrome.idle?.setDetectionInterval) {
  chrome.idle.setDetectionInterval(HISTORY_IDLE_DETECTION_SECONDS);
}

// 闲置/锁屏的那一刻立刻开始，不必等下一次闹钟。
chrome.idle?.onStateChanged?.addListener((state) => {
  if (state === "idle" || state === "locked") {
    void runIdleBackfill().catch(() => {});
  }
});

// 闹钟兜底：一直处于闲置时不会再有状态变化事件，靠它每隔几分钟续跑一段。
chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm.name === HISTORY_BACKFILL_ALARM) {
    void runIdleBackfill().catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(() => {
  void readConfig().then((config) => Promise.all([
    syncOpenTabs(config),
    syncBookmarks(config),
    syncHistory(config).catch(() => {}),
  ]));
});

chrome.bookmarks.onCreated.addListener((id, node) => {
  void queueBookmarkUpsert(id, node, 1);
});
chrome.bookmarks.onChanged.addListener((id) => {
  void queueBookmarkUpsert(id);
});
chrome.bookmarks.onMoved.addListener(scheduleBookmarkSync);
chrome.bookmarks.onRemoved.addListener((id) => {
  void queueBookmarkRemoval(id);
});
chrome.bookmarks.onImportEnded.addListener(() => {
  scheduleFullBookmarkSync();
});

chrome.tabs.onCreated.addListener(() => {
  scheduleOpenTabSync();
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (
    changeInfo.url !== undefined ||
    changeInfo.title !== undefined ||
    changeInfo.favIconUrl !== undefined ||
    changeInfo.status === "complete"
  ) {
    scheduleOpenTabSync();
  }
  if (changeInfo.url !== undefined) {
    // 只在地址真正变化时读一次历史，标题变化不产生新的访问记录。
    scheduleHistorySync();
  }
});

chrome.tabs.onActivated.addListener(() => {
  scheduleOpenTabSync();
});

chrome.tabs.onRemoved.addListener(() => {
  scheduleOpenTabSync();
});

// 用户在浏览器里清空历史时，把服务端的同账号记录一起清掉。
if (chrome.history?.onVisitRemoved) {
  chrome.history.onVisitRemoved.addListener((removed) => {
    if (!removed?.allHistory) {
      // 只删个别网址时改动很小，交给下一次增量同步即可。
      return;
    }
    void enqueueHistorySync(async () => {
      const config = await readConfig();
      const state = await readHistorySyncState();
      pendingHistoryVisits.clear();
      inFlightHistoryVisits.clear();
      await writePendingQueues();
      await postHistoryVisits(config, [], true);
      // 清空后增量游标归零，但保留回填断点，避免已备份的旧历史重扫。
      await saveHistorySyncState({
        since: Date.now() - HISTORY_SYNC_OVERLAP_MS,
        backfillCursor: state?.backfillCursor,
      });
    }).catch(() => {});
  });
}

chrome.action.onClicked.addListener((tab) => {
  void captureTab(tab);
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === TRANSLATE_MENU_ID) {
    void chrome.storage.sync.set({
      [SELECTION_TRANSLATE_STORAGE_KEY]: info.checked === true,
    });
    return;
  }
  const targetTab =
    tab?.url || !info?.pageUrl ? tab : { ...(tab || {}), url: info.pageUrl };
  if (info.menuItemId === PAGE_MENU_ID) {
    void captureTab(targetTab, info.selectionText ?? "");
    return;
  }
  if (info.menuItemId === IMAGE_MENU_ID) {
    void captureImage(info, targetTab);
  }
});

chrome.commands.onCommand.addListener((command) => {
  const capture = {
    "capture-current-page": captureTab,
    "capture-clipboard-link": captureClipboardLink,
  }[command];
  if (!capture) {
    return;
  }
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    void capture(tabs?.[0]);
  });
});

chrome.notifications.onButtonClicked.addListener((notificationId, buttonIndex) => {
  if (
    !isCaptureNotificationId(notificationId) ||
    !lastCapturedMemo ||
    lastCapturedMemo.notificationId !== notificationId
  ) {
    return;
  }
  if (buttonIndex === 0 && !lastCapturedMemo.deduplicated) {
    // 按钮 0 是“撤销”，去重收藏没有该按钮。
    void undoLastCapture(notificationId);
    return;
  }
  openMemoIsleFromNotification(notificationId);
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (
    !isCaptureNotificationId(notificationId) ||
    lastCapturedMemo?.notificationId !== notificationId
  ) {
    return;
  }
  openMemoIsleFromNotification(notificationId);
});
