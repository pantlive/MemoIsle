import type {
  AuthProvidersResponse,
  InvitationCreateResponse,
  InvitationStatus,
  AuthProvider,
  AuthSession,
  AuthUser,
  EmailRegisterResponse,
  Memo,
  WordImportResponse,
} from "../types";
import { t, type MessageKey } from "../i18n";
import { en } from "../locales/en";

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "/api/v1";
const ACCESS_TOKEN_STORAGE_KEY = "memoisle_access_token";
const EXTENSION_MESSAGE_SOURCE = "memoisle-web";
const EXTENSION_RESPONSE_SOURCE = "memoisle-extension";
const REQUEST_WEB_CONTEXT_MESSAGE = "request-web-context";
const WEB_CONTEXT_MESSAGE = "web-context";
const REQUEST_EXTENSION_INFO_MESSAGE = "request-extension-info";
const EXTENSION_INFO_MESSAGE = "extension-info";
const ACCESS_TOKEN_SYNCED_MESSAGE = "access-token-synced";
const EXTENSION_INFO_TIMEOUT_MS = 1_500;

// 扩展按这个地址回连 API。开发时 Vite 会把 /api 代理到真实后端，
// 所以本地端口由启动器改到 5174/5175 也不会让扩展连错地址。
function extensionApiBaseUrl(): string | null {
  try {
    const resolved = new URL(API_BASE_URL, window.location.origin);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return resolved.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

function notifyBrowserExtension(
  accessToken: string | null,
  requestId?: string,
): void {
  // 扩展内容脚本只在 MemoIsle 页面接收此消息，token 不进入 URL 或服务端日志。
  window.postMessage(
    {
      source: EXTENSION_MESSAGE_SOURCE,
      type: "set-access-token",
      accessToken,
      requestId,
      webOrigin: window.location.origin,
      apiBaseUrl: extensionApiBaseUrl(),
    },
    window.location.origin,
  );
}

function notifyBrowserExtensionWebContext(): void {
  window.postMessage(
    {
      source: EXTENSION_MESSAGE_SOURCE,
      type: WEB_CONTEXT_MESSAGE,
      webOrigin: window.location.origin,
      apiBaseUrl: extensionApiBaseUrl(),
    },
    window.location.origin,
  );
}

// 扩展内容脚本注入后会询问当前地址，网页先回答，未登录也能回答。
window.addEventListener("message", (event) => {
  if (
    event.source !== window ||
    event.origin !== window.location.origin ||
    event.data?.source !== EXTENSION_RESPONSE_SOURCE ||
    event.data.type !== REQUEST_WEB_CONTEXT_MESSAGE
  ) {
    return;
  }
  notifyBrowserExtensionWebContext();
});

export function getAccessToken(): string | null {
  return window.localStorage.getItem(ACCESS_TOKEN_STORAGE_KEY);
}

export function setAccessToken(token: string): void {
  window.localStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, token);
  notifyBrowserExtension(token);
}

export function clearAccessToken(): void {
  window.localStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
  notifyBrowserExtension(null);
}

export async function syncBrowserExtension(): Promise<boolean> {
  const accessToken = getAccessToken();
  if (!accessToken) {
    return false;
  }
  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (connected: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeoutId);
      window.removeEventListener("message", handleMessage);
      resolve(connected);
    };
    const handleMessage = (event: MessageEvent): void => {
      if (
        event.source !== window ||
        event.origin !== window.location.origin ||
        event.data?.source !== EXTENSION_RESPONSE_SOURCE ||
        event.data.type !== ACCESS_TOKEN_SYNCED_MESSAGE ||
        event.data.requestId !== requestId
      ) {
        return;
      }
      finish(event.data.ok === true);
    };
    const timeoutId = window.setTimeout(() => finish(false), 3_000);
    window.addEventListener("message", handleMessage);
    notifyBrowserExtension(accessToken, requestId);
  });
}

