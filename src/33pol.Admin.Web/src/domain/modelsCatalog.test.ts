import { describe, expect, it } from 'vitest';
import type { TenantMatrix } from './accessMatrix';
import type { DriftReport, DriftRow } from './drift';
import type { HostGpus } from './gpuCards';
import {
  catalogPriceText,
  buildCatalog,
  catalogFilterFromParams,
  catalogFilterToParams,
  describeBackendState,
  describeModelEdit,
  driftBanner,
  filterCatalog,
  modelHealth,
  placeBackend,
  readBackendRows,
  requestsByModel,
  tabFromParams,
  tenantsAllowed,
  whereItRuns,
  type BackendRow,
} from './modelsCatalog';
import { DEFAULT_MODEL_DRAFT, draftFromModel, normalizeModelItem } from './routingModels';

const backend = (over: Partial<BackendRow> = {}): BackendRow => ({
  modelId: 'gemma',
  backend: 'gpu0',
  url: 'http://gpu1:8011/v1',
  provider: 'self-hosted',
  state: 'serving',
  priority: 'primary',
  isHealthy: true,
  checked: true,
  inFlight: 0,
  maxContextLength: 0,
  error: '',
  upstreamModel: '',
  ...over,
});

const driftRow = (over: Partial<DriftRow>): DriftRow => ({
  model: 'gemma-3-27b',
  gatewayModels: ['gemma'],
  wanted: 1,
  running: 1,
  answering: 1,
  routed: 1,
  placements: [],
  issues: [],
  partialHosts: [],
  status: 'ok',
  summary: 'inventory wants 1, 1 answers, the gateway routes to 1',
  ...over,
});

const report = (rows: DriftRow[]): DriftReport => ({ rows, unreadable: [], unansweredHosts: [] });

describe('readBackendRows', () => {
  it('readsTheAdminBackendsListWithDefaults', () => {
    const rows = readBackendRows([
      { modelId: 'm', backend: 'b', url: 'http://x', state: 'Stopped', priority: 'standby', isHealthy: true, inFlight: 3, provider: 'openrouter' },
      { modelId: 'n' },
      { backend: 'no-model' },
      null,
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ state: 'stopped', priority: 'standby', inFlight: 3, provider: 'openrouter' });
    expect(rows[1]).toMatchObject({ backend: 'default', provider: 'self-hosted', state: 'serving', priority: 'primary', isHealthy: false });
  });

  it('acceptsAnItemsEnvelope', () => {
    expect(readBackendRows({ items: [{ modelId: 'm' }] })).toHaveLength(1);
  });
});

describe('modelHealth', () => {
  it('saysStoppedForAStoppedModel', () => {
    expect(modelHealth(true, [backend()])).toEqual({ tone: 'neutral', label: 'Stopped' });
  });

  it('countsHealthyPrimariesAndLeavesStandbysOut', () => {
    const list = [backend(), backend({ backend: 'gpu1', isHealthy: false }), backend({ backend: 'or', priority: 'standby', provider: 'openrouter' })];
    expect(modelHealth(false, list)).toEqual({ tone: 'warn', label: '1 of 2 healthy' });
  });

  it('readsTheStandbysWhenNoPrimaryServes', () => {
    const list = [backend({ state: 'stopped' }), backend({ backend: 'or', priority: 'standby', isHealthy: true })];
    expect(modelHealth(false, list)).toEqual({ tone: 'ok', label: 'Healthy' });
  });

  it('saysNotCheckedYetBeforeTheFirstProbe', () => {
    expect(modelHealth(false, [backend({ checked: false })])).toEqual({ tone: 'neutral', label: 'Not checked yet' });
    const mixed = [backend(), backend({ backend: 'gpu1', checked: false })];
    expect(modelHealth(false, mixed)).toEqual({ tone: 'neutral', label: '1 healthy, 1 not checked yet' });
    const down = [backend({ isHealthy: false }), backend({ backend: 'gpu1', checked: false })];
    expect(modelHealth(false, down)).toEqual({ tone: 'bad', label: '0 of 2 healthy' });
  });

  it('readsLastCheckedAsChecked', () => {
    const [probed, fresh] = readBackendRows([
      { modelId: 'm', lastCheckedUtc: '2026-11-16T10:00:00Z' },
      { modelId: 'n', lastCheckedUtc: null },
    ]);
    expect(probed.checked).toBe(true);
    expect(fresh.checked).toBe(false);
  });

  it('flagsEveryBackendStopped', () => {
    expect(modelHealth(false, [backend({ state: 'stopped' })]).tone).toBe('bad');
    expect(modelHealth(false, []).label).toBe('No backend');
  });
});

