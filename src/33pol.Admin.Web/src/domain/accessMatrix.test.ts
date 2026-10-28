import { describe, expect, it } from 'vitest';
import {
  EMPTY_FILTER,
  allowedCount,
  cellFor,
  cellMark,
  explainCell,
  filterFromParams,
  filterMatrix,
  filterToParams,
  fixFor,
  normalizeTenantMatrix,
  unionModels,
  type TenantMatrix,
} from './accessMatrix';

const models = [
  { id: 'local-a', provider: 'self-hosted', providerDisplayName: 'Self-hosted', paid: false, serving: true },
  { id: 'or/gpt', provider: 'openrouter', providerDisplayName: 'OpenRouter', paid: true, serving: true },
];

function tenant(name: string, keys: Array<{ label: string; status?: string; cells: unknown[] }>, restricted = false): TenantMatrix {
  return normalizeTenantMatrix(
    {
      models,
      keys: keys.map((k, i) => ({ id: `${name}-${i}`, keyPrefix: `sk-${name}${i}`, label: k.label, status: k.status, cells: k.cells })),
      tenantRestricted: restricted,
      tenantOpenProviders: ['openrouter'],
    },
    { id: `${name}-id`, name, slug: name },
  );
}

const ok = { allowed: true, rule: 'local-a' };
const closedKey = { allowed: false, reason: 'provider_closed_for_key' };
const notOnKey = { allowed: false, reason: 'model_not_on_key_list' };

describe('normalizeTenantMatrix', () => {
  it('lines cells up with the model columns and treats a missing cell as refused', () => {
    const t = tenant('easy', [{ label: 'prod', cells: [ok] }]);
    expect(t.keys[0].cells).toEqual([
      { allowed: true, reason: null, rule: 'local-a' },
      { allowed: false, reason: null, rule: null },
    ]);
    expect(t.tenantOpenProviders).toEqual(['openrouter']);
  });

  it('drops an unknown reason rather than inventing a mark', () => {
    const t = tenant('easy', [{ label: 'prod', cells: [{ allowed: false, reason: 'surprise' }, ok] }]);
    expect(t.keys[0].cells[0].reason).toBeNull();
    expect(cellMark(t.keys[0].cells[0])).toBe('✕');
    expect(cellMark(t.keys[0].cells[1])).toBe('✓');
  });

  it('survives a body that is not an object', () => {
    const t = normalizeTenantMatrix(null, { id: 'x', name: 'x', slug: 'x' });
    expect(t.models).toEqual([]);
    expect(t.keys).toEqual([]);
  });
});

describe('filterMatrix', () => {
  const tenants = [
    tenant('easy', [
      { label: 'prod', cells: [ok, closedKey] },
      { label: 'old', status: 'revoked', cells: [ok, ok] },
    ]),
    tenant('bourseview', [{ label: 'bv-backend', cells: [notOnKey, ok] }]),
  ];

  it('hides revoked and expired keys unless asked', () => {
    expect(filterMatrix(tenants, EMPTY_FILTER).tenants[0].keys.map((k) => k.label)).toEqual(['prod']);
    expect(filterMatrix(tenants, { ...EMPTY_FILTER, showInactive: true }).tenants[0].keys).toHaveLength(2);
  });

  it('narrows the columns when the query names a model, and keeps every key', () => {
    const view = filterMatrix(tenants, { ...EMPTY_FILTER, query: 'gpt' });
    expect(view.models.map((m) => m.id)).toEqual(['or/gpt']);
    expect(view.tenants).toHaveLength(2);
  });

  it('narrows the rows when the query names a tenant or a key', () => {
    expect(filterMatrix(tenants, { ...EMPTY_FILTER, query: 'bourse' }).tenants.map((t) => t.tenant.tenantName)).toEqual([
      'bourseview',
    ]);
    const byKey = filterMatrix(tenants, { ...EMPTY_FILTER, query: 'prod' });
    expect(byKey.tenants.map((t) => t.keys.map((k) => k.label))).toEqual([['prod']]);
  });

  it('keeps only keys with a cell of the chosen outcome in the columns shown', () => {
    const refused = filterMatrix(tenants, { ...EMPTY_FILTER, outcome: 'refused', provider: 'self-hosted' });
    expect(refused.models.map((m) => m.id)).toEqual(['local-a']);
    expect(refused.tenants.map((t) => t.tenant.tenantName)).toEqual(['bourseview']);
  });

  it('keeps a tenant that failed to load, so its error shows', () => {
    const failed: TenantMatrix = { ...tenant('broken', []), error: 'Could not load' };
    expect(filterMatrix([failed], EMPTY_FILTER).tenants).toHaveLength(1);
  });

  it('counts the keys allowed per model', () => {
    const view = filterMatrix(tenants, { ...EMPTY_FILTER, showInactive: true });
    const easy = view.tenants[0];
    expect(allowedCount(easy.tenant, easy.keys, 'local-a')).toBe(2);
    expect(allowedCount(easy.tenant, easy.keys, 'or/gpt')).toBe(1);
  });
});