export async function detectBrowserExtensionVersion(): Promise<string | "legacy" | null> {
  const requestId = crypto.randomUUID();
  const response = await new Promise<{ received: boolean; version: string | null }>(
    (resolve) => {
      let settled = false;
      const finish = (received: boolean, version: string | null = null): void => {
        if (settled) {
          return;
        }
        settled = true;
        window.clearTimeout(timeoutId);
        window.removeEventListener("message", handleMessage);
        resolve({ received, version });
      };
      const handleMessage = (event: MessageEvent): void => {
        if (
          event.source !== window ||
          event.origin !== window.location.origin ||
          event.data?.source !== EXTENSION_RESPONSE_SOURCE ||
          event.data.type !== EXTENSION_INFO_MESSAGE ||
          event.data.requestId !== requestId
        ) {
          return;
        }
        finish(
          true,
          typeof event.data.version === "string" ? event.data.version : null,
        );
      };
      const timeoutId = window.setTimeout(
        () => finish(false),
        EXTENSION_INFO_TIMEOUT_MS,
      );
      window.addEventListener("message", handleMessage);
      window.postMessage(
        {
          source: EXTENSION_MESSAGE_SOURCE,
          type: REQUEST_EXTENSION_INFO_MESSAGE,
          requestId,
        },
        window.location.origin,
      );
    },
  );

  if (response.received) {
    return response.version;
  }
  if (!getAccessToken()) {
    return null;
  }
  return (await syncBrowserExtension()) ? "legacy" : null;
}

// 保存设置后只通知扩展清理缓存，配置由扩展使用自己的登录状态重新获取。
export function invalidateExtensionModelConfig(): void {
  window.postMessage(
    { source: EXTENSION_MESSAGE_SOURCE, type: "local-config-changed" },
    window.location.origin,
  );
}

export function testLocalModelViaExtension(
  baseUrl: string,
  model: string,
): Promise<{ ok: boolean; message: string }> {
  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    let started = false;
    const finish = (ok: boolean, message: string): void => {
      window.clearTimeout(timer);
      window.removeEventListener("message", receive);
      resolve({ ok, message });
    };
    const receive = (event: MessageEvent): void => {
      const data = event.data;
      if (
        event.source !== window || event.origin !== window.location.origin ||
        data?.source !== EXTENSION_RESPONSE_SOURCE || data.requestId !== requestId
      ) return;
      if (data.type === "local-model-test-started" && !started) {
        // 扩展已接收请求，等待本机模型完成推理。
        started = true;
        window.clearTimeout(timer);
        timer = window.setTimeout(() => finish(false, t("本机连接测试超时")), 25_000);
      } else if (data.type === "local-model-test-result") {
        if (data.ok === true) {
          finish(true, t("本机模型连接成功。测试不会保存修改。"));
        } else {
          const key = data.message;
          finish(false, typeof key === "string" && Object.hasOwn(en, key)
            ? t(key as MessageKey) : t("无法连接本机模型，请检查服务是否启动"));
        }
      }
    };
    let timer = window.setTimeout(
      () => finish(false, t("需要安装 MemoIsle 扩展，已安装请更新并刷新页面。")),
      EXTENSION_INFO_TIMEOUT_MS,
    );
    window.addEventListener("message", receive);
    window.postMessage(
      { source: EXTENSION_MESSAGE_SOURCE, type: "test-local-model", requestId, base_url: baseUrl, model },
      window.location.origin,
    );
  });
}

export function listLocalModelsViaExtension(
  baseUrl: string,
): Promise<{ ok: boolean; models: string[]; message: string }> {
  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    let started = false;
    const finish = (ok: boolean, models: string[], message: string): void => {
      window.clearTimeout(timer);
      window.removeEventListener("message", receive);
      resolve({ ok, models, message });
    };
    const receive = (event: MessageEvent): void => {
      const data = event.data;
      if (
        event.source !== window || event.origin !== window.location.origin ||
        data?.source !== EXTENSION_RESPONSE_SOURCE || data.requestId !== requestId
      ) return;
      if (data.type === "local-models-started" && !started) {
        started = true;
        window.clearTimeout(timer);
        timer = window.setTimeout(() => finish(false, [], t("获取本机模型列表超时")), 8_000);
      } else if (data.type === "local-models-result") {
        if (data.ok === true) {
          const models = Array.isArray(data.models)
            ? data.models.filter((item: unknown): item is string => typeof item === "string")
            : [];
          finish(true, models, "");
        } else {
          const key = data.message;
          finish(false, [], typeof key === "string" && Object.hasOwn(en, key)
            ? t(key as MessageKey) : t("获取本机模型列表失败，请检查地址"));
        }
      }
    };
    let timer = window.setTimeout(
      () => finish(false, [], t("需要安装 MemoIsle 扩展，已安装请更新并刷新页面。")),
      EXTENSION_INFO_TIMEOUT_MS,
    );
    window.addEventListener("message", receive);
    window.postMessage(
      { source: EXTENSION_MESSAGE_SOURCE, type: "list-local-models", requestId, base_url: baseUrl },
      window.location.origin,
    );
  });
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly current?: Memo;

  constructor(message: string, status: number, code?: string, current?: Memo) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.current = current;
  }
}

