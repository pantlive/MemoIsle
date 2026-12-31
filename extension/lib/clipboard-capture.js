// 快捷键收藏剪贴板链接。提示与收藏流程复用 background.js 里的函数。
const CLIPBOARD_DOCUMENT_PATH = "offscreen.html";
// 与服务端 source_url 的字段上限一致。
const MAX_CLIPBOARD_URL_LENGTH = 2048;
// 遇到空白、双引号、尖括号和中文标点时认为链接结束。
// 半角单引号可能是路径本身的一部分（如 Schrödinger's），不在这里截断。
const CLIPBOARD_URL_PATTERN =
  /https?:\/\/[^\s\u200b"`<>，。、；：！？（）【】《》〈〉「」『』〔〕［］｛｝“”‘’…｜]+/i;
// 一眼可辨的闭合单引号：后面不是路径字符，或紧跟 HTML 属性名。
const CLOSING_SINGLE_QUOTE_PATTERN =
  /'(?=\/?$|[^A-Za-z0-9/_~%-]|[A-Za-z_:-]+=)/;
// 紧挨着前文的下一个链接；写在路径或参数里的网址（如 ?u=https://）不算。
const NEXT_URL_PATTERN = /(?<![=/?&#:])https?:\/\//i;
let clipboardCaptureRunning = false;

// 去掉链接末尾的英文标点和落单的右括号，保留路径里成对的括号。
function trimClipboardUrlTail(candidate) {
  const excess = {};
  for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]]) {
    excess[close] = candidate.split(close).length - candidate.split(open).length;
  }
  let end = candidate.length;
  while (end > 0) {
    const last = candidate[end - 1];
    if (excess[last] > 0) {
      excess[last] -= 1;
    } else if (!".,;:!?'".includes(last)) {
      break;
    }
    end -= 1;
  }
  return candidate.slice(0, end);
}

// 链接由单引号包裹时，在闭合引号处截断，同时尽量保留路径里的撇号。
function cutAtClosingQuote(candidate) {
  let quoted = candidate;
  // 后面还粘着另一个链接时，只在它之前找闭合引号。
  const next = candidate.slice(1).search(NEXT_URL_PATTERN) + 1;
  if (next > 0 && candidate.slice(0, next).includes("'")) {
    quoted = candidate.slice(0, next);
    // 末尾的引号是下一个链接的开引号；只有这一个引号时它才是闭合引号。
    if (quoted.indexOf("'") < quoted.length - 1 && quoted.endsWith("'")) {
      quoted = quoted.slice(0, -1);
    }
  }
  // 引号后面直接跟英文时无法按字符区分，取最后一个单引号。
  let end = quoted.search(CLOSING_SINGLE_QUOTE_PATTERN);
  if (end < 0) {
    end = quoted.lastIndexOf("'");
  }
  return end < 0 ? quoted : quoted.slice(0, end);
}

// 从分享文本里取第一个 HTTP(S) 链接；没有时返回空串，不猜测无协议的域名。
function extractClipboardUrl(text) {
  const source = String(text || "").trim();
  const match = source.match(CLIPBOARD_URL_PATTERN);
  if (!match) {
    return "";
  }
  const candidate =
    source[match.index - 1] === "'" ? cutAtClosingQuote(match[0]) : match[0];
  try {
    // 与标签页网址同一种写法，避免中文路径和「收藏当前页」的结果判不成重复。
    return new URL(trimClipboardUrlTail(candidate)).href;
  } catch {
    return "";
  }
}

async function closeClipboardDocument() {
  try {
    await chrome.offscreen.closeDocument();
  } catch {
    // 本来就没有打开的离屏文档。
  }
}

// 后台 service worker 没有 DOM，只能借离屏文档执行一次粘贴。
async function readClipboardText() {
  if (!chrome.offscreen?.createDocument) {
    throw new Error("offscreen_unavailable");
  }
  await closeClipboardDocument();
  try {
    await chrome.offscreen.createDocument({
      url: CLIPBOARD_DOCUMENT_PATH,
      reasons: ["CLIPBOARD"],
      justification: "按下收藏快捷键时读取剪贴板里的链接",
    });
    const response = await chrome.runtime.sendMessage({
      type: "read-clipboard-text",
    });
    if (!response?.ok) {
      throw new Error("clipboard_read_failed");
    }
    return String(response.text || "");
  } finally {
    await closeClipboardDocument();
  }
}

// chrome:// 等页面无法显示页内提示，因此同时给角标和系统通知。提示里不带剪贴板原文。
async function reportClipboardProblem(tab, title, message) {
  await setCaptureBadge("!", 4_000);
  await showPageToast(tab?.id, "error", title, message);
  await createCaptureNotification(`memoisle-clipboard-notice-${Date.now()}`, {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title,
    message,
  });
}

async function captureClipboardLink(tab) {
  // 连按快捷键时只处理第一次，避免并发读剪贴板和重复提交。
  if (clipboardCaptureRunning) {
    return;
  }
  clipboardCaptureRunning = true;
  try {
    let text;
    try {
      text = await readClipboardText();
    } catch {
      await reportClipboardProblem(
        tab,
        "无法读取剪贴板",
        "请确认扩展已获得剪贴板权限，重新加载扩展后再试。",
      );
      return;
    }
    const url = extractClipboardUrl(text);
    if (!url) {
      await reportClipboardProblem(
        tab,
        "剪贴板里没有链接",
        "请先复制以 http:// 或 https:// 开头的链接，再按快捷键。",
      );
      return;
    }
    if (url.length > MAX_CLIPBOARD_URL_LENGTH) {
      await reportClipboardProblem(
        tab,
        "链接过长",
        `链接超过 ${MAX_CLIPBOARD_URL_LENGTH} 个字符，无法收藏。`,
      );
      return;
    }
    if (!isSupportedPage(url)) {
      await reportClipboardProblem(
        tab,
        "该链接不支持收藏",
        "只能收藏公网 HTTP(S) 链接，本机和内网地址不支持。",
      );
      return;
    }
    // 标题和选中文本传空，避免把当前页面的内容记到剪贴板链接上。
    await captureTab({ id: tab?.id, url, title: "" }, "");
  } finally {
    clipboardCaptureRunning = false;
  }
}
