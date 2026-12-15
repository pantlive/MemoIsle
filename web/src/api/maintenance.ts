import type {
  BackupStatus,
  DuplicateAction,
  DuplicateGroupList,
  DuplicateKind,
  DuplicateResolveResult,
  StorageFileKind,
  StorageUsage,
} from "../types";
import { request } from "./client";

// 存储空间、重复整理、管理员备份状态。

export async function getStorageUsage(options: {
  largeMinMb?: number;
  largeKind?: StorageFileKind;
  largeLimit?: number;
} = {}): Promise<StorageUsage> {
  const params = new URLSearchParams();
  if (options.largeMinMb !== undefined) params.set("large_min_mb", String(options.largeMinMb));
  if (options.largeKind) params.set("large_kind", options.largeKind);
  if (options.largeLimit !== undefined) params.set("large_limit", String(options.largeLimit));
  const query = params.toString();
  return request<StorageUsage>(`/storage/usage${query ? `?${query}` : ""}`);
}

export async function cleanupStorage(
  items: { memo_id: string; expected_version: number }[],
): Promise<{ trashed: string[]; skipped: string[] }> {
  return request<{ trashed: string[]; skipped: string[] }>("/storage/cleanup", {
    method: "POST",
    body: JSON.stringify({ items }),
  });
}

export async function listDuplicateGroups(
  kind?: DuplicateKind,
  offset = 0,
  limit = 10,
): Promise<DuplicateGroupList> {
  const params = new URLSearchParams({ offset: String(offset), limit: String(limit) });
  if (kind) params.set("kind", kind);
  return request<DuplicateGroupList>(`/duplicates?${params.toString()}`);
}

export async function resolveDuplicateGroup(payload: {
  kind: DuplicateKind;
  key: string;
  action: DuplicateAction;
  keepId?: string;
  deleteIds?: string[];
  versions?: Record<string, number>;
  confirm?: boolean;
}): Promise<DuplicateResolveResult> {
  return request<DuplicateResolveResult>("/duplicates/resolve", {
    method: "POST",
    body: JSON.stringify({
      kind: payload.kind,
      key: payload.key,
      action: payload.action,
      keep_id: payload.keepId ?? null,
      delete_ids: payload.deleteIds ?? [],
      versions: payload.versions ?? {},
      confirm: payload.confirm ?? false,
    }),
  });
}

export async function clearIgnoredDuplicates(kind?: DuplicateKind): Promise<{ cleared_count: number }> {
  return request<{ cleared_count: number }>(
    `/duplicates/ignored${kind ? `?kind=${kind}` : ""}`,
    { method: "DELETE" },
  );
}

export async function getAdminProfile(): Promise<{ is_admin: boolean }> {
  return request<{ is_admin: boolean }>("/admin/me");
}

export async function getBackupStatus(): Promise<BackupStatus> {
  return request<BackupStatus>("/admin/backup/status");
}

export async function runBackupNow(): Promise<BackupStatus> {
  return request<BackupStatus>("/admin/backup/run", { method: "POST" });
}

export async function verifyLatestBackup(): Promise<BackupStatus> {
  return request<BackupStatus>("/admin/backup/verify", { method: "POST" });
}

export async function runRestoreDrill(): Promise<BackupStatus> {
  return request<BackupStatus>("/admin/backup/drill", { method: "POST" });
}
