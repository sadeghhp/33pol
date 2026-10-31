import { apiClient, handleApiError, pushToast } from './auth';
import { headersForKey, loadKeys } from './keys';

export interface SecretStoreStatus {
  configured: boolean;
  kind: string;
  siteUrl?: string | null;
  defaultProjectId?: string | null;
  defaultEnvironment?: string | null;
  defaultGraceHours: number;
}

export interface SecretTarget {
  apiKeyId: string;
  projectId?: string | null;
  environment?: string | null;
  secretPath: string;
  secretName: string;
  resolvedProjectId?: string | null;
  resolvedEnvironment?: string | null;
  updatedAt: string;
  lastPushedAt?: string | null;
  lastPushedKeyPrefix?: string | null;
}

export interface SecretTargetDraft {
  projectId: string;
  environment: string;
  secretPath: string;
  secretName: string;
}

export interface RotationResult {
  oldKeyId: string;
  oldKeyPrefix: string;
  oldKeyValidUntil: string;
  oldKeyRevoked: boolean;
  newKeyId: string;
  newKeyPrefix: string;
  newKeyExpiresAt?: string | null;
  newKeySecret?: string | null;
  secretStoreUpdated: boolean;
  secretLocation?: string | null;
  copied: { modelGrants: number; providerSettings: number; rateLimitRules: number };
  warnings: string[];
}

export const EMPTY_TARGET_DRAFT: SecretTargetDraft = { projectId: '', environment: '', secretPath: '/', secretName: '' };

export function draftFromTarget(target: SecretTarget | null): SecretTargetDraft {
  if (!target) return { ...EMPTY_TARGET_DRAFT };
  return {
    projectId: target.projectId ?? '',
    environment: target.environment ?? '',
    secretPath: target.secretPath || '/',
    secretName: target.secretName,
  };
}

/** The request body for a target: blanks become null so the gateway's defaults apply. */
export function targetBody(draft: SecretTargetDraft): Record<string, string | null> {
  const blank = (v: string) => (v.trim() ? v.trim() : null);
  return {
    projectId: blank(draft.projectId),
    environment: blank(draft.environment),
    secretPath: blank(draft.secretPath) ?? '/',
    secretName: draft.secretName.trim(),
  };
}

export async function loadSecretStoreStatus(): Promise<SecretStoreStatus | null> {
  try {
    return await apiClient.apiJson<SecretStoreStatus>('/admin/api/secret-store');
  } catch (e) {
    handleApiError(e, 'keys');
    return null;
  }
}

/** The key's Infisical binding, or null when it has none (the endpoint answers 204). */
export async function loadSecretTarget(keyId: string): Promise<SecretTarget | null> {
  try {
    return await apiClient.apiJson<SecretTarget>(`/admin/api/keys/${encodeURIComponent(keyId)}/secret-target`, {
      headers: headersForKey(keyId),
    });
  } catch (e) {
    handleApiError(e, 'keys');
    return null;
  }
}

export async function saveSecretTarget(keyId: string, draft: SecretTargetDraft): Promise<SecretTarget | null> {
  try {
    const saved = await apiClient.apiJson<SecretTarget>(`/admin/api/keys/${encodeURIComponent(keyId)}/secret-target`, {
      method: 'PUT',
      headers: headersForKey(keyId),
      body: JSON.stringify(targetBody(draft)),
    });
    pushToast('Infisical target saved.');
    return saved;
  } catch (e) {
    handleApiError(e, 'keys');
    throw e;
  }
}

export async function removeSecretTarget(keyId: string): Promise<void> {
  try {
    await apiClient.apiFetch(`/admin/api/keys/${encodeURIComponent(keyId)}/secret-target`, {
      method: 'DELETE',
      headers: headersForKey(keyId),
    });
    pushToast('Infisical target removed.');
  } catch (e) {
    handleApiError(e, 'keys');
    throw e;
  }
}

export async function rotateKey(
  keyId: string,
  options: { graceHours: number; skipSecretStore: boolean },
): Promise<RotationResult | null> {
  // Headers resolved before the reload below drops the old key from the active list.
  const headers = headersForKey(keyId);
  try {
    const result = await apiClient.apiJson<RotationResult>(`/admin/api/keys/${encodeURIComponent(keyId)}/rotate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ graceHours: options.graceHours, skipSecretStore: options.skipSecretStore }),
    });
    await loadKeys({ force: true });
    return result;
  } catch (e) {
    handleApiError(e, 'keys');
    throw e;
  }
}
