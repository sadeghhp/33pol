import { describe, expect, it } from 'vitest';
import { normalizeTenantMatrix } from './accessMatrix';
import {
  canonicalGrants,
  filterTenantKeys,
  focusForCell,
  grantsCapError,
  grantsChangeLines,
  keyPickerOptions,
  keyStatusOf,
  metaChanges,
  metaEffect,
  metaFromRow,
  modelsSummary,
  monthToDate,
  tenantListRows,
  useShare,
  type GrantsDraft,
} from './tenantKeys';

const key = (over: Record<string, unknown>) => ({ id: 'k', label: '', keyPrefix: 'sk-x', ...over });

describe('tenantKeys: the keys table', () => {
  const rows = [
    key({ id: '1', label: 'zeta', assignee: 'ops' }),
    key({ id: '2', label: 'alpha', isRevoked: true }),
    key({ id: '3', label: 'beta', isRevoked: true, isArchived: true }),
    key({ id: '4', label: 'gamma', costCenter: 'FIN-2' }),
  ];

  it('keyStatusOf_archivedWinsOverRevoked', () => {
    expect(rows.map(keyStatusOf)).toEqual(['active', 'revoked', 'archived', 'active']);
  });

  it('filterTenantKeys_byStatus_activeFirstThenByName', () => {
    expect(filterTenantKeys(rows, 'active', '').map((r) => r.id)).toEqual(['4', '1']);
    expect(filterTenantKeys(rows, 'archived', '').map((r) => r.id)).toEqual(['3']);
    expect(filterTenantKeys(rows, 'all', '').map((r) => r.id)).toEqual(['4', '1', '2', '3']);
  });

  it('filterTenantKeys_searchesAssigneeAndCostCenter', () => {
    expect(filterTenantKeys(rows, 'all', 'fin-2').map((r) => r.id)).toEqual(['4']);
    expect(filterTenantKeys(rows, 'all', ' OPS ').map((r) => r.id)).toEqual(['1']);
  });

  it('monthToDate_addsUpRequestsAndCost_ignoringMissingFigures', () => {
    expect(monthToDate([{ mtdRequests: 3, mtdCost: 0.5 }, { mtdRequests: 'x' }, {}, { mtdRequests: 7, mtdCost: 1.25 }])).toEqual({
      requests: 10,
      cost: 1.75,
    });
  });

  it('useShare_isTheBusiestMinuteAgainstTheRate_clampedTo100', () => {
    expect(useShare(30, 60)).toBe(50);
    expect(useShare(90, 60)).toBe(100);
    expect(useShare(null, 60)).toBeNull();
    expect(useShare(10, 0)).toBeNull();
  });
});

describe('tenantKeys: the tenant list', () => {
  const t = (over: Partial<Parameters<typeof tenantListRows>[0][number]>) => ({
    id: 'x', slug: 'x', name: '', planSlug: '', costCenter: '', isActive: true, isOperatorTenant: false, ...over,
  });

  it('putsTheOperatorTenantFirst_thenActive_thenByName', () => {
    const list = [
      t({ id: 'b', slug: 'b', name: 'Bravo' }),
      t({ id: 'z', slug: 'z', name: 'Zulu', isActive: false }),
      t({ id: 'op', slug: 'op', name: 'Platform', isOperatorTenant: true }),
      t({ id: 'a', slug: 'a', name: 'Alpha' }),
    ];
    expect(tenantListRows(list, '').map((x) => x.id)).toEqual(['op', 'a', 'b', 'z']);
  });

  it('searchesNameSlugPlanAndCostCenter', () => {
    const list = [t({ id: '1', slug: 'bv', planSlug: 'gold' }), t({ id: '2', slug: 'easy', costCenter: 'CC-9' })];
    expect(tenantListRows(list, 'GOLD').map((x) => x.id)).toEqual(['1']);
    expect(tenantListRows(list, 'cc-9').map((x) => x.id)).toEqual(['2']);
  });
});

describe('tenantKeys: models column', () => {
  const matrix = normalizeTenantMatrix(
    {
      models: [{ id: 'a' }, { id: 'b' }, { id: 'c', provider: 'openrouter', paid: true }],
      keys: [
        { id: 'k1', cells: [{ allowed: true }, { allowed: true }, { allowed: false, reason: 'provider_closed_for_key' }] },
        { id: 'k2', cells: [{ allowed: false }, { allowed: false }, { allowed: false }] },
        { id: 'k3', cells: [{ allowed: true }, { allowed: true }, { allowed: true }] },
      ],
    },
    { id: 't', name: 'T', slug: 't' },
  );

  it('countsTheAllowedModelsOfTheKey', () => {
    expect(modelsSummary(matrix, 'k1')).toMatchObject({ text: '2 of 3', title: 'a, b', allowed: 2, total: 3 });
    expect(modelsSummary(matrix, 'K2')?.text).toBe('none');
    expect(modelsSummary(matrix, 'k3')?.text).toBe('all 3');
  });

  it('saysNothingForAKeyOrTenantItDoesNotHold', () => {
    expect(modelsSummary(matrix, 'nope')).toBeNull();
    expect(modelsSummary(undefined, 'k1')).toBeNull();
    expect(modelsSummary({ ...matrix, error: 'boom' }, 'k1')).toBeNull();
  });
});

