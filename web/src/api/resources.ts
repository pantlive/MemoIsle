import type {
  BookmarkFolderMappingList,
  BookmarkImportBatch,
  BookmarkImportPreview,
  BookmarkInput,
  BrowserBookmarkSnapshot,
  BrowserCaptureContext,
  BrowserHistoryDevice,
  BrowserHistoryListResponse,
  BrowserHistorySettings,
  BrowserOpenTab,
  BrowserOpenTabListResponse,
  ImageDuplicateList,
  ImageOrganizationAction,
  ImageOrganizationState,
  LinkHealthAction,
  LinkHealthCenter,
  LinkHealthStatus,
  Memo,
  MemoListResponse,
  ResourceCategoryCreateRequest,
  ResourceCategoryGenerateMode,
  ResourceCategoryGenerateResponse,
  ResourceCategoryOption,
  ResourceCategoryRule,
  ResourceCategoryRuleCreateRequest,
  ResourceCategoryRuleUpdateRequest,
  ResourceCategoryUpdateRequest,
  ResourceClassificationReviewList,
  ResourceClassificationReviewRequest,
  ResourceClassificationReviewResult,
  ResourceClassificationState,
} from "../types";
import extensionManifest from "../../../extension/manifest.json";
import { t } from "../i18n";
import { API_BASE_URL, request, syncBrowserExtension } from "./client";

export async function getImageOrganization(): Promise<ImageOrganizationState> {
  return request<ImageOrganizationState>("/images/organization");
}
export async function startImageOrganization(action: ImageOrganizationAction, selected?: Memo[]): Promise<ImageOrganizationState> {
  return request<ImageOrganizationState>("/images/organization", { method: "POST", body: JSON.stringify({
    action, scope: selected ? "selected" : "all", items: selected ? selected.map((item) => ({ memo_id: item.id, expected_version: item.version })) : [],
  }) });
}
export async function resumeImageOrganization(): Promise<ImageOrganizationState> {
  return request<ImageOrganizationState>("/images/organization/resume", { method: "POST" });
}
export async function getImageDuplicates(offset = 0): Promise<ImageDuplicateList> {
  return request<ImageDuplicateList>(`/images/duplicates?offset=${offset}&limit=10`);
}
export async function getImageDuplicateGroup(hash: string, offset = 0): Promise<MemoListResponse> {
  return request<MemoListResponse>(`/images/duplicates/${encodeURIComponent(hash)}?offset=${offset}&limit=50`);
}

export async function getResourceCategories(): Promise<ResourceCategoryOption[]> {
  return request<ResourceCategoryOption[]>("/resource-categories");
}


export async function getResourceClassificationState(): Promise<ResourceClassificationState> {
  return request<ResourceClassificationState>("/resource-classification");
}

export async function startResourceClassification(): Promise<ResourceClassificationState> {
  return request<ResourceClassificationState>("/resource-classification", { method: "POST" });
}

export async function resumeResourceClassification(): Promise<ResourceClassificationState> {
  return request<ResourceClassificationState>("/resource-classification/resume", { method: "POST" });
}

export async function retryResourceClassificationReviews(): Promise<ResourceClassificationState> {
  return request<ResourceClassificationState>("/resource-classification/review/retry", { method: "POST" });
}

export async function retryClassifiedResources(): Promise<ResourceClassificationState> {
  return request<ResourceClassificationState>("/resource-classification/classified/retry", { method: "POST" });
}

export async function retryFolderClassifications(): Promise<ResourceClassificationState> {
  return request<ResourceClassificationState>("/resource-classification/folders/retry", { method: "POST" });
}

export async function getBookmarkFolderMappings(): Promise<BookmarkFolderMappingList> {
  return request<BookmarkFolderMappingList>("/resource-classification/folders");
}

export async function mapPendingBookmarkFolders(limit = 5): Promise<BookmarkFolderMappingList> {
  return request<BookmarkFolderMappingList>(`/resource-classification/folders/map?limit=${limit}`, { method: "POST" });
}

export async function setBookmarkFolderOverride(
  key: string,
  mode: "category" | "skip" | "auto",
  categoryCode?: string,
): Promise<BookmarkFolderMappingList> {
  return request<BookmarkFolderMappingList>("/resource-classification/folders/override", {
    method: "PUT",
    body: JSON.stringify({ key, mode, category_code: categoryCode ?? null }),
  });
}

