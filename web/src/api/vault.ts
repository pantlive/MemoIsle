import { request } from "./client";

export interface VaultKeyMaterial {
  kdf: string;
  kdf_iterations: number;
  kdf_salt: string;
  wrapped_key: string;
  wrap_iv: string;
}

export interface VaultStatus extends Partial<VaultKeyMaterial> {
  configured: boolean;
  version: number | null;
  item_count: number;
}

export interface VaultItemRecord {
  id: string;
  ciphertext: string;
  iv: string;
  version: number;
  created_at: string;
  updated_at: string;
}

// 密码库接口只收发密文，主密码和库密钥从不出现在请求里。
export async function getVaultStatus(): Promise<VaultStatus> {
  return request<VaultStatus>("/vault");
}

export async function createVault(material: VaultKeyMaterial): Promise<VaultStatus> {
  return request<VaultStatus>("/vault", { method: "POST", body: JSON.stringify(material) });
}

export async function updateVaultKey(
  material: VaultKeyMaterial,
  expectedVersion: number,
): Promise<VaultStatus> {
  return request<VaultStatus>("/vault/key", {
    method: "PUT",
    body: JSON.stringify({ ...material, expected_version: expectedVersion }),
  });
}

export async function resetVault(): Promise<void> {
  return request<void>("/vault?confirm=delete-all-vault-items", { method: "DELETE" });
}

export async function listVaultItems(): Promise<VaultItemRecord[]> {
  return request<VaultItemRecord[]>("/vault/items");
}

export async function createVaultItem(
  id: string,
  encrypted: { ciphertext: string; iv: string },
): Promise<VaultItemRecord> {
  return request<VaultItemRecord>("/vault/items", {
    method: "POST",
    body: JSON.stringify({ id, ...encrypted }),
  });
}

export async function updateVaultItem(
  id: string,
  encrypted: { ciphertext: string; iv: string },
  expectedVersion: number,
): Promise<VaultItemRecord> {
  return request<VaultItemRecord>(`/vault/items/${id}`, {
    method: "PUT",
    body: JSON.stringify({ ...encrypted, expected_version: expectedVersion }),
  });
}

export async function deleteVaultItem(id: string, expectedVersion: number): Promise<void> {
  return request<void>(`/vault/items/${id}?expected_version=${expectedVersion}`, {
    method: "DELETE",
  });
}

export interface VaultAccessStatus {
  granted: boolean;
  expires_at: string | null;
  totp_enabled: boolean;
  hours: number;
  client_type: "web" | "mobile";
  client_token?: string | null;
}

export interface VaultSecuritySettings {
  totp_enabled: boolean;
  env_allowlist: string[];
  user_allowlist: string[];
  web_grant_hours: number;
  mobile_grant_hours: number;
}

export interface VaultTotpSetup {
  secret: string;
  otpauth_uri: string;
}

export async function getVaultAccess(): Promise<VaultAccessStatus> {
  return request<VaultAccessStatus>("/vault/access");
}

export async function requestVaultAccessCode(): Promise<string> {
  const response = await request<{ detail: string }>("/vault/access/code", { method: "POST" });
  return response.detail;
}

export async function verifyVaultAccess(
  method: "email" | "totp",
  code: string,
): Promise<VaultAccessStatus> {
  return request<VaultAccessStatus>("/vault/access/verify", {
    method: "POST",
    body: JSON.stringify({ method, code }),
  });
}

export async function reportVaultUnlockFailure(): Promise<boolean> {
  const response = await request<{ sent: boolean }>("/vault/unlock-failed", { method: "POST" });
  return response.sent;
}

export async function getVaultSecurity(): Promise<VaultSecuritySettings> {
  return request<VaultSecuritySettings>("/vault/security");
}

export async function updateVaultSecurity(userAllowlist: string[]): Promise<VaultSecuritySettings> {
  return request<VaultSecuritySettings>("/vault/security", {
    method: "PUT",
    body: JSON.stringify({ user_allowlist: userAllowlist }),
  });
}

export async function setupVaultTotp(): Promise<VaultTotpSetup> {
  return request<VaultTotpSetup>("/vault/totp/setup", { method: "POST" });
}

export async function confirmVaultTotp(code: string): Promise<void> {
  await request<{ totp_enabled: boolean }>("/vault/totp/confirm", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}
