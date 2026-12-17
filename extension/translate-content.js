(() => {
const TRANSLATE_HOST_ID = "memoisle-translate-host";
const TRANSLATE_ICON_SIZE = 28;
const TRANSLATE_CARD_WIDTH = 320;
const MAX_TRANSLATE_TEXT_LENGTH = 2000;
const SELECTION_TRANSLATE_STORAGE_KEY = "selectionTranslateEnabled";
const INSTANCE_ATTRIBUTE = "data-memoisle-translate";
const INSTANCE_TOKEN = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const rootElement = document.documentElement;

if (!rootElement) {
  return;
}

rootElement.setAttribute(INSTANCE_ATTRIBUTE, INSTANCE_TOKEN);

let selectionTranslateEnabled = true;
let translateHost = null;
let translateShadow = null;
let translateText = "";
let translateRect = null;
let translateMode = "hidden";
let translateRequestSeq = 0;
let pointerIsDown = false;
let selectionRefreshTimer = null;
let storageChangeListener = null;
let stopped = false;

function isCurrentInstance() {
  if (stopped) {
    return false;
  }
  try {
    return (
      rootElement.getAttribute(INSTANCE_ATTRIBUTE) === INSTANCE_TOKEN &&
      typeof chrome !== "undefined" &&
      Boolean(chrome.runtime?.id)
    );
  } catch {
    return false;
  }
}

function clearSelectionRefreshTimer() {
  if (selectionRefreshTimer !== null) {
    window.clearTimeout(selectionRefreshTimer);
    selectionRefreshTimer = null;
  }
}

function stopInstance() {
  if (stopped) {
    return;
  }
  stopped = true;
  clearSelectionRefreshTimer();
  document.removeEventListener("selectionchange", onSelectionChange, true);
  window.removeEventListener("pointerdown", onPointerDown, true);
  window.removeEventListener("pointerup", onPointerUp, true);
  window.removeEventListener("mouseup", onMouseUp, true);
  window.removeEventListener("keyup", onKeyUp, true);
  window.removeEventListener("keydown", onKeyDown, true);
  window.removeEventListener("mousedown", onMouseDown, true);
  window.removeEventListener("scroll", onScroll, true);
  if (storageChangeListener) {
    try {
      chrome.storage?.onChanged?.removeListener?.(storageChangeListener);
    } catch {
      // 扩展上下文失效时不再保留存储监听器。
    }
    storageChangeListener = null;
  }
  removeTranslateHost();
  if (rootElement.getAttribute(INSTANCE_ATTRIBUTE) === INSTANCE_TOKEN) {
    rootElement.removeAttribute(INSTANCE_ATTRIBUTE);
  }
}

function requireCurrentInstance() {
  if (isCurrentInstance()) {
    return true;
  }
  stopInstance();
  return false;
}

function isEditableNode(node) {
  let current = node;
  while (current && current !== document && current !== document.documentElement) {
    if (current.nodeType === 1) {
      const tag = current.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        return true;
      }
      if (current.isContentEditable) {
        return true;
      }
    }
    current = current.parentElement || current.parentNode;
  }
  return false;
}

function eventFromTranslateHost(event) {
  return Boolean(translateHost) && event.target === translateHost;
}

function readPageSelection() {
  const selection = window.getSelection?.();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }
  const text = String(selection.toString() || "").trim();
  if (!text || text.length > MAX_TRANSLATE_TEXT_LENGTH) {
    return null;
  }
  if (
    isEditableNode(selection.anchorNode) ||
    isEditableNode(selection.focusNode) ||
    isEditableNode(document.activeElement)
  ) {
    return null;
  }
  if (translateShadow && selection.anchorNode?.getRootNode?.() === translateShadow) {
    return null;
  }
  const range = selection.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0 && text.length > 0)) {
    const clientRects = range.getClientRects();
    const fallback = clientRects[clientRects.length - 1];
    if (!fallback) {
      return null;
    }
    return { text, rect: fallback };
  }
  return { text, rect };
}

function removeTranslateHost() {
  clearSelectionRefreshTimer();
  translateRequestSeq += 1;
  translateMode = "hidden";
  translateText = "";
  translateRect = null;
  if (translateHost) {
    translateHost.remove();
    translateHost = null;
    translateShadow = null;
  }
}