export function readApiErrorDetail(
  detail: string | { message?: string } | Array<{ msg?: string }> | undefined,
  fallback: string,
): string {
  if (typeof detail === "string") {
    return detail;
  }
  if (Array.isArray(detail)) {
    const msg = detail.find((item) => typeof item?.msg === "string")?.msg;
    return msg ? msg.replace(/^Value error, /, "") : fallback;
  }
  if (detail && typeof detail.message === "string") {
    return detail.message;
  }
  return fallback;
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (import.meta.env.DEV && /^\/api\//.test(path)) {
    // API_BASE_URL 默认就是 /api/v1，调用方再写一遍会变成
    // /api/v1/api/v1/...，而 tsc 与打包都不会报错，只有运行时 404。
    // 开发期直接抛错，避免同类问题再次悄悄上线。
    throw new Error(t("路径不要自带 /api 前缀：{path}", { path }));
  }
  const accessToken = getAccessToken();
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    // 密码库授权 Cookie 在跨域部署时也要带上。同源请求本来就会带 Cookie。
    credentials: init?.credentials ?? "include",
    headers: {
      "Content-Type": "application/json",
      "X-MemoIsle-Client": "web",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...init?.headers,
    },
  });

  if (!response.ok) {
    if (response.status === 401) {
      clearAccessToken();
    }
    const payload = (await response.json().catch(() => null)) as {
      detail?: string | {
        message?: string;
        code?: string;
        current?: Memo;
      } | Array<{ msg?: string }>;
    } | null;
    const detail = payload?.detail;
    const message = readApiErrorDetail(detail, t("请求失败（{status}）", { status: response.status }));
    const code = detail && !Array.isArray(detail) && typeof detail === "object"
      ? detail.code
      : undefined;
    const current = detail && !Array.isArray(detail) && typeof detail === "object"
      ? detail.current
      : undefined;
    throw new ApiError(message, response.status, code, current);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

export function authAuthorizationUrl(
  provider: AuthProvider,
  redirectTo: string,
): string {
  const searchParams = new URLSearchParams({ redirect_to: redirectTo });
  return `${API_BASE_URL}/auth/${provider}/authorize?${searchParams}`;
}

export function androidDownloadUrl(): string {
  return `${API_BASE_URL}/android/download`;
}

export async function getAuthProviders(): Promise<AuthProvidersResponse> {
  return request<AuthProvidersResponse>("/auth/providers");
}

export async function devLogin(): Promise<AuthSession> {
  return request<AuthSession>("/auth/dev-login", { method: "POST" });
}

export async function registerWithEmail(
  email: string,
  password: string,
  confirmPassword: string,
  verificationCode: string,
  displayName?: string,
  inviteCode?: string,
): Promise<EmailRegisterResponse> {
  const normalizedInviteCode = inviteCode?.trim();
  return request<EmailRegisterResponse>("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email,
      password,
      confirm_password: confirmPassword,
      verification_code: verificationCode,
      display_name: displayName?.trim() || undefined,
      ...(normalizedInviteCode ? { invite_code: normalizedInviteCode } : {}),
    }),
  });
}

export async function requestVerificationCode(
  email: string,
  inviteCode?: string,
): Promise<void> {
  const normalizedInviteCode = inviteCode?.trim();
  await request<{ status: string }>("/auth/verification-code", {
    method: "POST",
    body: JSON.stringify({
      email,
      ...(normalizedInviteCode ? { invite_code: normalizedInviteCode } : {}),
    }),
  });
}

