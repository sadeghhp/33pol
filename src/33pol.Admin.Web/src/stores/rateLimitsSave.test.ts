import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./auth', () => ({
  apiClient: { apiJson: vi.fn(), apiJsonWithMeta: vi.fn() },
  handleApiError: vi.fn(),
  pushToast: vi.fn(),
}));

import { apiClient } from './auth';
import { resetChanges, useChangesStore } from './changes';
import {
  RATE_LIMITS_CHANGE_ID,
  activateRateLimitsPage,
  loadRateLimits,
  saveRateLimits,
  useRateLimitsStore,
} from './rateLimits';

const stored = (version: number, rules: unknown[]) => ({
  version,
  enabled: true,
  adaptiveEnabled: false,
  writable: true,
  default: { rpm: 300, burst: 15, maxConcurrentStreams: 30, tpm: 0 },
  plans: { standard: { rpm: 120, burst: 10, maxConcurrentStreams: 10, tpm: 0 } },
  rules,
});

const keyRule = { scope: 'api_key', target: 'k1', rpm: 60, burst: 5, maxConcurrentStreams: 0, tpm: 0, enabled: true, schedule: [] };

describe('saveRateLimits', () => {
  beforeEach(() => {
    vi.mocked(apiClient.apiJson).mockReset().mockResolvedValue(null);
    vi.mocked(apiClient.apiJsonWithMeta).mockReset();
  });

  // The save answers `{ message, version }`. Read as a configuration, that answer emptied the page.
  it('keepsWhatWasSentAsTheSavedConfigurationWhenTheSaveAnswersWithoutOne', async () => {
    const store = useRateLimitsStore();
    let reloads = 0;
    vi.mocked(apiClient.apiJsonWithMeta).mockImplementation((async (_url: string, options?: RequestInit) => {
      if (options?.method === 'PUT') return { data: { message: 'Saved.', version: 8 }, etag: 'W/"8"' };
      // A reload that never arrives: what the store holds until then is under test.
      if (reloads++ > 0) return new Promise(() => {});
      return { data: stored(7, [keyRule]), etag: 'W/"7"' };
    }) as never);

    activateRateLimitsPage();
    await loadRateLimits();
    store.addRule({ scope: 'tenant', target: 'acme', rpm: 42, burst: 4 });
    expect(store.dirty()).toBe(true);

    await saveRateLimits();

    const put = vi.mocked(apiClient.apiJsonWithMeta).mock.calls.find(([, o]) => (o as RequestInit)?.method === 'PUT');
    expect((put?.[1] as RequestInit).headers).toEqual({ 'If-Match': 'W/"7"' });
    expect(store.dirty()).toBe(false);
    expect(store.saved()?.version).toBe(8);
    expect(store.saved()?.default.rpm).toBe(300);
    expect(Object.keys(store.saved()?.plans ?? {})).toEqual(['standard']);
    expect(store.draft()?.rules.map((r) => `${r.scope}:${r.target}`)).toEqual(['api_key:k1', 'tenant:acme']);
  });
});

describe('rate limits in the change tray', () => {
  const changes = useChangesStore();
  let puts: RequestInit[];

  beforeEach(async () => {
    resetChanges();
    puts = [];
    vi.mocked(apiClient.apiJson).mockReset().mockResolvedValue(null);
    vi.mocked(apiClient.apiJsonWithMeta).mockReset().mockImplementation((async (_url: string, options?: RequestInit) => {
      if (options?.method === 'PUT') {
        puts.push(options);
        return { data: { message: 'Saved.', version: 8 }, etag: 'W/"8"' };
      }
      return { data: stored(7, [keyRule]), etag: 'W/"7"' };
    }) as never);
    activateRateLimitsPage();
    await loadRateLimits({ force: true });
    expect(changes.count()).toBe(0);
  });

  it('stagesAllEditsAsOneEntryWhoseDetailsListThem', () => {
    const store = useRateLimitsStore();
    store.setEnabled(false);
    store.addRule({ scope: 'tenant', target: 'acme', rpm: 42, burst: 4 });
    expect(changes.changes().map((c) => c.id)).toEqual([RATE_LIMITS_CHANGE_ID]);
    const entry = changes.changes()[0];
    expect(entry.area).toBe('Rate limits');
    expect(entry.details).toHaveLength(2);
    expect(entry.title).toContain('2 edits');
  });

  it('unstagesWhenTheDraftIsBackToSaved', () => {
    const store = useRateLimitsStore();
    store.setEnabled(false);
    expect(changes.count()).toBe(1);
    store.setEnabled(true);
    expect(changes.count()).toBe(0);
  });

  it('savesEveryStagedEditInOnePutBuiltAtSaveTime', async () => {
    const store = useRateLimitsStore();
    store.addRule({ scope: 'tenant', target: 'acme', rpm: 42, burst: 4 });
    store.setDefaultTier('rpm', 500);

    const result = await changes.saveAll();

    expect(result).toEqual({ saved: [RATE_LIMITS_CHANGE_ID], failed: null });
    expect(puts).toHaveLength(1);
    const body = JSON.parse(String(puts[0].body));
    expect(body.default.rpm).toBe(500);
    expect(body.rules.map((r: { target: string }) => r.target)).toEqual(['k1', 'acme']);
    expect(store.dirty()).toBe(false);
    expect(changes.count()).toBe(0);
  });

  it('keepsTheEntryWithItsErrorWhenThePutFails', async () => {
    vi.mocked(apiClient.apiJsonWithMeta).mockImplementation((async (_url: string, options?: RequestInit) => {
      if (options?.method === 'PUT') throw Object.assign(new Error('Version conflict'), { status: 412 });
      return { data: stored(7, [keyRule]), etag: 'W/"7"' };
    }) as never);
    const store = useRateLimitsStore();
    store.setEnabled(false);

    const result = await changes.saveAll();

    expect(result.failed).toEqual({ id: RATE_LIMITS_CHANGE_ID, error: 'Version conflict' });
    expect(changes.changes()[0].error).toBe('Version conflict');
    expect(store.dirty()).toBe(true);
  });

  it('discardingFromTheTrayRevertsTheDraft', () => {
    const store = useRateLimitsStore();
    store.setEnabled(false);
    changes.discard(RATE_LIMITS_CHANGE_ID);
    expect(store.dirty()).toBe(false);
    expect(store.draft()?.enabled).toBe(true);
    expect(changes.count()).toBe(0);
  });

  it('discardingOnThePageUnstagesTheEntry', () => {
    const store = useRateLimitsStore();
    store.setEnabled(false);
    store.discard();
    expect(changes.count()).toBe(0);
  });
});