describe('unionModels and cellFor', () => {
  it('joins columns case-insensitively, and finds no cell for a column the tenant lacks', () => {
    const a = tenant('a', [{ label: 'k', cells: [ok, ok] }]);
    const b: TenantMatrix = { ...a, models: [{ ...models[0], id: 'LOCAL-A' }, { ...models[0], id: 'new-model' }] };
    expect(unionModels([a, b]).map((m) => m.id)).toEqual(['local-a', 'new-model', 'or/gpt']);
    expect(cellFor(a, a.keys[0], 'new-model')).toBeNull();
  });
});

describe('explainCell', () => {
  const t = tenant('easy', [{ label: 'k', cells: [] }], true);

  it('stops at the switch that refused a paid model and marks the rest not reached', () => {
    const steps = explainCell({ allowed: false, reason: 'provider_closed_for_key', rule: null }, models[1], t);
    expect(steps.map((s) => s.state)).toEqual(['pass', 'fail', 'skipped', 'skipped', 'skipped']);
    expect(steps[1].label).toBe('OpenRouter is open for the key');
  });

  it('has no switches for a self-hosted model', () => {
    const steps = explainCell({ allowed: true, reason: null, rule: 'local-a' }, models[0], t);
    expect(steps.map((s) => s.label)).toEqual(["On the tenant's model list", "On the key's model list", 'The model is serving']);
    expect(steps.every((s) => s.state === 'pass')).toBe(true);
  });

  it('fails only the last step for a stopped model', () => {
    const steps = explainCell({ allowed: false, reason: 'model_stopped', rule: null }, models[0], { ...t, tenantRestricted: false });
    expect(steps[0].label).toBe('The tenant has no model list of its own');
    expect(steps.map((s) => s.state)).toEqual(['pass', 'pass', 'fail']);
  });
});

describe('fixFor', () => {
  it('sends each refusal to the screen that changes it', () => {
    expect(fixFor({ allowed: false, reason: 'provider_closed_for_tenant', rule: null })).toBe('tenant-provider');
    expect(fixFor({ allowed: false, reason: 'provider_closed_for_key', rule: null })).toBe('key');
    expect(fixFor({ allowed: false, reason: 'model_not_on_key_list', rule: null })).toBe('key');
    expect(fixFor({ allowed: false, reason: 'model_not_on_tenant_list', rule: null })).toBe('tenant-models');
    expect(fixFor({ allowed: false, reason: 'model_stopped', rule: null })).toBe('routing');
    expect(fixFor({ allowed: true, reason: null, rule: null })).toBeNull();
  });
});

describe('filter in the address', () => {
  it('round-trips and ignores an unknown outcome', () => {
    const filter = { query: 'gpt', provider: 'openrouter', outcome: 'refused' as const, showInactive: true };
    expect(filterFromParams(filterToParams(filter))).toEqual(filter);
    expect(filterFromParams({ only: 'maybe' }).outcome).toBe('');
    expect(filterToParams(EMPTY_FILTER)).toEqual({ q: undefined, provider: undefined, only: undefined, inactive: undefined });
  });
});
