import type {
  LedgerCategoryUsage,
  LedgerCurrencyTotal,
  LedgerDailyTotal,
  LedgerEntry,
  LedgerEntryInput,
  LedgerImageDraft,
  LedgerKind,
  LedgerQuickResult,
  LedgerSummary,
  LedgerTagUsage,
} from "../types";
import { t } from "../i18n";
import {
  API_BASE_URL,
  ApiError,
  clearAccessToken,
  getAccessToken,
  request,
} from "./client";

// 记账接口：明文保存，按月份和分类由服务端汇总。
export async function listLedgerEntries(filters: {
  month?: string;
  kind?: LedgerKind;
  category?: string;
  tag?: string;
  query?: string;
  limit?: number;
  offset?: number;
} = {}): Promise<LedgerEntry[]> {
  const params = new URLSearchParams();
  if (filters.month) params.set("month", filters.month);
  if (filters.kind) params.set("kind", filters.kind);
  if (filters.category) params.set("category", filters.category);
  if (filters.tag) params.set("tag", filters.tag);
  if (filters.query) params.set("q", filters.query);
  if (filters.limit) params.set("limit", String(filters.limit));
  if (filters.offset) params.set("offset", String(filters.offset));
  const query = params.toString();
  return request<LedgerEntry[]>(`/ledger/entries${query ? `?${query}` : ""}`);
}

export async function createLedgerEntry(input: LedgerEntryInput): Promise<LedgerEntry> {
  return request<LedgerEntry>("/ledger/entries", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/**
 * 一句话记一笔，如“今天早饭花了10元”；today 用本地日期 YYYY-MM-DD，识别不出时返回 422。
 * parsed_by 说明这次是本地大模型还是规则识别的。
 */
export async function quickCreateLedgerEntry(text: string, today: string): Promise<LedgerQuickResult> {
  return request<LedgerQuickResult>("/ledger/quick", {
    method: "POST",
    body: JSON.stringify({ text, today }),
  });
}

/**
 * 识别小票或支付截图，只返回草稿。today 用本地日期 YYYY-MM-DD。
 * 未配置本地识别时返回 503；看不清时返回 422。确认前不会写入流水。
 */
export async function recognizeLedgerImage(file: Blob, today: string): Promise<LedgerImageDraft> {
  const accessToken = getAccessToken();
  const response = await fetch(
    `${API_BASE_URL}/ledger/image/recognize?today=${encodeURIComponent(today)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "X-MemoIsle-Client": "web",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: file,
    },
  );
  if (!response.ok) {
    if (response.status === 401) {
      clearAccessToken();
    }
    const payload = (await response.json().catch(() => null)) as {
      detail?: string | { message?: string };
    } | null;
    const detail = payload?.detail;
    const message = typeof detail === "string"
      ? detail
      : detail?.message ?? t("图片识别失败（{status}）", { status: response.status });
    throw new ApiError(message, response.status);
  }
  return (await response.json()) as LedgerImageDraft;
}

export async function updateLedgerEntry(
  id: string,
  input: LedgerEntryInput,
  expectedVersion: number,
): Promise<LedgerEntry> {
  return request<LedgerEntry>(`/ledger/entries/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ ...input, expected_version: expectedVersion }),
  });
}

export async function deleteLedgerEntry(id: string, expectedVersion: number): Promise<void> {
  return request<void>(
    `/ledger/entries/${encodeURIComponent(id)}?expected_version=${expectedVersion}`,
    { method: "DELETE" },
  );
}

export async function getLedgerSummary(month: string): Promise<LedgerSummary> {
  return request<LedgerSummary>(`/ledger/summary?month=${encodeURIComponent(month)}`);
}

export async function getLedgerTotals(filters: {
  month?: string;
  kind?: LedgerKind;
  category?: string;
  tag?: string;
  query?: string;
} = {}): Promise<LedgerCurrencyTotal[]> {
  const params = new URLSearchParams();
  if (filters.month) params.set("month", filters.month);
  if (filters.kind) params.set("kind", filters.kind);
  if (filters.category) params.set("category", filters.category);
  if (filters.tag) params.set("tag", filters.tag);
  if (filters.query) params.set("q", filters.query);
  const query = params.toString();
  return request<LedgerCurrencyTotal[]>(`/ledger/totals${query ? `?${query}` : ""}`);
}

/** 按天统计各币种合计。传参与 getLedgerTotals 相同；月份、关键词和标签都没有时服务端返回 422。 */
export async function getLedgerDaily(filters: {
  month?: string;
  kind?: LedgerKind;
  category?: string;
  tag?: string;
  query?: string;
} = {}): Promise<LedgerDailyTotal[]> {
  const params = new URLSearchParams();
  if (filters.month) params.set("month", filters.month);
  if (filters.kind) params.set("kind", filters.kind);
  if (filters.category) params.set("category", filters.category);
  if (filters.tag) params.set("tag", filters.tag);
  if (filters.query) params.set("q", filters.query);
  const query = params.toString();
  return request<LedgerDailyTotal[]>(`/ledger/daily${query ? `?${query}` : ""}`);
}

export async function listLedgerTags(): Promise<LedgerTagUsage[]> {
  return request<LedgerTagUsage[]>("/ledger/tags");
}

export async function listLedgerCategories(): Promise<LedgerCategoryUsage[]> {
  return request<LedgerCategoryUsage[]>("/ledger/categories");
}