function ensureTranslateHost() {
  if (translateHost?.isConnected) {
    return;
  }
  const container = document.body || document.documentElement;
  if (!container) {
    return;
  }
  const existing = document.getElementById(TRANSLATE_HOST_ID);
  if (existing) {
    existing.remove();
  }
  translateHost = document.createElement("div");
  translateHost.id = TRANSLATE_HOST_ID;
  translateHost.style.cssText =
    "all:initial;position:fixed;z-index:2147483646;display:block;pointer-events:none;";
  translateShadow =
    typeof translateHost.attachShadow === "function"
      ? translateHost.attachShadow({ mode: "closed" })
      : translateHost;
  container.appendChild(translateHost);
}

function positionTranslateHost(rect, width, height) {
  if (!translateHost || !rect) {
    return;
  }
  const left = Math.min(
    Math.max(8, rect.right + 4),
    Math.max(8, window.innerWidth - width - 8),
  );
  const top = Math.min(
    Math.max(8, rect.bottom + 6),
    Math.max(8, window.innerHeight - height - 8),
  );
  translateHost.style.left = `${Math.round(left)}px`;
  translateHost.style.top = `${Math.round(top)}px`;
}

function applyButtonChrome(button, variant) {
  if (variant === "icon") {
    button.style.cssText =
      `pointer-events:auto;width:${TRANSLATE_ICON_SIZE}px;height:${TRANSLATE_ICON_SIZE}px;border:1px solid #177A72;border-radius:999px;background:#E2F2EE;color:#177A72;font:700 13px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;cursor:pointer;box-shadow:0 6px 16px rgba(15,23,42,0.16);padding:0;`;
    return;
  }
  button.style.cssText =
    "pointer-events:auto;border:1px solid #D1D5DB;border-radius:8px;background:#FFFFFF;color:#374151;font:12px/1.2 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;cursor:pointer;padding:4px 8px;";
}

