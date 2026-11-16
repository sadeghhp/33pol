import { describe, expect, it } from 'vitest';
import {
  buildSearchIndex,
  fieldScore,
  isPaletteShortcut,
  moveActive,
  requestIdShape,
  requestLogsPath,
  scoreEntry,
  searchIndex,
  tokenize,
  type SearchEntry,
  type SearchSources,
} from './search';

const TENANTS = [
  { id: 't-bv', slug: 'bourseview', name: 'Bourseview', planSlug: 'gold', costCenter: 'CC-77' },
  { id: 't-easy', slug: 'easy', name: 'Easy Agent', planSlug: '', costCenter: '' },
];

const KEYS: Record<string, unknown>[] = [
  { id: 'k1', label: 'bv-analytics', keyPrefix: 'sk-33-ab12', assignee: 'Sara', costCenter: 'CC-77', tenantId: 't-bv', tenantSlug: 'bourseview', tenantName: 'Bourseview', active: true },
  { id: 'k2', label: '', keyPrefix: 'sk-33-cd34', assignee: 'Reza', costCenter: '', tenantId: 't-easy', tenantSlug: 'easy', tenantName: 'Easy Agent', active: true },
  { id: 'k3', label: 'old-bot', keyPrefix: 'sk-33-ef56', assignee: '', costCenter: '', tenantId: 't-bv', isArchived: true },
];

const MODELS: Record<string, unknown>[] = [
  { id: 'gpt-4o-mini', modelType: 'chat', aliases: ['mini'], state: 'serving' },
  { model: { id: 'qwen3-32b', modelType: 'chat', aliases: [] }, state: 'stopped' },
];

const PROVIDERS = [
  { provider: 'openrouter', displayName: 'OpenRouter', modelCount: 12 },
  { provider: 'deepseek', displayName: 'DeepSeek', modelCount: 1 },
];

const GPUS = [
  { host: 'gpu1', cards: [{ index: 0, name: 'NVIDIA A100', servers: [{ servedName: 'qwen3-32b' }] }, { index: 1, name: 'NVIDIA A100', servers: [] }] },
];

const operatorSources: SearchSources = {
  tenantAdmin: false,
  tenants: TENANTS,
  keys: KEYS,
  models: MODELS,
  providers: PROVIDERS,
  gpuHosts: GPUS,
};

const ids = (rs: { entry: SearchEntry }[]) => rs.map((r) => r.entry.id);

