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

async function fetchWithTimeout(url, options = {}, timeoutMs) {
  if (typeof AbortController !== "function" || !timeoutMs) {
    return fetch(url, options);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