describe('placeBackend', () => {
  it('takesHostAndGpusFromTheDriftPlacementThatRoutesIt', () => {
    const r = report([
      driftRow({ placements: [{ host: 'gpu1', gpus: [1, 0], port: 8011, inventoryName: 'gemma', running: true, healthy: true, routedBy: ['gemma/gpu0'] }] }),
    ]);
    expect(placeBackend('gemma', 'gpu0', r)).toEqual({ host: 'gpu1', gpus: [0, 1] });
    expect(placeBackend('gemma', 'other', r)).toBeNull();
  });

  it('fallsBackToTheCardsHoldingTheServerWithoutAnInventoryFile', () => {
    const r = report([
      driftRow({ placements: [{ host: 'gpu1', gpus: [], port: 8011, inventoryName: null, running: true, healthy: true, routedBy: ['gemma/gpu0'] }] }),
    ]);
    const hosts = [
      {
        host: 'gpu1',
        cards: [
          { index: 3, servers: [{ servedName: 'gemma-3-27b' }] },
          { index: 4, servers: [{ servedName: 'other' }] },
        ],
      },
    ] as unknown as HostGpus[];
    expect(placeBackend('gemma', 'gpu0', r, hosts)).toEqual({ host: 'gpu1', gpus: [3] });
  });
});

describe('whereItRuns', () => {
  it('saysGpusForSelfHostedAndTheProviderForPaid', () => {
    const r = report([
      driftRow({ placements: [{ host: 'gpu1', gpus: [0], port: 8011, inventoryName: 'g', running: true, healthy: true, routedBy: ['gemma/gpu0'] }] }),
    ]);
    const list = [backend(), backend({ backend: 'gpu9', url: 'http://elsewhere:9000' }), backend({ backend: 'or', provider: 'openrouter', priority: 'standby' })];
    expect(whereItRuns({ id: 'gemma', provider: 'self-hosted', url: '' }, list, r)).toBe('gpu1 · GPU 0, elsewhere:9000, OpenRouter (standby)');
  });

  it('usesTheModelUrlOrProviderWithoutBackends', () => {
    expect(whereItRuns({ id: 'x', provider: 'deepseek', url: '' }, [], null)).toBe('DeepSeek');
    expect(whereItRuns({ id: 'x', provider: 'self-hosted', url: 'http://h:1/v1' }, [], null)).toBe('h:1');
  });
});

const matrix: TenantMatrix[] = [
  {
    tenantId: '1',
    tenantName: 'Easy',
    tenantSlug: 'easy',
    tenantRestricted: false,
    tenantOpenProviders: [],
    models: [
      { id: 'gemma', provider: 'self-hosted', providerDisplayName: 'Self-hosted', paid: false, serving: true },
      { id: 'or/gpt', provider: 'openrouter', providerDisplayName: 'OpenRouter', paid: true, serving: true },
    ],
    keys: [
      { id: 'k1', keyPrefix: 'sk-1', label: '', assignee: '', status: 'active', cells: [{ allowed: true, reason: null, rule: null }, { allowed: false, reason: 'provider_closed_for_key', rule: null }] },
      { id: 'k2', keyPrefix: 'sk-2', label: '', assignee: '', status: 'revoked', cells: [{ allowed: true, reason: null, rule: null }, { allowed: true, reason: null, rule: null }] },
    ],
  },
  {
    tenantId: '2',
    tenantName: 'Bourseview',
    tenantSlug: 'bv',
    tenantRestricted: false,
    tenantOpenProviders: [],
    models: [{ id: 'gemma', provider: 'self-hosted', providerDisplayName: 'Self-hosted', paid: false, serving: true }],
    keys: [{ id: 'k3', keyPrefix: 'sk-3', label: '', assignee: '', status: 'active', cells: [{ allowed: true, reason: null, rule: null }] }],
  },
];

