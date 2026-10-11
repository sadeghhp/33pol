export interface ModelGrantsResponse {
  modelIds: string[];
  usesDefaultAccess?: boolean;
}

export interface ReplaceModelGrantsRequest {
  modelIds: string[];
}

/** A registered model, as the key's model picker needs it. */
export interface GrantModel {
  id: string;
  /** In service: not stopped by an operator. */
  serving: boolean;
  /** The backend's last health verdict; null when it is not known. */
  healthy: boolean | null;
}

export type GrantChoiceNote = '' | 'down' | 'stopped' | 'removed' | 'not allowed for the tenant';

/** One row of the key's model picker. */
export interface GrantChoice {
  id: string;
  note: GrantChoiceNote;
  /** Cannot be ticked. A ticked row is never disabled, so it can always be unticked. */
  disabled: boolean;
}

export function canGrantKey(row: Record<string, unknown>): boolean {
  if (String(row.role ?? '') === 'Admin') return false;
  if (row.isRevoked || row.isArchived) return false;
  return true;
}

const lower = (id: string) => id.toLowerCase();

/** The registry and backend lists, joined into what the picker shows. */
export function normalizeGrantModels(models: unknown, backends?: unknown): GrantModel[] {
  const health = new Map<string, boolean>();
  const backendRows = Array.isArray(backends) ? backends : (backends as { items?: unknown } | null)?.items;
  if (Array.isArray(backendRows)) {
    for (const row of backendRows as Array<Record<string, unknown> | null>) {
      if (row && typeof row.modelId === 'string' && typeof row.isHealthy === 'boolean') {
        health.set(lower(row.modelId), row.isHealthy);
      }
    }
  }
  if (!Array.isArray(models)) return [];
  const seen = new Set<string>();
  const out: GrantModel[] = [];
  for (const item of models as Array<Record<string, unknown> | null>) {
    const m = ((item?.model as Record<string, unknown> | undefined) ?? item ?? {}) as Record<string, unknown>;
    const id = String(m.id ?? '');
    if (!id || seen.has(lower(id))) continue;
    seen.add(lower(id));
    out.push({
      id,
      // A route written before the state field existed is serving.
      serving: String(m.state ?? 'serving').toLowerCase() !== 'stopped',
      healthy: health.get(lower(id)) ?? null,
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * The rows of the picker: every serving model, and whatever else the key already holds.
 *
 * A stopped model is offered only while the key holds it, so it can be taken away but not handed
 * out. A model the tenant may not call cannot be ticked: the gateway refuses that write.
 *
 * @param registry null when the registry could not be read; the key's own grants are then all
 *   there is to show.
 * @param tenantAllowed null when the tenant may call every model.
 */
export function buildGrantChoices(
  registry: GrantModel[] | null,
  selected: string[],
  tenantAllowed: string[] | null,
): GrantChoice[] {
  const held = new Set(selected.map(lower));
  const allowed = tenantAllowed ? new Set(tenantAllowed.map(lower)) : null;
  const choices: GrantChoice[] = [];
  const known = new Set<string>();

  for (const model of registry ?? []) {
    known.add(lower(model.id));
    const isHeld = held.has(lower(model.id));
    if (!model.serving && !isHeld) continue;
    const outsideTenant = allowed !== null && !allowed.has(lower(model.id));
    const note: GrantChoiceNote = !model.serving
      ? 'stopped'
      : outsideTenant
        ? 'not allowed for the tenant'
        : model.healthy === false
          ? 'down'
          : '';
    choices.push({ id: model.id, note, disabled: outsideTenant && !isHeld });
  }

  for (const id of selected) {
    if (known.has(lower(id))) continue;
    known.add(lower(id));
    choices.push({ id, note: registry ? 'removed' : '', disabled: false });
  }

  return choices.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * The body of the write. A grant on a model that is no longer registered is left out: the gateway
 * refuses the whole write over it, so it would block every later change to the key.
 */
export function buildReplaceGrantsPayload(selected: string[], registry?: GrantModel[] | null): ReplaceModelGrantsRequest {
  if (!registry) return { modelIds: [...selected] };
  const known = new Set(registry.map((m) => lower(m.id)));
  return { modelIds: selected.filter((id) => known.has(lower(id))) };
}

export function toggleGrantSelection(selected: string[], modelId: string): string[] {
  const set = new Set(selected);
  if (set.has(modelId)) set.delete(modelId);
  else set.add(modelId);
  return [...set];
}