describe('buildSearchIndex (operator)', () => {
  const index = buildSearchIndex(operatorSources);
  const byId = (id: string) => index.find((e) => e.id === id)!;

  it('indexes every source', () => {
    for (const id of [
      'tenant:t-bv',
      'limit:t-bv',
      'key:k1',
      'key:k2',
      'model:gpt-4o-mini',
      'model:qwen3-32b',
      'provider:openrouter',
      'gpu:gpu1:0',
      'gpu:gpu1:1',
      'page:settings',
      'settings:cors',
      'action:new-key',
      'action:add-model',
      'action:reload-config',
      'action:raise-limit',
    ]) {
      expect(byId(id), id).toBeTruthy();
    }
  });

  it('opens drawers, not just pages', () => {
    expect(byId('key:k1').path).toBe('/tenants/t-bv?key=k1');
    expect(byId('model:gpt-4o-mini').path).toBe('/models-and-gpus?model=gpt-4o-mini');
    expect(byId('provider:openrouter').path).toBe('/models-and-gpus?tab=providers&provider=openrouter');
    expect(byId('tenant:t-bv').path).toBe('/tenants/t-bv');
    expect(byId('limit:t-bv').path).toBe('/tenants/t-bv?tab=limits');
    expect(byId('gpu:gpu1:0').path).toBe('/models-and-gpus?tab=gpus');
    expect(byId('action:new-key').path).toBe('/tenants?new=key');
    expect(byId('action:add-model').path).toBe('/models-and-gpus?new=model');
    expect(byId('settings:cors')).toMatchObject({ path: '/settings', settingsTab: 'cors' });
    expect(byId('action:reload-config')).toMatchObject({ path: '/settings', settingsTab: 'runtime' });
  });

  it('encodes ids in the address', () => {
    const idx = buildSearchIndex({ tenantAdmin: false, tenants: [{ id: 'a b', slug: 's', name: 'N' }], models: [{ id: 'org/model:v1' }] });
    expect(idx.find((e) => e.id === 'tenant:a b')!.path).toBe('/tenants/a%20b');
    expect(idx.find((e) => e.id === 'model:org/model:v1')!.path).toBe('/models-and-gpus?model=org%2Fmodel%3Av1');
  });

  it('names a key by label, else prefix, and keeps prefix, assignee and cost center searchable', () => {
    expect(byId('key:k1').title).toBe('bv-analytics');
    expect(byId('key:k1').keywords).toEqual(expect.arrayContaining(['sk-33-ab12', 'Sara', 'CC-77']));
    expect(byId('key:k2').title).toBe('sk-33-cd34');
    expect(byId('key:k1').subtitle).toContain('Bourseview');
  });

  it('pushes archived keys down', () => {
    expect(byId('key:k3').boost).toBeLessThan(0);
    expect(byId('key:k3').subtitle).toContain('archived');
  });

  it('reads nested model rows and notes a stopped model', () => {
    expect(byId('model:qwen3-32b').subtitle).toContain('stopped');
    expect(byId('model:gpt-4o-mini').keywords).toContain('mini');
  });

  it('describes a GPU by what it serves', () => {
    expect(byId('gpu:gpu1:0').subtitle).toContain('qwen3-32b');
    expect(byId('gpu:gpu1:1').subtitle).toContain('idle');
  });

  it('skips rows without an id', () => {
    const idx = buildSearchIndex({ tenantAdmin: false, keys: [{ label: 'x' }], models: [{}], providers: [{ provider: '' }], tenants: [{ id: '', slug: '', name: '' }] });
    expect(idx.filter((e) => ['key', 'model', 'provider', 'tenant'].includes(e.kind))).toEqual([]);
  });

  it('has unique ids', () => {
    expect(new Set(index.map((e) => e.id)).size).toBe(index.length);
  });
});

describe('buildSearchIndex (tenant admin)', () => {
  const index = buildSearchIndex({ ...operatorSources, tenantAdmin: true, ownTenantId: 't-bv' });

  it("offers only its own tenant's keys, opened without a tenant in the path", () => {
    const keys = index.filter((e) => e.kind === 'key');
    expect(keys.map((e) => e.id).sort()).toEqual(['key:k1', 'key:k3']);
    expect(keys.find((e) => e.id === 'key:k1')!.path).toBe('/tenants?key=k1');
    expect(keys.find((e) => e.id === 'key:k1')!.subtitle).not.toContain('Bourseview');
  });

  it('offers no tenants, models, providers, GPUs or settings', () => {
    expect(index.some((e) => ['tenant', 'model', 'provider', 'gpu'].includes(e.kind))).toBe(false);
    expect(index.some((e) => e.id.startsWith('settings:') || e.id.startsWith('limit:'))).toBe(false);
  });

  it('offers only the pages it may open', () => {
    const pages = index.filter((e) => e.kind === 'page').map((e) => e.path).sort();
    expect(pages).toEqual(['/limits', '/tenants', '/usage']);
  });

  it('keeps the actions that work for it and drops the operator ones', () => {
    const actions = index.filter((e) => e.kind === 'action').map((e) => e.id).sort();
    expect(actions).toEqual(['action:new-key', 'action:raise-limit']);
  });

  it('keeps every key when the rows carry no tenant (the gateway already scoped them)', () => {
    const idx = buildSearchIndex({ tenantAdmin: true, ownTenantId: 't-bv', keys: [{ id: 'x', label: 'mine' }] });
    expect(idx.some((e) => e.id === 'key:x')).toBe(true);
  });
});

