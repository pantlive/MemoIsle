// 离屏文档：只在扩展后台请求时把剪贴板粘进文本框读一次。
// 离屏文档没有焦点，navigator.clipboard.readText() 会失败，所以用 execCommand。
const clipboardSink = document.querySelector("#clipboard-sink");

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // 内容脚本（带 sender.tab）和其他扩展都不能读剪贴板。
  if (
    sender?.id !== chrome.runtime.id ||
    sender.tab ||
    message?.type !== "read-clipboard-text"
  ) {
    return false;
  }
  clipboardSink.value = "";
  clipboardSink.focus();
  const pasted = document.execCommand("paste");
  const text = clipboardSink.value;
  // 读完立刻清空，不在页面里留剪贴板原文。
  clipboardSink.value = "";
  sendResponse(pasted ? { ok: true, text } : { ok: false });
  return false;
});
