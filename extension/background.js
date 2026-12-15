importScripts(
  "lib/config.js",
  "lib/api.js",
  "lib/history-sync.js",
  "lib/bookmark-sync.js",
  "lib/image-capture.js",
);

const MAX_SELECTED_TEXT_LENGTH = 10000;
const CAPTURE_NOTIFICATION_ID = "memoisle-capture-result";
const PAGE_MENU_ID = "memoisle-capture-page";
let tabSyncTimer = null;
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
    parts[0] === 10 ||
    parts[0] === 127 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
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
      hostname === "::1" ||
      hostname.startsWith("fc") ||
      hostname.startsWith("fd") ||
      hostname.startsWith("fe80:")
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

async function captureTab(tab, selectedTextOverride = null) {
  const config = await readConfig();
  if (!tab?.url || !isSupportedPage(tab.url)) {
    await openWebCapture(config, null, "unsupported_page");
    return;
  }

  // 标签页快照独立刷新，慢请求不应阻塞用户明确触发的收藏。
  void syncOpenTabs(config);

  const headers = await requestHeaders();
  if (!headers.Authorization) {
    // 还没有同步过登录凭证时，直接打开 Web 引导登录。
    await openWebCapture(config, null, "not_authenticated");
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
      await openWebCapture(config, null, "not_authenticated");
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
      await openWebCapture(config, null, errorCode);
      return;
    }
    const memo = await response.json();
    const duplicated =
      normalizeClientId(memo.client_id) !== normalizeClientId(clientId);
    await showCaptureResult(config, tab, memo, duplicated, selectedText);
  } catch {
    await openWebCapture(config, null, "connection_failed", config.apiBaseUrl);
  }
}

async function setCaptureBadge(text) {
  try {
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color: "#4A90D9" });
  } catch {
    // 角标更新失败不影响收藏结果本身。
  }
}

async function showCaptureResult(
  config,
  tab,
  memo,
  deduplicated,
  selectedText = "",
) {
  lastCapturedMemo = {
    id: memo.id,
    version: memo.version,
    deduplicated,
  };
  const pageTitle = (tab.title || tab.url).trim();
  const noticeMessage = selectedText
    ? `选中文本：${selectedText.slice(0, 70)}`
    : pageTitle;
  const notice = {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title: deduplicated
      ? "网页已在资料库中"
      : selectedText
        ? "已摘录到 MemoIsle"
        : "已收藏到 MemoIsle",
    message: noticeMessage.slice(0, 80),
    buttons: deduplicated
      ? [{ title: "查看资料" }]
      : [{ title: "撤销" }, { title: "查看资料" }],
  };
  try {
    // 通知失败或系统禁用时静默降级，角标仍会提示收藏结果。
    await new Promise((resolve) => {
      chrome.notifications.create(CAPTURE_NOTIFICATION_ID, notice, resolve);
    });
  } catch {
    // 忽略通知异常，不影响收藏结果。
  }
  await setCaptureBadge(deduplicated ? "=" : "✓");
  setTimeout(() => void setCaptureBadge(""), 3_000);
}

async function undoLastCapture() {
  const target = lastCapturedMemo;
  if (!target || target.deduplicated) {
    return;
  }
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
      await setCaptureBadge("↩");
      setTimeout(() => void setCaptureBadge(""), 3_000);
    }
  } catch {
    // 撤销失败时保留通知，用户仍可在资料库中手动处理。
  }
  chrome.notifications.clear(CAPTURE_NOTIFICATION_ID);
  lastCapturedMemo = null;
}

function openMemoIsleFromNotification() {
  chrome.notifications.clear(CAPTURE_NOTIFICATION_ID);
  void readConfig().then((config) => openWebCapture(config, null, null));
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

chrome.runtime.onInstalled.addListener(() => {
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
  if (info.menuItemId === PAGE_MENU_ID) {
    void captureTab(tab, info.selectionText ?? "");
    return;
  }
  if (info.menuItemId === IMAGE_MENU_ID) {
    void captureImage(info, tab);
  }
});

chrome.commands.onCommand.addListener((command) => {
  if (command !== "capture-current-page") {
    return;
  }
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    void captureTab(tab);
  });
});

chrome.notifications.onButtonClicked.addListener((notificationId, buttonIndex) => {
  if (notificationId !== CAPTURE_NOTIFICATION_ID || !lastCapturedMemo) {
    return;
  }
  if (buttonIndex === 0 && !lastCapturedMemo.deduplicated) {
    // 按钮 0 是“撤销”，去重收藏没有该按钮。
    void undoLastCapture();
    return;
  }
  openMemoIsleFromNotification();
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (notificationId === CAPTURE_NOTIFICATION_ID) {
    openMemoIsleFromNotification();
  }
});