function bindPreserveSelection(element) {
  element.addEventListener("mousedown", (event) => {
    if (!requireCurrentInstance()) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
  element.addEventListener("mouseup", (event) => {
    if (!requireCurrentInstance()) {
      return;
    }
    event.stopPropagation();
  });
}

function showTranslateIcon(rect, text) {
  translateText = text;
  translateRect = rect;
  translateMode = "icon";
  ensureTranslateHost();
  if (!translateHost || !translateShadow) {
    return;
  }
  positionTranslateHost(rect, TRANSLATE_ICON_SIZE, TRANSLATE_ICON_SIZE);
  translateShadow.replaceChildren();
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("aria-label", "翻译选中文字");
  button.textContent = "译";
  applyButtonChrome(button, "icon");
  bindPreserveSelection(button);
  button.addEventListener("click", (event) => {
    if (!requireCurrentInstance()) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    startSelectionTranslate();
  });
  translateShadow.appendChild(button);
}

function cardShell(title) {
  const card = document.createElement("div");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", title);
  card.style.cssText =
    `pointer-events:auto;width:${TRANSLATE_CARD_WIDTH}px;max-width:calc(100vw - 16px);padding:12px 12px 10px;border-radius:12px;background:#FFFFFF;color:#111827;border:1px solid #E5E7EB;border-left:4px solid #177A72;box-shadow:0 10px 25px rgba(15,23,42,0.16);box-sizing:border-box;font:13px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;`;
  return card;
}

function renderTranslateCard(view) {
  ensureTranslateHost();
  if (!translateHost || !translateShadow) {
    return;
  }
  const rect = translateRect || { right: 12, bottom: 12 };
  positionTranslateHost(rect, TRANSLATE_CARD_WIDTH, 160);
  translateShadow.replaceChildren();
  const card = cardShell(view.kind === "error" ? "翻译失败" : "翻译");
  const source = document.createElement("div");
  source.textContent = view.text;
  source.style.cssText =
    "font-weight:600;color:#111827;word-break:break-word;max-height:4.5em;overflow:hidden;";
  card.appendChild(source);

  if (view.kind === "loading") {
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.textContent = "正在翻译…";
    status.style.cssText = "margin-top:8px;color:#4B5563;";
    card.appendChild(status);
  } else if (view.kind === "error") {
    const status = document.createElement("div");
    status.setAttribute("role", "alert");
    status.textContent = view.message;
    status.style.cssText = "margin-top:8px;color:#DC2626;word-break:break-word;";
    card.appendChild(status);
  } else if (view.result) {
    const result = view.result;
    if (typeof result.phonetic === "string" && result.phonetic.trim()) {
      const phonetic = document.createElement("div");
      phonetic.textContent = result.phonetic;
      phonetic.style.cssText = "margin-top:4px;color:#6B7280;font-size:12px;";
      card.appendChild(phonetic);
    }
    const translation = document.createElement("div");
    translation.textContent = String(result.translation || "");
    translation.style.cssText =
      "margin-top:8px;color:#111827;white-space:pre-wrap;word-break:break-word;max-height:12em;overflow:auto;";
    card.appendChild(translation);
    if (Array.isArray(result.senses)) {
      for (const sense of result.senses.slice(0, 8)) {
        if (!sense || typeof sense.definition !== "string" || !sense.definition.trim()) {
          continue;
        }
        const item = document.createElement("div");
        const pos = typeof sense.part_of_speech === "string" && sense.part_of_speech.trim()
          ? `${sense.part_of_speech} `
          : "";
        item.textContent = `${pos}${sense.definition}`.trim();
        item.style.cssText = "margin-top:6px;color:#374151;font-size:12px;word-break:break-word;";
        card.appendChild(item);
      }
    }
  }

  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:10px;";
  if (view.kind === "result" && view.result?.translation) {
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.textContent = "复制";
    applyButtonChrome(copyButton, "action");
    bindPreserveSelection(copyButton);
    copyButton.addEventListener("click", (event) => {
      if (!requireCurrentInstance()) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void copyTranslation(String(view.result.translation), copyButton);
    });
    actions.appendChild(copyButton);
  }
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.textContent = "关闭";
  closeButton.setAttribute("aria-label", "关闭翻译");
  applyButtonChrome(closeButton, "action");
  bindPreserveSelection(closeButton);
  closeButton.addEventListener("click", (event) => {
    if (!requireCurrentInstance()) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    removeTranslateHost();
  });
  actions.appendChild(closeButton);
  card.appendChild(actions);
  translateShadow.appendChild(card);
}

async function copyTranslation(value, button) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const input = document.createElement("textarea");
    input.value = value;
    input.setAttribute("readonly", "");
    input.style.cssText = "position:fixed;left:-9999px;top:0;";
    document.body.appendChild(input);
    input.select();
    try {
      document.execCommand("copy");
    } catch {
      // 页面禁止复制时保持原按钮文案。
    }
    input.remove();
  }
  button.textContent = "已复制";
  window.setTimeout(() => {
    if (button.isConnected) {
      button.textContent = "复制";
    }
  }, 1200);
}

function startSelectionTranslate() {
  if (!requireCurrentInstance()) {
    return;
  }
  const text = translateText;
  if (!text) {
    return;
  }
  const seq = (translateRequestSeq += 1);
  translateMode = "loading";
  renderTranslateCard({ kind: "loading", text });
  try {
    chrome.runtime.sendMessage({ type: "translate-selection", text }, (response) => {
      if (!requireCurrentInstance()) {
        return;
      }
      if (seq !== translateRequestSeq) {
        return;
      }
      if (chrome.runtime?.lastError) {
        translateMode = "error";
        renderTranslateCard({
          kind: "error",
          text,
          message: "翻译失败，请稍后重试",
        });
        return;
      }
      if (!response?.ok) {
        translateMode = "error";
        renderTranslateCard({
          kind: "error",
          text,
          message: response?.message || "翻译失败，请稍后重试",
        });
        return;
      }
      translateMode = "result";
      renderTranslateCard({ kind: "result", text, result: response.result });
    });
  } catch {
    stopInstance();
  }
}

function refreshTranslateIcon() {
  if (!requireCurrentInstance()) {
    return;
  }
  if (!selectionTranslateEnabled) {
    removeTranslateHost();
    return;
  }
  if (translateMode === "loading" || translateMode === "result" || translateMode === "error") {
    return;
  }
  const picked = readPageSelection();
  if (!picked) {
    if (translateMode === "icon") {
      removeTranslateHost();
    }
    return;
  }
  showTranslateIcon(picked.rect, picked.text);
}