describe('tenantsAllowed', () => {
  it('countsATenantWhenOneOfItsActiveKeysMayCall', () => {
    expect(tenantsAllowed('gemma', matrix)).toEqual(['bv', 'easy']);
    // Only a revoked key may call it: that is nobody.
    expect(tenantsAllowed('or/gpt', matrix)).toEqual([]);
    expect(tenantsAllowed('unknown', matrix)).toEqual([]);
  });
});

describe('requestsByModel', () => {
  it('readsThe24hWindow', () => {
    const summary = { windows: [{ window: '5m', perModel: [{ modelId: 'a', requests: 1 }] }, { window: '24h', perModel: [{ modelId: 'a', requests: 40 }, { modelId: 'b', requests: 2 }] }] };
    const m = requestsByModel(summary);
    expect(m.get('a')).toBe(40);
    expect(m.get('b')).toBe(2);
  });

  it('isEmptyWithoutWindows', () => {
    expect(requestsByModel({}).size).toBe(0);
    expect(requestsByModel(null).size).toBe(0);
  });
});

describe('buildCatalog and filterCatalog', () => {
  const models = [
    { model: { id: 'gemma', url: 'http://gpu1:8011/v1', state: 'serving', modelType: 'text-generation' }, provider: 'self-hosted' },
    { model: { id: 'or/gpt', url: 'https://openrouter.ai/api/v1', state: 'stopped' }, provider: 'openrouter', pricing: { inputPricePerMillionTokens: 1, outputPricePerMillionTokens: 2 } },
  ];
  const rows = buildCatalog({
    models,
    backends: [backend(), backend({ modelId: 'or/gpt', backend: 'default', provider: 'openrouter', url: 'https://openrouter.ai/api/v1' })],
    matrix,
    requests: new Map([['gemma', 12]]),
    kindLabels: new Map([['text-generation', 'Chat']]),
  });

  it('joinsEverySource', () => {
    expect(rows.map((r) => r.id)).toEqual(['gemma', 'or/gpt']);
    expect(rows[0]).toMatchObject({ paid: false, sourceLabel: 'Self-hosted', kind: 'Chat', price: '—', tenants: ['bv', 'easy'], requests24h: 12 });
    expect(rows[1]).toMatchObject({ paid: true, sourceLabel: 'OpenRouter · paid', stopped: true, price: '$1/$2', requests24h: 0 });
    expect(rows[1].health.label).toBe('Stopped');
  });

  it('leavesTenantsAndRequestsUnknownWhenNotLoaded', () => {
    const bare = buildCatalog({ models, backends: [] });
    expect(bare[0].tenants).toBeNull();
    expect(bare[0].requests24h).toBeNull();
  });

  it('filtersBySourceStateAndText', () => {
    expect(filterCatalog(rows, { query: '', source: 'paid', state: 'all' }).map((r) => r.id)).toEqual(['or/gpt']);
    expect(filterCatalog(rows, { query: '', source: 'all', state: 'serving' }).map((r) => r.id)).toEqual(['gemma']);
    expect(filterCatalog(rows, { query: '', source: 'all', state: 'stopped' }).map((r) => r.id)).toEqual(['or/gpt']);
    expect(filterCatalog(rows, { query: 'gpu1', source: 'all', state: 'all' }).map((r) => r.id)).toEqual(['gemma']);
    expect(filterCatalog(rows, { query: '', source: 'all', state: 'unhealthy' })).toEqual([]);
  });
});