describe('fieldScore', () => {
  it('ranks exact > prefix > word start > substring > loose', () => {
    expect(fieldScore('gpt', 'gpt')).toBe(100);
    expect(fieldScore('gpt', 'gpt-4o')).toBe(80);
    expect(fieldScore('4o', 'gpt-4o')).toBe(60);
    expect(fieldScore('pt', 'gpt-4o')).toBe(40);
    expect(fieldScore('g4m', 'gpt-4o-mini', true)).toBe(15);
    expect(fieldScore('g4m', 'gpt-4o-mini')).toBe(0);
  });

  it('ignores case and accents', () => {
    expect(fieldScore('cafe', 'Café')).toBe(100);
    expect(fieldScore(tokenize('BOURSE')[0], 'Bourseview')).toBe(80);
  });

  it('does not loosely match short words', () => {
    expect(fieldScore('gm', 'gpt-4o-mini', true)).toBe(0);
  });

  it('is zero for empty input', () => {
    expect(fieldScore('', 'x')).toBe(0);
    expect(fieldScore('x', '')).toBe(0);
  });
});

describe('scoreEntry', () => {
  const entry: SearchEntry = { id: 'e', kind: 'key', title: 'bv-analytics', subtitle: 'Sara', keywords: ['sk-33-ab12'], path: '/' };

  it('needs every word to match somewhere', () => {
    expect(scoreEntry(['bv', 'sara'], entry)).toBeGreaterThan(0);
    expect(scoreEntry(['bv', 'nobody'], entry)).toBe(0);
  });

  it('weighs the title above other fields', () => {
    const inTitle: SearchEntry = { ...entry, title: 'sara', subtitle: '' };
    expect(scoreEntry(['sara'], inTitle)).toBeGreaterThan(scoreEntry(['sara'], entry));
  });

  it('adds the boost', () => {
    expect(scoreEntry(['bv'], { ...entry, boost: 5 })).toBe(scoreEntry(['bv'], entry) + 5);
  });

  it('is zero for no words', () => {
    expect(scoreEntry([], entry)).toBe(0);
  });
});

describe('searchIndex', () => {
  const index = buildSearchIndex(operatorSources);

  it('lists suggested actions then pages for an empty query', () => {
    const rs = searchIndex(index, '   ');
    expect(rs[0].entry.kind).toBe('action');
    expect(rs.every((r) => r.entry.kind === 'action' || r.entry.kind === 'page')).toBe(true);
    expect(ids(rs)).toContain('action:new-key');
    expect(ids(rs)).not.toContain('action:search-logs');
  });

  it('finds a key by prefix, assignee and cost center', () => {
    expect(ids(searchIndex(index, 'sk-33-ab'))[0]).toBe('key:k1');
    expect(ids(searchIndex(index, 'reza'))[0]).toBe('key:k2');
    expect(ids(searchIndex(index, 'cc-77'))).toEqual(expect.arrayContaining(['key:k1', 'tenant:t-bv']));
  });

  it('puts a tenant above its "raise limit" action', () => {
    const rs = ids(searchIndex(index, 'bourseview'));
    expect(rs.indexOf('tenant:t-bv')).toBeLessThan(rs.indexOf('limit:t-bv'));
  });

  it('picks the tenant limit action when the words say so', () => {
    expect(ids(searchIndex(index, 'raise bourse'))[0]).toBe('limit:t-bv');
  });

  it('finds a model by alias and a GPU by what it serves', () => {
    expect(ids(searchIndex(index, 'mini'))[0]).toBe('model:gpt-4o-mini');
    expect(ids(searchIndex(index, 'qwen3'))).toEqual(expect.arrayContaining(['model:qwen3-32b', 'gpu:gpu1:0']));
    expect(ids(searchIndex(index, 'qwen3'))[0]).toBe('model:qwen3-32b');
  });

  it('finds actions by their words', () => {
    expect(ids(searchIndex(index, 'new key'))[0]).toBe('action:new-key');
    expect(ids(searchIndex(index, 'add model'))[0]).toBe('action:add-model');
    expect(ids(searchIndex(index, 'reload'))[0]).toBe('action:reload-config');
    expect(ids(searchIndex(index, 'cors'))[0]).toBe('settings:cors');
  });

  it('caps the list', () => {
    const big = buildSearchIndex({ tenantAdmin: false, keys: Array.from({ length: 100 }, (_, i) => ({ id: `k${i}`, label: `key-${i}` })) });
    expect(searchIndex(big, 'key', { limit: 10 })).toHaveLength(10);
  });

  it('breaks ties by kind, then title', () => {
    const idx: SearchEntry[] = [
      { id: 'b', kind: 'page', title: 'alpha', path: '/' },
      { id: 'a', kind: 'tenant', title: 'alpha', path: '/' },
      { id: 'c', kind: 'tenant', title: 'alphb', path: '/' },
    ];
    expect(ids(searchIndex(idx, 'alp'))).toEqual(['a', 'c', 'b']);
  });

  it('offers a logs search first for the gateway request id shape', () => {
    const id = 'req_0123456789abcdef0123456789abcdef';
    const rs = searchIndex(index, id, { canSearchLogs: true });
    expect(rs[0].entry).toMatchObject({ kind: 'request', title: `Search logs for ${id}`, path: requestLogsPath(id) });
  });

  it('offers a logs search last for a loose id shape', () => {
    const rs = searchIndex(index, 'client-trace-2024-abc', { canSearchLogs: true, limit: 5 });
    expect(rs[rs.length - 1].entry.kind).toBe('request');
    expect(rs.length).toBeLessThanOrEqual(5);
  });

  it('offers no logs search when the key may not open the logs', () => {
    const rs = searchIndex(index, 'req_0123456789abcdef0123456789abcdef', { canSearchLogs: false });
    expect(rs.some((r) => r.entry.kind === 'request')).toBe(false);
  });

  it('trims the request id it searches', () => {
    const rs = searchIndex([], '  req_0123456789abcdef0123456789abcdef ', { canSearchLogs: true });
    expect(rs[0].entry.path).toBe('/logs-and-errors?source=everything&trace=req_0123456789abcdef0123456789abcdef');
  });
});

