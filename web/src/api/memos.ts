import type {
  LinkHealthStatus,
  Memo,
  MemoBatchAction,
  MemoBatchResult,
  MemoCounts,
  MemoCreateRequest,
  MemoListResponse,
  MemoSort,
  MemoStatus,
  MemoType,
  MemoUpdateRequest,
  ResourceCategory,
  ResourceKind,
  ResourceReadingStatus,
} from "../types";
import { request } from "./client";

export interface MemoListFilters {
  type?: MemoType;
  query?: string;
  category?: ResourceCategory;
  resourceKind?: ResourceKind;
  readingStatus?: ResourceReadingStatus;
  health?: LinkHealthStatus;
  tag?: string;
  collection?: string;
  starred?: boolean;
  status?: MemoStatus;
  createdFrom?: string;
  createdTo?: string;
  sort?: MemoSort;
  limit?: number;
  offset?: number;
}

export async function listMemos(
  filters: MemoListFilters = {},
): Promise<MemoListResponse> {
  const searchParams = new URLSearchParams();
  if (filters.type) {
    searchParams.set("type", filters.type);
  }
  if (filters.query?.trim()) {
    searchParams.set("q", filters.query.trim());
  }
  if (filters.category) {
    searchParams.set("category", filters.category);
  }
  if (filters.resourceKind) {
    searchParams.set("resource_kind", filters.resourceKind);
  }
  if (filters.readingStatus) {
    searchParams.set("reading_status", filters.readingStatus);
  }
  if (filters.health) {
    searchParams.set("health", filters.health);
  }
  if (filters.tag?.trim()) {
    searchParams.set("tag", filters.tag.trim());
  }
  if (filters.collection?.trim()) {
    searchParams.set("collection", filters.collection.trim());
  }
  if (filters.starred !== undefined) {
    searchParams.set("starred", String(filters.starred));
  }
  if (filters.status) {
    searchParams.set("status", filters.status);
  }
  if (filters.createdFrom) {
    searchParams.set("created_from", filters.createdFrom);
  }
  if (filters.createdTo) {
    searchParams.set("created_to", filters.createdTo);
  }
  if (filters.sort) {
    searchParams.set("sort", filters.sort);
  }
  if (filters.limit) {
    searchParams.set("limit", String(filters.limit));
  }
  if (filters.offset) {
    searchParams.set("offset", String(filters.offset));
  }
  const queryString = searchParams.toString();
  const response = await request<MemoListResponse>(
    `/memos${queryString ? `?${queryString}` : ""}`,
  );
  return response;
}

export async function getMemoCounts(): Promise<MemoCounts> {
  return request<MemoCounts>("/memos/counts");
}

export async function applyMemoBatch(action: MemoBatchAction, items: Array<{ memo_id: string; expected_version: number }>): Promise<MemoBatchResult> {
  return request<MemoBatchResult>("/memos/batch", { method: "POST", body: JSON.stringify({ action, items }) });
}

export interface ResourceOpenStats {
  resource_open_count: number;
  resource_last_opened_at: string;
}

// keepalive 让请求在页面随后跳走或关闭时仍能发出。
export async function recordResourceOpen(memoId: string): Promise<ResourceOpenStats> {
  return request<ResourceOpenStats>(`/resources/${memoId}/open`, {
    method: "POST",
    keepalive: true,
  });
}

export async function listQuickAccess(limit = 8): Promise<Memo[]> {
  return request<Memo[]>(`/resources/quick-access?limit=${limit}`);
}

export async function listRecentResourceTags(limit = 12): Promise<string[]> {
  return request<string[]>(`/resources/recent-tags?limit=${limit}`);
}

export async function setQuickAccessHidden(
  memoId: string,
  hidden: boolean,
): Promise<{ resource_quick_access_hidden: boolean }> {
  return request(`/resources/${memoId}/quick-access`, {
    method: "PUT",
    body: JSON.stringify({ hidden }),
  });
}

export async function createMemo(
  payload: Omit<MemoCreateRequest, "client_id">,
  clientId: string = crypto.randomUUID(),
): Promise<Memo> {
  const requestPayload: MemoCreateRequest = {
    client_id: clientId,
    ...payload,
  };
  return request<Memo>("/memos", {
    method: "POST",
    body: JSON.stringify(requestPayload),
  });
}

export async function updateMemo(
  memoId: string,
  payload: MemoUpdateRequest,
): Promise<Memo> {
  return request<Memo>(`/memos/${memoId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function getMemo(memoId: string): Promise<Memo> {
  return request<Memo>(`/memos/${memoId}`);
}

export async function recognizeMemoImageOcr(memoId: string): Promise<Memo> {
  // 服务端未启用 OCR 时返回 503，由调用方按状态码提示。
  return request<Memo>(`/memos/${memoId}/image/ocr`, { method: "POST" });
}

export async function trashMemo(
  memoId: string,
  expectedVersion: number,
): Promise<Memo> {
  return request<Memo>(
    `/memos/${memoId}?expected_version=${expectedVersion}`,
    { method: "DELETE" },
  );
}

export async function restoreMemo(
  memoId: string,
  expectedVersion: number,
): Promise<Memo> {
  return request<Memo>(
    `/memos/${memoId}/restore?expected_version=${expectedVersion}`,
    { method: "POST" },
  );
}

export async function restoreAllTrash(): Promise<{ restored_count: number }> {
  return request<{ restored_count: number }>("/memos/trash/restore", {
    method: "POST",
  });
}

export async function emptyTrash(): Promise<{ deleted_count: number }> {
  return request<{ deleted_count: number }>("/memos/trash", { method: "DELETE" });
}

export async function permanentlyDeleteMemo(
  memoId: string,
  expectedVersion: number,
): Promise<void> {
  await request<{ status: string }>(
    `/memos/${memoId}/permanent?expected_version=${expectedVersion}`,
    { method: "DELETE" },
  );
}