describe('tenantKeys: where a refused cell opens the drawer', () => {
  it('mapsEachReasonToItsCheck', () => {
    const refused = (reason: string) => ({ allowed: false, reason, rule: null }) as never;
    expect(focusForCell(refused('provider_closed_for_key'))).toBe('providers');
    expect(focusForCell(refused('model_not_on_key_list'))).toBe('models');
    expect(focusForCell(refused('provider_closed_for_tenant'))).toBe('tenant-providers');
    expect(focusForCell(refused('model_not_on_tenant_list'))).toBe('tenant-models');
    expect(focusForCell(refused('model_stopped'))).toBe('routing');
    expect(focusForCell({ allowed: true, reason: null, rule: 'a' })).toBeNull();
    expect(focusForCell(null)).toBeNull();
  });
});

describe('tenantKeys: staged details', () => {
  const before = metaFromRow({ label: 'bot', assignee: 'ali', costCenter: '', description: null });

  it('metaFromRow_readsMissingFieldsAsEmpty', () => {
    expect(before).toEqual({ label: 'bot', assignee: 'ali', costCenter: '', description: '' });
  });

  it('metaChanges_listsOnlyChangedFields_ignoringSurroundingSpace', () => {
    expect(metaChanges(before, { ...before, label: ' bot ' })).toEqual([]);
    expect(metaChanges(before, { ...before, label: 'bv-analytics', costCenter: 'FIN-2' })).toEqual([
      'Label: “bot” → “bv-analytics”',
      'Cost center: empty → “FIN-2”',
    ]);
  });

  it('metaEffect_isOnePlainSentence', () => {
    expect(metaEffect('bot', before, { ...before, label: 'bv-analytics', costCenter: 'FIN-2' })).toBe(
      'After saving, bot is listed as “bv-analytics” and bills new requests to cost center FIN-2. Callers are not affected.',
    );
    expect(metaEffect('bot', before, { ...before, assignee: '' })).toBe(
      'After saving, bot has no assignee. Callers are not affected.',
    );
    expect(metaEffect('bot', before, before)).toBe('Nothing changes for bot.');
  });
});

describe('tenantKeys: staged access', () => {
  const providers = [
    { provider: 'openrouter', displayName: 'OpenRouter', paid: true, open: false, tenantOpen: true, tenantMonthlyCapUsd: 50 },
  ];
  const base: GrantsDraft = {
    selected: ['a', 'B'],
    patterns: [],
    denied: [],
    providerOpen: { openrouter: false },
    providerCap: { openrouter: '' },
  };

  it('canonicalGrants_ignoresOrderAndCase', () => {
    expect(canonicalGrants({ ...base, selected: ['b', 'A'] })).toBe(canonicalGrants(base));
    expect(canonicalGrants({ ...base, selected: ['a'] })).not.toBe(canonicalGrants(base));
    expect(canonicalGrants({ ...base, providerCap: { openrouter: ' ' } })).toBe(canonicalGrants(base));
  });

  it('grantsChangeLines_saysWhatChanges_inTheGatewaysOrder', () => {
    const after: GrantsDraft = {
      selected: ['a', 'c'],
      patterns: ['openrouter:*', 'qwen/*'],
      denied: ['qwen/big'],
      providerOpen: { openrouter: true },
      providerCap: { openrouter: '10' },
    };
    expect(grantsChangeLines(base, after, providers)).toEqual([
      'Opens OpenRouter for the key',
      'OpenRouter monthly cap: no cap of its own → $10.00',
      'Adds c',
      'Removes B',
      'Adds every OpenRouter model',
      'Adds models starting with qwen/',
      'Holds back qwen/big',
    ]);
    expect(grantsChangeLines(base, base, providers)).toEqual([]);
  });

  it('grantsCapError_refusesACapAboveTheTenants_onlyForAnOpenProvider', () => {
    const over = { ...base, providerOpen: { openrouter: true }, providerCap: { openrouter: '80' } };
    expect(grantsCapError(over, providers)).toContain('OpenRouter');
    expect(grantsCapError({ ...over, providerOpen: { openrouter: false } }, providers)).toBe('');
    expect(grantsCapError(base, null)).toBe('');
  });
});

describe('keyPickerOptions', () => {
  const rows = [
    { id: 'c', label: 'Funds', tenantSlug: 'funds', keyPrefix: 'sk-33pol-cccc1111zz' },
    { id: 'a', label: 'Funds', tenantSlug: 'funds', keyPrefix: 'sk-33pol-aaaa2222zz' },
    { id: 'r', label: 'SRE', tenantSlug: 'sre', keyPrefix: 'sk-33pol-rrrr3333zz', isRevoked: true },
    { id: 'x', label: 'old', tenantSlug: 'sre', keyPrefix: 'sk-33pol-xxxx4444zz', isArchived: true },
  ];

  it('tellsKeysOfTheSameNameApartByPrefix', () => {
    const labels = keyPickerOptions(rows).map((o) => o.label);
    expect(labels).toEqual(['Funds · funds · aaaa2222', 'Funds · funds · cccc1111', 'SRE · sre · rrrr3333 (revoked)']);
  });

  it('putsRevokedLastAndArchivedOnlyWhenAsked', () => {
    const values = keyPickerOptions(rows, { includeArchived: true }).map((o) => o.value);
    expect(values).toEqual(['a', 'c', 'x', 'r']);
    expect(keyPickerOptions(rows, { withTenant: false })[0].label).toBe('Funds · aaaa2222');
  });
});
