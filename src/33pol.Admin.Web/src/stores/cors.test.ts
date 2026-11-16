import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./auth', () => ({
  apiClient: { apiJson: vi.fn() },
  handleApiError: vi.fn(),
  pushToast: vi.fn(),
}));

import { apiClient } from './auth';
import { discardChange, resetChanges, saveAllChanges, useChangesStore } from './changes';
import { CORS_CHANGE_ID, loadCors, resetCors, useCorsStore } from './cors';

const api = vi.mocked(apiClient.apiJson);

describe('CORS store', () => {
  beforeEach(async () => {
    resetChanges();
    resetCors();
    api.mockReset();
    api.mockResolvedValue({ allowedOrigins: ['https://a.ir'] });
    await loadCors();
  });

  it('stages an edit in the change tray instead of saving it', () => {
    const cors = useCorsStore();
    expect(cors.addOrigin('https://b.ir/')).toBe('');
    expect(cors.origins()).toEqual(['https://a.ir', 'https://b.ir']);
    const staged = useChangesStore().changes().find((c) => c.id === CORS_CHANGE_ID);
    expect(staged?.effect).toContain('https://b.ir may call /v1/*');
    expect(staged?.details).toEqual(['Add https://b.ir']);
    expect(api.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')).toHaveLength(0);
  });

  it('refuses a bad or repeated origin without staging', () => {
    const cors = useCorsStore();
    expect(cors.addOrigin('example.com')).not.toBe('');
    expect(cors.addOrigin('https://a.ir')).toContain('already allowed');
    expect(useChangesStore().count()).toBe(0);
  });

  it('unstages when the draft is back to what the gateway has', () => {
    const cors = useCorsStore();
    cors.addOrigin('https://b.ir');
    cors.removeOrigin('https://b.ir');
    expect(useChangesStore().count()).toBe(0);
  });

  it('discarding from the tray puts the gateway origins back', () => {
    const cors = useCorsStore();
    cors.removeOrigin('https://a.ir');
    expect(cors.origins()).toEqual([]);
    discardChange(CORS_CHANGE_ID);
    expect(cors.origins()).toEqual(['https://a.ir']);
    expect(useChangesStore().count()).toBe(0);
  });

  it('saving from the tray sends the whole draft and reloads', async () => {
    const cors = useCorsStore();
    cors.addOrigin('https://b.ir');
    api.mockImplementation(async (_url, init) =>
      (init as RequestInit | undefined)?.method === 'PUT' ? { message: 'ok' } : { allowedOrigins: ['https://a.ir', 'https://b.ir'] },
    );
    const result = await saveAllChanges();
    expect(result.failed).toBeNull();
    const put = api.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PUT');
    expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({ allowedOrigins: ['https://a.ir', 'https://b.ir'] });
    expect(cors.saved()).toEqual(['https://a.ir', 'https://b.ir']);
    expect(useChangesStore().count()).toBe(0);
  });

  it('keeps a staged edit across a reload of the gateway origins', async () => {
    const cors = useCorsStore();
    cors.addOrigin('https://b.ir');
    await loadCors();
    expect(cors.origins()).toEqual(['https://a.ir', 'https://b.ir']);
    expect(useChangesStore().count()).toBe(1);
  });
});