export async function getResourceClassificationReviews(
  filters: { query: string; reason: string; candidate_code: string; max_confidence: string; offset: number },
): Promise<ResourceClassificationReviewList> {
  const params = new URLSearchParams({ limit: "50", offset: String(filters.offset) });
  for (const key of ["query", "reason", "candidate_code", "max_confidence"] as const) {
    if (filters[key]) params.set(key, filters[key]);
  }
  return request<ResourceClassificationReviewList>(`/resource-classification/review?${params}`);
}

export async function confirmResourceClassificationReviews(
  payload: ResourceClassificationReviewRequest,
): Promise<ResourceClassificationReviewResult> {
  return request<ResourceClassificationReviewResult>("/resource-classification/review/confirm", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function generateResourceCategories(
  instructions = "",
  mode: ResourceCategoryGenerateMode = "subcategories",
): Promise<ResourceCategoryGenerateResponse> {
  return request<ResourceCategoryGenerateResponse>("/resource-categories/generate", {
    method: "POST",
    body: JSON.stringify({ instructions, max_categories: 12, mode }),
  });
}

// payload 原样透传，包含 definition / include_examples / exclude_examples 三个口径字段。
export async function createResourceCategory(
  payload: ResourceCategoryCreateRequest,
): Promise<ResourceCategoryOption> {
  return request<ResourceCategoryOption>("/resource-categories", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// payload 原样透传（含三个口径字段），expected_version 由调用方一并带上。
export async function updateResourceCategory(
  categoryId: string,
  payload: ResourceCategoryUpdateRequest,
): Promise<ResourceCategoryOption> {
  return request<ResourceCategoryOption>(`/resource-categories/${categoryId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function deleteResourceCategory(
  categoryId: string,
): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/resource-categories/${categoryId}`, {
    method: "DELETE",
  });
}

export async function getResourceCategoryRules(): Promise<ResourceCategoryRule[]> {
  return request<ResourceCategoryRule[]>("/resource-category-rules");
}

export async function createResourceCategoryRule(
  payload: ResourceCategoryRuleCreateRequest,
): Promise<ResourceCategoryRule> {
  return request<ResourceCategoryRule>("/resource-category-rules", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateResourceCategoryRule(
  ruleId: string,
  payload: ResourceCategoryRuleUpdateRequest,
): Promise<ResourceCategoryRule> {
  return request<ResourceCategoryRule>(`/resource-category-rules/${ruleId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function deleteResourceCategoryRule(
  ruleId: string,
): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/resource-category-rules/${ruleId}`, {
    method: "DELETE",
  });
}

export async function enrichResource(memoId: string): Promise<Memo> {
  return request<Memo>(`/resources/${memoId}/enrich`, {
    method: "POST",
  });
}

export async function previewBookmarkImport(
  items: BookmarkInput[],
): Promise<BookmarkImportPreview> {
  return request<BookmarkImportPreview>("/bookmark-imports/preview", {
    method: "POST",
    body: JSON.stringify({ items }),
  });
}

export async function getCurrentBrowserBookmarks(): Promise<BrowserBookmarkSnapshot> {
  return request<BrowserBookmarkSnapshot>("/browser-bookmarks/current");
}

export async function createBookmarkImport(
  items: BookmarkInput[],
): Promise<BookmarkImportBatch> {
  return request<BookmarkImportBatch>("/bookmark-imports", {
    method: "POST",
    body: JSON.stringify({ items }),
  });
}

export async function getBookmarkImport(
  batchId: string,
): Promise<BookmarkImportBatch> {
  return request<BookmarkImportBatch>(`/bookmark-imports/${batchId}`);
}

export async function retryBookmarkImport(
  batchId: string,
): Promise<BookmarkImportBatch> {
  return request<BookmarkImportBatch>(`/bookmark-imports/${batchId}/retry`, {
    method: "POST",
  });
}

export async function undoBookmarkImport(
  batchId: string,
): Promise<BookmarkImportBatch> {
  return request<BookmarkImportBatch>(`/bookmark-imports/${batchId}/undo`, {
    method: "POST",
  });
}

export async function exchangeBrowserCapture(
  token: string,
): Promise<BrowserCaptureContext> {
  return request<BrowserCaptureContext>("/browser-captures/exchange", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export async function listOpenBrowserTabs(): Promise<BrowserOpenTab[]> {
  // 刷新页面后已有登录态不会触发重新登录，读取前主动恢复扩展同步。
  await syncBrowserExtension();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await request<BrowserOpenTabListResponse>(
      "/browser-tabs/open",
      { signal: controller.signal },
    );
    return response.items;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(t("读取当前浏览器网页超时，请确认扩展已连接后重试。"));
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function listBrowserHistory(options?: {
  query?: string;
  days?: number;
  limit?: number;
  offset?: number;
  /** 本地日期 YYYY-MM-DD，传了就按日期区间查，优先于 days。 */
  dateFrom?: string;
  dateTo?: string;
  /** 上一页返回的 next_cursor；传了就按游标定位，忽略 offset。 */
  cursor?: string;
  /** 只看某台设备；不传则合并同一账号下所有设备。 */
  deviceId?: string;
}): Promise<BrowserHistoryListResponse> {
  // 唤醒扩展放在打开面板时做一次，翻页和搜索不再重复握手上传。
  const params = new URLSearchParams();
  if (options?.query?.trim()) params.set("q", options.query.trim());
  // days=0 表示不限时间，是有效值，不能用真值判断跳过。
  if (options?.days !== undefined) params.set("days", String(options.days));
  if (options?.limit) params.set("limit", String(options.limit));
  if (options?.offset) params.set("offset", String(options.offset));
  if (options?.dateFrom) params.set("from", options.dateFrom);
  if (options?.dateTo) params.set("to", options.dateTo);
  if (options?.cursor) params.set("cursor", options.cursor);
  if (options?.deviceId) params.set("device_id", options.deviceId);
  // 日期边界必须按用户所在时区换算，否则「今天」会错位。
  params.set("tz_offset", String(new Date().getTimezoneOffset() * -1));
  const suffix = params.toString() ? `?${params}` : "";
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8_000);
  try {
    return await request<BrowserHistoryListResponse>(
      `/browser-history${suffix}`,
      { signal: controller.signal },
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(t("读取浏览历史超时，请确认扩展已连接后重试。"));
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

/** 给设备改名，便于区分两台同款电脑。 */
export async function renameBrowserHistoryDevice(
  deviceId: string,
  deviceName: string,
): Promise<BrowserHistoryDevice> {
  return request<BrowserHistoryDevice>(
    `/browser-history/devices/${encodeURIComponent(deviceId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ device_name: deviceName }),
    },
  );
}

/** 删除一台设备及其历史，其他设备不受影响。 */
export async function deleteBrowserHistoryDevice(
  deviceId: string,
): Promise<void> {
  await request<void>(
    `/browser-history/devices/${encodeURIComponent(deviceId)}`,
    { method: "DELETE" },
  );
}

/** 把一台设备的历史并进另一台，用于确认「同一台机器重装」。 */
export async function mergeBrowserHistoryDevice(
  deviceId: string,
  targetDeviceId: string,
): Promise<void> {
  await request<void>(
    `/browser-history/devices/${encodeURIComponent(deviceId)}/merge`,
    {
      method: "POST",
      body: JSON.stringify({ target_device_id: targetDeviceId }),
    },
  );
}

export async function clearBrowserHistory(): Promise<void> {
  await request<void>("/browser-history", { method: "DELETE" });
}

export async function getBrowserHistorySettings(): Promise<BrowserHistorySettings> {
  return request<BrowserHistorySettings>("/browser-history/settings");
}

export async function updateBrowserHistorySettings(payload: {
  extended_search_enabled: boolean;
}): Promise<BrowserHistorySettings> {
  return request<BrowserHistorySettings>("/browser-history/settings", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function browserExtensionDownloadUrl(): string {
  return `${API_BASE_URL}/browser-extension/download`;
}

export function browserExtensionArchiveFilename(): string {
  return `memoisle-browser-extension-${extensionManifest.version}.zip`;
}

export async function getLinkHealthCenter(
  status?: LinkHealthStatus,
): Promise<LinkHealthCenter> {
  const query = status ? `?status=${encodeURIComponent(status)}` : "";
  return request<LinkHealthCenter>(`/resources/link-health${query}`);
}

export async function applyLinkHealthAction(
  memoId: string,
  expectedVersion: number,
  action: LinkHealthAction,
  newUrl?: string,
): Promise<Memo> {
  return request<Memo>(`/resources/${memoId}/link-health-actions`, {
    method: "POST",
    body: JSON.stringify({
      expected_version: expectedVersion,
      action,
      new_url: newUrl,
    }),
  });
}

export async function updateLinkHealthSettings(payload: {
  enabled?: boolean;
  interval_hours?: number;
}): Promise<LinkHealthCenter> {
  return request<LinkHealthCenter>("/resources/link-health/settings", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function updateLinkHealthSitePause(
  hostname: string,
  paused: boolean,
): Promise<LinkHealthCenter> {
  return request<LinkHealthCenter>("/resources/link-health/site-pauses", {
    method: "POST",
    body: JSON.stringify({ hostname, paused }),
  });
}
