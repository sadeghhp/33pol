import { MODELS_PATH, keyPath, modelPath, tenantPath } from './attention';
import type { AccessCheckResult } from './keyGrants';

/**
 * Home's "Why was a request refused?" (console redesign, phase 6). The gateway answers one key
 * against one model (`GET /admin/api/access/check?keyId=&model=`) with a verdict and the first
 * check that refused. This module lays out every check in the gateway's order, in words, says
 * which passed, which refused and which were never reached, and names the screen where each is
 * changed.
 *
 * The gateway's order (ProviderAccessAdminService.CheckAsync, ModelAccessDecision): the model is
 * registered; for a paid model, its provider is open for the tenant, then for the key; the model is
 * on the tenant's list; it is on the key's list; it is serving. The check endpoint does not look at
 * whether the key is revoked or archived; inference does, first, so the console adds that step
 * from the key's own row.
 */

export type RefusalStepState = 'pass' | 'fail' | 'skipped';

export interface RefusalFix {
  label: string;
  path: string;
}

export interface RefusalStep {
  id: string;
  label: string;
  state: RefusalStepState;
  /** The gateway's sentence, on the step that refused. */
  why: string;
  fix: RefusalFix;
}

export interface RefusalKey {
  id: string;
  tenantId: string;
  name: string;
  /** active, revoked or archived (domain/tenantKeys.ts keyStatusOf). */
  status: string;
}

export interface RefusalExplanation {
  allowed: boolean;
  headline: string;
  steps: RefusalStep[];
}

const SELF_HOSTED = 'self-hosted';

/** True for a model of a paid provider: those carry the two provider switches. */
export function isPaidProvider(provider: string | null | undefined): boolean {
  return !!provider && provider !== SELF_HOSTED;
}

function providerName(provider: string, names?: Record<string, string>): string {
  return names?.[provider] || provider.charAt(0).toUpperCase() + provider.slice(1);
}

export function explainAccessCheck(
  result: AccessCheckResult,
  key: RefusalKey,
  model: string,
  providerNames?: Record<string, string>,
): RefusalExplanation {
  const modelId = result.modelId || model;
  const keyFix: RefusalFix = { label: 'Open the key', path: keyPath(key.tenantId, key.id) };
  const tenantAccessFix: RefusalFix = {
    label: "Open the tenant's access",
    path: `${tenantPath(key.tenantId)}?tab=access`,
  };
  const plan: Array<{ id: string; label: string; fix: RefusalFix }> = [
    { id: 'key_not_active', label: `The key ${key.name} is active`, fix: keyFix },
    {
      id: 'model_not_found',
      label: `A model named ${model} is registered`,
      fix: { label: 'Open Models and GPUs', path: MODELS_PATH },
    },
  ];
  if (isPaidProvider(result.provider)) {
    const p = providerName(result.provider!, providerNames);
    plan.push(
      { id: 'provider_closed_for_tenant', label: `${p} is open for the tenant`, fix: tenantAccessFix },
      { id: 'provider_closed_for_key', label: `${p} is open for the key`, fix: { ...keyFix, label: "Open the key's providers" } },
    );
  }
  plan.push(
    {
      id: 'model_not_on_tenant_list',
      label: "The model is on the tenant's list (or the tenant has no list of its own)",
      fix: { ...tenantAccessFix, label: "Open the tenant's model list" },
    },
    {
      id: 'model_not_on_key_list',
      label: "The model is on the key's list (or the key has no list of its own)",
      fix: { ...keyFix, label: "Open the key's models" },
    },
    {
      id: 'model_stopped',
      label: 'The model is serving',
      fix: { label: 'Open the model', path: modelPath(modelId) },
    },
  );

  const inactive = key.status !== 'active';
  const refusedBy = inactive ? 'key_not_active' : result.allowed ? null : (result.reason ?? null);
  const known = refusedBy != null && plan.some((s) => s.id === refusedBy);

  let stopped = false;
  const steps: RefusalStep[] = plan.map((s) => {
    if (stopped) return { ...s, state: 'skipped', why: '' };
    if (refusedBy === s.id) {
      stopped = true;
      const why = s.id === 'key_not_active'
        ? `The key is ${key.status}. Inference refuses it before any model check.`
        : result.message;
      return { ...s, state: 'fail', why };
    }
    return { ...s, state: 'pass', why: '' };
  });

  if (!result.allowed && !inactive && !known) {
    // A reason this console does not know yet: say what the gateway said, nothing more.
    steps.push({
      id: refusedBy ?? 'refused',
      label: 'Another check refused',
      state: 'fail',
      why: result.message,
      fix: keyFix,
    });
  }

  const allowed = result.allowed && !inactive;
  const failed = steps.find((s) => s.state === 'fail');
  const headline = allowed
    ? `${key.name} may call ${modelId}.`
    : `${key.name} is refused ${model}.${failed?.why ? ` ${failed.why}` : ''}`;
  return { allowed, headline, steps };
}
