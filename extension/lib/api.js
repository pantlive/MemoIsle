const ACCESS_TOKEN_STORAGE_KEY = "memoisle_access_token";

async function readAccessToken() {
  const stored = await chrome.storage.local.get(ACCESS_TOKEN_STORAGE_KEY);
  const accessToken = stored?.[ACCESS_TOKEN_STORAGE_KEY];
  if (typeof accessToken !== "string" || !accessToken.trim()) {
    return null;
  }
  return accessToken.trim();
}

async function requestHeaders() {
  const headers = { "Content-Type": "application/json" };
  const accessToken = await readAccessToken();
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  return headers;
}

// 可选的响应处理也受超时约束，防止服务发出响应头后一直不返回正文。
async function fetchWithTimeout(url, options = {}, timeoutMs, consume = null) {
  if (typeof AbortController !== "function" || !timeoutMs) {
    const response = await fetch(url, options);
    return consume ? consume(response) : response;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    return consume ? await consume(response) : response;
  } finally {
    clearTimeout(timer);
  }
}
