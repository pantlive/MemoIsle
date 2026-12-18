import type {
  CloudAccount,
  CloudAccountCreateRequest,
  EbookJob,
  EbookJobCreateRequest,
  ModelConnectionResult,
  ModelProvider,
  ModelSetting,
  ModelSettingUpdate,
  TranslationSetting,
} from "../types";
import { invalidateExtensionModelConfig, request } from "./client";

export async function listModelSettings(): Promise<ModelSetting[]> {
  return request<ModelSetting[]>("/model-settings");
}

export async function saveModelSetting(
  provider: ModelProvider,
  payload: ModelSettingUpdate,
): Promise<ModelSetting> {
  const saved = await request<ModelSetting>(`/model-settings/${provider}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  if (provider === "deepseek") invalidateExtensionModelConfig();
  return saved;
}

export async function resetModelSetting(
  provider: ModelProvider,
): Promise<ModelSetting> {
  const saved = await request<ModelSetting>(`/model-settings/${provider}`, {
    method: "DELETE",
  });
  if (provider === "deepseek") invalidateExtensionModelConfig();
  return saved;
}

export async function testModelConnection(
  provider: ModelProvider,
  payload?: ModelSettingUpdate,
): Promise<ModelConnectionResult> {
  return request<ModelConnectionResult>(`/model-settings/${provider}/test`, {
    method: "POST",
    // 不传 body 时测试已保存（或服务器默认）的配置，设置弹窗仍按表单内容测试。
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
}

export async function getTranslationSettings(): Promise<TranslationSetting> {
  return request<TranslationSetting>("/translation-settings");
}

export async function saveTranslationSettings(
  payload: TranslationSetting,
): Promise<TranslationSetting> {
  const saved = await request<TranslationSetting>("/translation-settings", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  invalidateExtensionModelConfig();
  return saved;
}

export async function listCloudAccounts(): Promise<CloudAccount[]> {
  return request<CloudAccount[]>("/cloud-accounts");
}

export async function createCloudAccount(
  payload: CloudAccountCreateRequest,
): Promise<CloudAccount> {
  return request<CloudAccount>("/cloud-accounts", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function deleteCloudAccount(
  accountId: string,
): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/cloud-accounts/${accountId}`, {
    method: "DELETE",
  });
}

export async function verifyCloudAccount(
  accountId: string,
): Promise<CloudAccount> {
  return request<CloudAccount>(`/cloud-accounts/${accountId}/verify`, {
    method: "POST",
  });
}

export async function listEbookJobs(): Promise<EbookJob[]> {
  return request<EbookJob[]>("/ebooks/jobs");
}

export async function createEbookJob(
  payload: EbookJobCreateRequest,
): Promise<EbookJob> {
  return request<EbookJob>("/ebooks/jobs", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getEbookJob(jobId: string): Promise<EbookJob> {
  return request<EbookJob>(`/ebooks/jobs/${jobId}`);
}

export async function retryEbookJob(jobId: string): Promise<EbookJob> {
  return request<EbookJob>(`/ebooks/jobs/${jobId}/retry`, {
    method: "POST",
  });
}
