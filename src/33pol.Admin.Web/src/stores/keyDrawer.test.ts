import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./auth', () => ({
  apiClient: { apiJson: vi.fn(), apiFetch: vi.fn() },
  handleApiError: vi.fn(),
  pushToast: vi.fn(),
}));

import { apiClient } from './auth';
import { resetChanges, saveAllChanges, useChangesStore } from './changes';
import {
  closeKeyDrawer,
  grantsChangeId,
  metaChangeId,
  openKeyDrawer,
  resetKeyDrawer,
  stageKeyMeta,
  syncGrantsChange,
  useKeyDrawer,
} from './keyDrawer';
import { grantsSnapshot, toggleModel, useKeyGrantsStore } from './keyGrants';

const row = { id: 'key-1', label: 'bot', keyPrefix: 'sk-bot', assignee: '', costCenter: '', description: '', role: 'Inference' };

/** The registry has m1 and m2; the key holds m1. Every PUT and PATCH succeeds. */
function gateway() {
  vi.mocked(apiClient.apiJson).mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT' || init?.method === 'PATCH') return {};
    if (url === '/admin/api/models') return [{ id: 'm1' }, { id: 'm2' }];
    if (url === '/admin/api/backends') return [];
    if (url === '/admin/api/tenant/model-grants') return { modelIds: [], usesDefaultAccess: true };
    if (url.endsWith('/provider-access')) return {};
    if (url.endsWith('/model-grants')) return { modelIds: ['m1'] };
    if (url === '/admin/api/tenants') return [];
    if (url.startsWith('/admin/api/keys')) return [row];
    return null;
  });
}

const calls = (method: string) =>
  vi.mocked(apiClient.apiJson).mock.calls.filter(([, init]) => init?.method === method);

describe('key drawer, staged edits', () => {
  const changes = useChangesStore();

  beforeEach(() => {
    vi.mocked(apiClient.apiJson).mockReset();
    resetChanges();
    resetKeyDrawer();
    gateway();
  });
  afterEach(() => {
    closeKeyDrawer();
    resetChanges();
  });

  it('stagesADetailsEdit_withASentence_andDropsItWhenTypedBack', () => {
    stageKeyMeta(row, { label: 'bv-analytics', assignee: '', costCenter: 'FIN-2', description: '' });

    const staged = changes.changes();
    expect(staged.map((c) => c.id)).toEqual([metaChangeId('key-1')]);
    expect(staged[0].effect).toBe(
      'After saving, bot is listed as “bv-analytics” and bills new requests to cost center FIN-2. Callers are not affected.',
    );
    expect(staged[0].details).toEqual(['Label: “bot” → “bv-analytics”', 'Cost center: empty → “FIN-2”']);

    stageKeyMeta(row, { label: 'bot', assignee: '', costCenter: '', description: '' });
    expect(changes.count()).toBe(0);
  });

  it('theFormShowsTheStagedDetails_untilDiscarded', async () => {
    await openKeyDrawer(row);
    const drawer = useKeyDrawer();
    stageKeyMeta(row, { label: 'renamed', assignee: '', costCenter: '', description: '' });
    expect(drawer.meta().label).toBe('renamed');

    changes.discard(metaChangeId('key-1'));
    expect(drawer.meta().label).toBe('bot');
  });

  it('savingADetailsEdit_patchesTheKeyOnce', async () => {
    stageKeyMeta(row, { label: 'bv-analytics', assignee: 'ali', costCenter: '', description: '' });

    const result = await saveAllChanges();

    expect(result.failed).toBeNull();
    const patches = calls('PATCH');
    expect(patches).toHaveLength(1);
    expect(patches[0][0]).toBe('/admin/api/keys/key-1');
    expect(JSON.parse(String(patches[0][1]?.body))).toEqual({
      label: 'bv-analytics',
      assignee: 'ali',
      description: null,
      costCenter: null,
    });
  });

  it('stagesAnAccessEdit_andSavesItAsOnePut', async () => {
    await openKeyDrawer(row);
    toggleModel('m2');
    syncGrantsChange(grantsSnapshot());

    const staged = changes.changes().find((c) => c.id === grantsChangeId('key-1'));
    expect(staged?.effect).toBe('After saving, bot can call 2 chosen models.');
    expect(staged?.details).toEqual(['Adds m2']);

    await saveAllChanges();
    const puts = calls('PUT').filter(([url]) => url === '/admin/api/keys/key-1/model-grants');
    expect(puts).toHaveLength(1);
    expect(JSON.parse(String(puts[0][1]?.body))).toEqual({ modelIds: ['m1', 'm2'] });
  });

  it('dropsTheAccessChangeWhenTheDraftMatchesTheGatewayAgain', async () => {
    await openKeyDrawer(row);
    toggleModel('m2');
    syncGrantsChange(grantsSnapshot());
    toggleModel('m2');
    syncGrantsChange(grantsSnapshot());

    expect(changes.count()).toBe(0);
  });

  it('reopeningAKeyShowsItsStagedAccess_andDiscardGoesBackToTheSavedOne', async () => {
    await openKeyDrawer(row);
    toggleModel('m2');
    syncGrantsChange(grantsSnapshot());
    closeKeyDrawer();

    await openKeyDrawer(row);
    expect([...useKeyGrantsStore().selected()].sort()).toEqual(['m1', 'm2']);

    changes.discard(grantsChangeId('key-1'));
    expect(useKeyGrantsStore().selected()).toEqual(['m1']);
  });

  it('anAdminKeyHasNoAccessEditor', async () => {
    await openKeyDrawer({ ...row, id: 'admin-1', role: 'Admin' });
    expect(useKeyGrantsStore().keyId()).toBe('');
    expect(useKeyDrawer().openId()).toBe('admin-1');
  });
});
