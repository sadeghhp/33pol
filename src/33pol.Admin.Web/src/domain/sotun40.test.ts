import { describe, expect, it } from 'vitest';
import {
  actorLabelOf,
  readAudit,
  readChanges,
  readHistory,
  readInventory,
  readMe,
  readNodes,
  readServing,
} from './sotun40';
import { gpu, hostServer, inventoryFile, modelProcess, rawInventory, rawNodes, rawServing, servingRow } from './sotun40.fixtures';

describe('readMe', () => {
  it('readsTheSession', () => {
    expect(readMe({ actor: 'key …abcd', role: 'operator', expiresAt: 5, canWrite: true, version: '0.6.0' })).toEqual({
      actor: 'key …abcd',
      role: 'operator',
      expiresAt: 5,
      canWrite: true,
      version: '0.6.0',
    });
  });

  it('readsTheSignInAnswerWhichHasOnlyActorAndRole', () => {
    expect(readMe({ actor: 'key …abcd', role: 'viewer' })).toMatchObject({ role: 'viewer', canWrite: false, expiresAt: null });
  });

  it('isNullWithoutARole', () => {
    expect(readMe({ code: 'signed_out' })).toBeNull();
    expect(readMe(null)).toBeNull();
  });
});

describe('actorLabelOf', () => {
  it('matchesTheHubsLabel', () => {
    expect(actorLabelOf('33pol-admin-secret-wxyz')).toBe('key …wxyz');
  });
});

describe('readNodes', () => {
  it('readsHostsGpusAndServers', () => {
    const nodes = readNodes(rawNodes([gpu(1), gpu(0, { processes: [modelProcess('Qwen3-8B')] })], [hostServer('Qwen3-8B', 2301, '0')]));
    expect(nodes.pollSeconds).toBe(5);
    expect(nodes.nodes.map((n) => [n.id, n.reachable])).toEqual([
      ['gpu1', true],
      ['gpu2', false],
    ]);
    const gpu1 = nodes.nodes[0].status!;
    expect(gpu1.gpus.map((g) => g.index)).toEqual([0, 1]);
    expect(gpu1.gpus[0].processes[0]).toEqual({ pid: 4242, memoryMiB: 70000, kind: 'model', servedName: 'Qwen3-8B', containerId: 'abc123' });
    expect(gpu1.servers[0]).toMatchObject({ servedName: 'Qwen3-8B', visibleDevices: '0', maxModelLen: 131072 });
    expect(nodes.nodes[1].error?.code).toBe('unreachable');
  });

  it('keepsNullReadingsNull', () => {
    const nodes = readNodes(rawNodes([gpu(0, { temperatureC: null, utilizationPct: 'n/a' })]));
    expect(nodes.nodes[0].status!.gpus[0]).toMatchObject({ temperatureC: null, utilizationPct: null });
  });

  it('readsAHostBeforeItsFirstPoll', () => {
    const nodes = readNodes({ nodes: [{ id: 'gpu3', address: 'x', reachable: null, error: null, status: null }] });
    expect(nodes.nodes[0]).toMatchObject({ id: 'gpu3', reachable: null, status: null });
  });

  it('readsANvidiaSmiFailure', () => {
    const raw = rawNodes([]);
    (raw.nodes[0].status.gpu as Record<string, unknown>) = { ok: false, error: { code: 'driver_mismatch', title: 'Driver/library version mismatch', message: 'Failed to initialize NVML' }, gpus: [] };
    const status = readNodes(raw).nodes[0].status!;
    expect(status.gpuOk).toBe(false);
    expect(status.gpuError).toEqual({ code: 'driver_mismatch', message: 'Failed to initialize NVML' });
  });

  it('isEmptyForUnexpectedShapes', () => {
    expect(readNodes(null).nodes).toEqual([]);
    expect(readNodes({ nodes: [null, { address: 'no id' }] }).nodes).toEqual([]);
  });
});

describe('readServing', () => {
  it('readsRowsAndWhichHostsAnswered', () => {
    const serving = readServing(
      rawServing(
        [
          servingRow('gpu1', 'DeepSeek-V4.1-Flash', 2240, { servedNames: ['DeepSeek-V4.1-Flash', 'deepseek'] }),
          servingRow('gpu1', 'Qwen3.8-27B', 2238, { healthy: false, error: '/health answered 503', managedAs: null, contextTokens: null }),
        ],
        ['gpu2'],
      ),
    );
    expect(serving.nodes).toEqual([
      { id: 'gpu1', ok: true, error: null },
      { id: 'gpu2', ok: false, error: { code: 'unreachable', message: 'The agent on gpu2 did not answer.' } },
    ]);
    expect(serving.servers[0].servedNames).toEqual(['DeepSeek-V4.1-Flash', 'deepseek']);
    expect(serving.servers[1]).toMatchObject({ healthy: false, error: '/health answered 503', managedAs: null, contextTokens: null });
  });
});

describe('readInventory', () => {
  it('readsFilesAndKeepsTheUnreadableOnesWithTheirReason', () => {
    const inventory = readInventory(
      rawInventory([
        inventoryFile('chat', 'gpu1', [2], 2301, { servedName: 'Chat' }),
        inventoryFile('broken', '', [], 0, { error: 'Not TOML: Expected "=" (at line 1, column 5)', port: null }),
      ]),
    );
    expect(inventory.commit).toBe('abc123');
    expect(inventory.canPropose).toBe(true);
    expect(inventory.servers[0]).toMatchObject({ name: 'chat', host: 'gpu1', gpus: [2], port: 2301, servedName: 'Chat' });
    expect(inventory.servers[1]).toMatchObject({ name: 'broken', error: expect.stringContaining('Not TOML'), port: null });
  });

  it('fallsBackToTheFileNameAsServedName', () => {
    expect(readInventory(rawInventory([{ name: 'x', servedName: '' }])).servers[0].servedName).toBe('x');
  });
});

describe('one-shot reads', () => {
  it('readsChanges', () => {
    expect(
      readChanges({ time: 1, changes: [{ iid: 7, url: 'https://git/x/-/merge_requests/7', node: 'gpu1', gpus: [2], removes: ['chat'], adds: ['embed'], actor: 'key …abcd', at: 5 }] }),
    ).toEqual([{ iid: 7, url: 'https://git/x/-/merge_requests/7', node: 'gpu1', gpus: [2], removes: ['chat'], adds: ['embed'], actor: 'key …abcd', at: 5 }]);
  });

  it('readsAudit', () => {
    expect(readAudit({ entries: [{ id: 1, at: 2, actor: 'a', action: 'store.delete', node: 'gpu1', target: '/x', outcome: 'ok', detail: '' }, { id: 'x' }] })).toHaveLength(1);
  });

  it('readsHistory', () => {
    const h = readHistory({ id: 'gpu1', fields: ['memoryUsedMiB', 'utilizationPct', 'temperatureC', 'powerW'], points: [{ t: 1, gpus: { '0': [1000, 12, 41, null] } }] });
    expect(h?.points[0].gpus['0']).toEqual([1000, 12, 41, null]);
    expect(readHistory({ code: 'not_found' })).toBeNull();
  });
});