describe('requestIdShape', () => {
  it.each([
    ['req_0123456789abcdef0123456789abcdef', 'strong'],
    ['REQ_0123456789ABCDEF0123456789ABCDEF', 'strong'],
    ['3f2504e0-4f89-11d3-9a0c-0305e82c3301', 'strong'],
    ['3f2504e04f8911d39a0c0305e82c3301', 'strong'],
    ['my-client-trace-77', 'weak'],
    ['gpt-4o-mini', null],
    ['bourseview', null],
    ['req_abc def', null],
    ['', null],
    ['abcdefghijklmnopqrstu', null],
  ])('%s → %s', (text, want) => {
    expect(requestIdShape(text)).toBe(want);
  });
});

describe('moveActive', () => {
  it('wraps at both ends', () => {
    expect(moveActive(0, 1, 3)).toBe(1);
    expect(moveActive(2, 1, 3)).toBe(0);
    expect(moveActive(0, -1, 3)).toBe(2);
  });

  it('starts from nothing highlighted', () => {
    expect(moveActive(-1, 1, 3)).toBe(0);
    expect(moveActive(-1, -1, 3)).toBe(2);
  });

  it('is -1 for an empty list', () => {
    expect(moveActive(0, 1, 0)).toBe(-1);
  });
});

describe('isPaletteShortcut', () => {
  const body = { tagName: 'BODY' };
  it('opens on Ctrl K and Cmd K anywhere', () => {
    expect(isPaletteShortcut({ key: 'k', ctrlKey: true }, { tagName: 'INPUT' })).toBe(true);
    expect(isPaletteShortcut({ key: 'K', metaKey: true }, body)).toBe(true);
    expect(isPaletteShortcut({ key: 'k', ctrlKey: true, altKey: true }, body)).toBe(false);
    expect(isPaletteShortcut({ key: 'k' }, body)).toBe(false);
  });

  it('opens on / outside text fields only', () => {
    expect(isPaletteShortcut({ key: '/' }, body)).toBe(true);
    expect(isPaletteShortcut({ key: '/' }, null)).toBe(true);
    expect(isPaletteShortcut({ key: '/' }, { tagName: 'input' })).toBe(false);
    expect(isPaletteShortcut({ key: '/' }, { tagName: 'TEXTAREA' })).toBe(false);
    expect(isPaletteShortcut({ key: '/' }, { tagName: 'SELECT' })).toBe(false);
    expect(isPaletteShortcut({ key: '/' }, { tagName: 'DIV', isContentEditable: true })).toBe(false);
    expect(isPaletteShortcut({ key: '/', ctrlKey: true }, body)).toBe(false);
  });
});