describe('page params', () => {
  it('readsAndWritesTheFilter', () => {
    const f = catalogFilterFromParams({ q: 'g', source: 'paid', state: 'nonsense' });
    expect(f).toEqual({ query: 'g', source: 'paid', state: 'all' });
    expect(catalogFilterToParams(f)).toEqual({ q: 'g', source: 'paid', state: undefined });
  });

  it('readsTheTab', () => {
    expect(tabFromParams({ tab: 'gpus' })).toBe('gpus');
    expect(tabFromParams({ tab: 'providers' })).toBe('providers');
    expect(tabFromParams({ tab: 'other' })).toBe('models');
    expect(tabFromParams({})).toBe('models');
  });
});

describe('describeBackendState', () => {
  it('saysWhenStoppingLeavesTheModelWithNoBackend', () => {
    const b = backend({ inFlight: 2 });
    expect(describeBackendState(b, [b], 'stop')).toContain('has no other serving backend');
    expect(describeBackendState(b, [b, backend({ backend: 'gpu1' })], 'stop')).toContain('keeps 1 other backend');
    expect(describeBackendState(b, [b], 'stop')).toContain('the 2 in flight finish');
  });

  it('saysAStandbyComesBackOnlyAsAFallback', () => {
    expect(describeBackendState(backend({ priority: 'standby' }), [], 'start')).toContain('when no primary backend');
  });
});

describe('describeModelEdit', () => {
  const before = normalizeModelItem({ model: { id: 'gemma', url: 'http://u', aliases: ['g'], maxContextLength: 8192 }, pricing: { inputPricePerMillionTokens: 1, outputPricePerMillionTokens: 2 } });

  it('describesAPriceChangeAsItsEffect', () => {
    const draft = { ...draftFromModel(before, []), inputPricePerMillion: 3 };
    const d = describeModelEdit(before, draft);
    expect(d.details).toEqual(['Price: $1/$2 per 1M → $3/$2 per 1M']);
    expect(d.effect).toContain('charged at $3/$2 per 1M');
    expect(d.before).toBe('$1/$2 per 1M');
    expect(d.after).toBe('$3/$2 per 1M');
  });

  it('listsEveryOtherChange', () => {
    const draft = { ...draftFromModel(before, []), aliasesText: 'g, gem', publicAccess: true };
    const d = describeModelEdit(before, draft);
    expect(d.details).toEqual(['Aliases: g → g, gem', 'Listed in /v1/models for every caller']);
    expect(d.effect).toBe('Saving changes 2 settings of "gemma".');
    expect(d.before).toBe('');
  });

  it('findsNothingInAnUntouchedDraft', () => {
    expect(describeModelEdit(before, draftFromModel(before, [])).details).toEqual([]);
    expect(DEFAULT_MODEL_DRAFT._existing).toBe(false);
  });
});

describe('driftBanner', () => {
  it('keepsDriftingRowsAndDropsInformation', () => {
    const r = report([
      driftRow({ model: 'a', status: 'drift', issues: [{ kind: 'not-running', host: 'gpu1', message: 'A not running' }, { kind: 'routes-elsewhere', host: null, message: 'elsewhere' }] }),
      driftRow({ model: 'b', status: 'ok' }),
      driftRow({ model: 'c', status: 'drift' }),
    ]);
    const banner = driftBanner(r, 1);
    expect(banner.rows).toEqual([{ model: 'a', summary: r.rows[0].summary, issues: ['A not running'] }]);
    expect(banner.more).toBe(1);
    expect(driftBanner(null).rows).toEqual([]);
  });
});

describe('catalogPriceText', () => {
  const price = (input: number, output: number) =>
    ({ inputPricePerMillionTokens: input, outputPricePerMillionTokens: output }) as never;

  it('labelsSpeechInTheUnitItIsBilledIn', () => {
    expect(catalogPriceText(price(71.67, 0), 'audio-transcription', true)).toBe('$71.67 / 1M audio sec');
    expect(catalogPriceText(price(16, 0), 'speech-synthesis', true)).toBe('$16 / 1M chars');
  });

  it('keepsTheTokenPairForEverythingElse', () => {
    expect(catalogPriceText(price(0.15, 0.6), 'text-generation', true)).toBe('$0.15/$0.6');
    expect(catalogPriceText(null, 'rerank', true)).toBe('no price');
    expect(catalogPriceText(null, 'rerank', false)).toBe('—');
  });
});