export async function getInvitations(): Promise<InvitationStatus> {
  return request<InvitationStatus>("/auth/invitations");
}

export async function createInvitation(): Promise<InvitationCreateResponse> {
  return request<InvitationCreateResponse>("/auth/invitations", { method: "POST" });
}

export async function requestEmailVerification(email: string): Promise<void> {
  await request<{ status: string }>("/auth/verify-email/request", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export async function verifyEmailToken(token: string): Promise<void> {
  await request<{ status: string }>("/auth/verify-email", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export async function requestPasswordReset(email: string): Promise<void> {
  await request<{ status: string }>("/auth/password-reset/request", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export async function resetPassword(
  token: string,
  password: string,
  confirmPassword: string,
): Promise<void> {
  await request<{ status: string }>("/auth/password-reset", {
    method: "POST",
    body: JSON.stringify({
      token,
      password,
      confirm_password: confirmPassword,
    }),
  });
}

export async function loginWithEmail(
  email: string,
  password: string,
): Promise<AuthSession> {
  return request<AuthSession>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

export async function changePassword(
  currentPassword: string,
  password: string,
  confirmPassword: string,
): Promise<void> {
  await request<{ status: string }>("/auth/password-change", {
    method: "POST",
    body: JSON.stringify({
      current_password: currentPassword,
      password,
      confirm_password: confirmPassword,
    }),
  });
}

export async function getAuthUser(): Promise<AuthUser> {
  return request<AuthUser>("/auth/me");
}

export type DataExportFormat = "json" | "csv" | "markdown";

export async function downloadUserData(
  format: DataExportFormat = "json",
): Promise<Blob> {
  const accessToken = getAccessToken();
  const response = await fetch(`${API_BASE_URL}/exports/${format}`, {
    headers: {
      Accept: "application/json",
      "X-MemoIsle-Client": "web",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
  });
  if (!response.ok) {
    if (response.status === 401) {
      clearAccessToken();
    }
    const payload = (await response.json().catch(() => null)) as {
      detail?: string;
    } | null;
    throw new ApiError(
      payload?.detail ?? t("数据导出失败（{status}）", { status: response.status }),
      response.status,
    );
  }
  return response.blob();
}

export async function importLibraryData(file: File): Promise<WordImportResponse> {
  const accessToken = getAccessToken();
  const format = file.name.toLowerCase().endsWith(".csv") ? "csv" : "json";
  const response = await fetch(`${API_BASE_URL}/imports?format=${format}`, {
    method: "POST",
    headers: {
      "Content-Type": format === "csv" ? "text/csv" : "application/json",
      "X-MemoIsle-Client": "web",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: file,
  });
  if (!response.ok) {
    if (response.status === 401) {
      clearAccessToken();
    }
    const payload = (await response.json().catch(() => null)) as {
      detail?: string;
    } | null;
    throw new ApiError(
      payload?.detail ?? t("数据导入失败（{status}）", { status: response.status }),
      response.status,
    );
  }
  return (await response.json()) as WordImportResponse;
}

export async function importWords(file: File): Promise<WordImportResponse> {
  // 从 JSON 导出或 CSV 文件导入单词，原始文件内容只发送到当前 API。
  const accessToken = getAccessToken();
  const format = file.name.toLowerCase().endsWith(".csv") ? "csv" : "json";
  const response = await fetch(`${API_BASE_URL}/words/import?format=${format}`, {
    method: "POST",
    headers: {
      "Content-Type": format === "csv" ? "text/csv" : "application/json",
      "X-MemoIsle-Client": "web",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: file,
  });
  if (!response.ok) {
    if (response.status === 401) {
      clearAccessToken();
    }
    const payload = (await response.json().catch(() => null)) as {
      detail?: string;
    } | null;
    throw new ApiError(
      payload?.detail ?? t("单词导入失败（{status}）", { status: response.status }),
      response.status,
    );
  }
  return (await response.json()) as WordImportResponse;
}

export async function logout(): Promise<void> {
  await request<{ revoked: boolean }>("/auth/logout", { method: "POST" });
  clearAccessToken();
}