function scheduleSelectionRefresh(delay = 250) {
  clearSelectionRefreshTimer();
  let completed = false;
  const timerId = window.setTimeout(() => {
    completed = true;
    selectionRefreshTimer = null;
    if (!requireCurrentInstance() || pointerIsDown) {
      return;
    }
    refreshTranslateIcon();
  }, delay);
  selectionRefreshTimer = completed ? null : timerId;
}

function handlePointerDown(event) {
  if (eventFromTranslateHost(event)) {
    return;
  }
  pointerIsDown = true;
  clearSelectionRefreshTimer();
  if (translateMode !== "hidden") {
    removeTranslateHost();
  }
}

function handlePointerUp(event) {
  if (eventFromTranslateHost(event)) {
    return;
  }
  pointerIsDown = false;
  scheduleSelectionRefresh();
}

function handleMouseUp(event) {
  if (eventFromTranslateHost(event)) {
    return;
  }
  window.setTimeout(() => {
    if (requireCurrentInstance()) {
      refreshTranslateIcon();
    }
  }, 0);
}

function handleKeyUp(event) {
  if (event.key === "Escape") {
    return;
  }
  window.setTimeout(() => {
    if (requireCurrentInstance()) {
      refreshTranslateIcon();
    }
  }, 0);
}

function handleKeyDown(event) {
  if (event.key === "Escape") {
    removeTranslateHost();
  }
}

function handleMouseDown(event) {
  if (eventFromTranslateHost(event)) {
    return;
  }
  if (translateMode !== "hidden") {
    removeTranslateHost();
  }
}

function handleScroll(event) {
  if (eventFromTranslateHost(event)) {
    return;
  }
  if (translateMode !== "hidden") {
    removeTranslateHost();
  }
}

function applySelectionTranslateEnabled(value) {
  if (!requireCurrentInstance()) {
    return;
  }
  selectionTranslateEnabled = value !== false;
  if (!selectionTranslateEnabled) {
    removeTranslateHost();
  }
}

function onSelectionChange() {
  if (!requireCurrentInstance() || pointerIsDown) {
    return;
  }
  scheduleSelectionRefresh();
}

function onPointerDown(event) {
  if (requireCurrentInstance()) {
    handlePointerDown(event);
  }
}

function onPointerUp(event) {
  if (requireCurrentInstance()) {
    handlePointerUp(event);
  }
}

function onMouseUp(event) {
  if (requireCurrentInstance()) {
    handleMouseUp(event);
  }
}

function onKeyUp(event) {
  if (requireCurrentInstance()) {
    handleKeyUp(event);
  }
}

function onKeyDown(event) {
  if (requireCurrentInstance()) {
    handleKeyDown(event);
  }
}

function onMouseDown(event) {
  if (requireCurrentInstance()) {
    handleMouseDown(event);
  }
}

function onScroll(event) {
  if (requireCurrentInstance()) {
    handleScroll(event);
  }
}

document.addEventListener("selectionchange", onSelectionChange, true);
window.addEventListener("pointerdown", onPointerDown, true);
window.addEventListener("pointerup", onPointerUp, true);
window.addEventListener("mouseup", onMouseUp, true);
window.addEventListener("keyup", onKeyUp, true);
window.addEventListener("keydown", onKeyDown, true);
window.addEventListener("mousedown", onMouseDown, true);
window.addEventListener("scroll", onScroll, true);

if (chrome.storage?.sync?.get) {
  void chrome.storage.sync.get([SELECTION_TRANSLATE_STORAGE_KEY]).then((stored) => {
    if (requireCurrentInstance()) {
      applySelectionTranslateEnabled(stored?.[SELECTION_TRANSLATE_STORAGE_KEY]);
    }
  }).catch(() => {});
}

if (chrome.storage?.onChanged?.addListener) {
  storageChangeListener = (changes, area) => {
    if (!requireCurrentInstance()) {
      return;
    }
    if (area !== "sync" || !changes[SELECTION_TRANSLATE_STORAGE_KEY]) {
      return;
    }
    applySelectionTranslateEnabled(changes[SELECTION_TRANSLATE_STORAGE_KEY].newValue);
  };
  chrome.storage.onChanged.addListener(storageChangeListener);
}
})();
