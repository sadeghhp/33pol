import { describe, expect, it } from 'vitest';
import { computeDrift, driftSummary, hostOfUrl, portOf, readBackends, type DriftInput, type DriftRow } from './drift';
import { readInventory, readNodes, readServing } from './sotun40';
import { backend, gpu, inventoryFile, rawInventory, rawNodes, rawServing, servingRow } from './sotun40.fixtures';

const nodes = readNodes(rawNodes([gpu(0), gpu(1), gpu(2), gpu(3)]));

function input(parts: { inventory?: unknown[] | null; serving?: unknown[] | null; unanswered?: string[]; backends?: unknown[] | null }): DriftInput {
  return {
    inventory: parts.inventory === null ? null : readInventory(rawInventory(parts.inventory ?? [])),
    serving: parts.serving === null ? null : readServing(rawServing(parts.serving ?? [], parts.unanswered)),
    backends: parts.backends === null ? null : readBackends(parts.backends ?? []),
    nodes,
  };
}

function row(rows: DriftRow[], model: string): DriftRow {
  const found = rows.find((r) => r.model === model);
  if (!found) throw new Error(`no row for ${model}: ${rows.map((r) => r.model).join(', ')}`);
  return found;
}

const kinds = (r: DriftRow) => r.issues.map((i) => i.kind).sort();

describe('portOf and hostOfUrl', () => {
  it('readsPorts', () => {
    expect(portOf('127.0.0.1:2240')).toBe(2240);
    expect(portOf('http://gpu1.lan:2240/v1')).toBe(2240);
    expect(portOf('https://gpu1.lan/v1')).toBe(443);
    expect(portOf('')).toBeNull();
  });

  it('placesAUrlOnAHostByAddressOrName', () => {
    const hosts = [
      { id: 'gpu1', address: 'gpu1.test:7070' },
      { id: 'gpu2', address: '10.0.0.2:7070' },
    ];
    expect(hostOfUrl('http://10.0.0.2:2240/v1', hosts)).toBe('gpu2');
    expect(hostOfUrl('http://gpu1.test:2240/v1', hosts)).toBe('gpu1');
    expect(hostOfUrl('http://gpu1:2240/v1', hosts)).toBe('gpu1');
    expect(hostOfUrl('http://gpu1.internal.example:2240', hosts)).toBe('gpu1');
    expect(hostOfUrl('http://gpu10:2240', hosts)).toBeNull();
    expect(hostOfUrl('http://elsewhere:2240', hosts)).toBeNull();
    expect(hostOfUrl('not a url', hosts)).toBeNull();
  });
});

describe('readBackends', () => {
  it('readsTheGatewayList', () => {
    const [b] = readBackends([backend('gemma-3-27b', 'gpu1-a', 'http://gpu1:2301/v1', { alias: null })]);
    expect(b).toEqual({
      modelId: 'gemma-3-27b',
      backend: 'gpu1-a',
      url: 'http://gpu1:2301/v1',
      upstreamModel: 'gemma-3-27b',
      provider: 'self-hosted',
      state: 'serving',
      isHealthy: true,
      alias: '',
    });
  });

  it('acceptsAnItemsWrapperAndDropsJunk', () => {
    expect(readBackends({ items: [backend('m', 'b', 'u'), { modelId: 1 }, null] })).toHaveLength(1);
    expect(readBackends(null)).toEqual([]);
  });
});

describe('computeDrift', () => {
  it('saysNothingDriftsWhenAllThreeAgree', () => {
    const report = computeDrift(
      input({
        inventory: [inventoryFile('gemma-a', 'gpu1', [0], 2301, { servedName: 'gemma-3-27b' })],
        serving: [servingRow('gpu1', 'gemma-3-27b', 2301, { managedAs: 'gemma-a' })],
        backends: [backend('gemma-3-27b', 'gpu1-a', 'http://gpu1.test:2301/v1')],
      }),
    );
    const gemma = row(report.rows, 'gemma-3-27b');
    expect(gemma).toMatchObject({ wanted: 1, running: 1, answering: 1, routed: 1, status: 'ok', issues: [] });
    expect(gemma.summary).toBe('inventory wants 1, 1 answers, the gateway routes to 1');
    expect(gemma.placements).toEqual([
      { host: 'gpu1', gpus: [0], port: 2301, inventoryName: 'gemma-a', running: true, healthy: true, routedBy: ['gemma-3-27b/gpu1-a'] },
    ]);
    expect(gemma.gatewayModels).toEqual(['gemma-3-27b']);
  });

  it('countsThePlansExample_twoWanted_oneAnswers_twoRouted', () => {
    const report = computeDrift(
      input({
        inventory: [
          inventoryFile('gemma-a', 'gpu1', [0], 2301, { servedName: 'gemma-3-27b' }),
          inventoryFile('gemma-b', 'gpu1', [1], 2302, { servedName: 'gemma-3-27b' }),
        ],
        serving: [servingRow('gpu1', 'gemma-3-27b', 2301, { managedAs: 'gemma-a' })],
        backends: [
          backend('gemma-3-27b', 'gpu1-a', 'http://gpu1:2301/v1'),
          backend('gemma-3-27b', 'gpu1-b', 'http://gpu1:2302/v1'),
        ],
      }),
    );
    const gemma = row(report.rows, 'gemma-3-27b');
    expect(gemma.summary).toBe('inventory wants 2, 1 answers, the gateway routes to 2');
    expect(gemma.status).toBe('drift');
    expect(kinds(gemma)).toEqual(['not-running']);
    expect(gemma.issues[0].message).toBe('Inventory file gemma-b wants gemma-3-27b on gpu1, GPU 1, and it does not run there.');
    // The backend to the missing server lands on the planned placement, not a new one.
    expect(gemma.placements.find((p) => p.inventoryName === 'gemma-b')).toMatchObject({ running: false, routedBy: ['gemma-3-27b/gpu1-b'] });
    expect(gemma.placements).toHaveLength(2);
    // ...and not on the one server of that name the host runs, which answers another port.
    expect(gemma.placements.find((p) => p.inventoryName === 'gemma-a')?.routedBy).toEqual(['gemma-3-27b/gpu1-a']);
  });

  it('flagsAServerThatDoesNotAnswer', () => {
    const report = computeDrift(
      input({
        inventory: [inventoryFile('qwen', 'gpu1', [2], 2238, { servedName: 'Qwen3.8-27B' })],
        serving: [servingRow('gpu1', 'Qwen3.8-27B', 2238, { managedAs: 'qwen', healthy: false, error: '/health answered 503' })],
        backends: [backend('Qwen3.8-27B', 'gpu1', 'http://gpu1:2238/v1', { isHealthy: false })],
      }),
    );
    const qwen = row(report.rows, 'Qwen3.8-27B');
    expect(qwen).toMatchObject({ running: 1, answering: 0, routed: 1, status: 'drift' });
    expect(kinds(qwen)).toEqual(['not-answering']);
  });

  it('flagsAServerStartedByHandAndNotRouted', () => {
    const report = computeDrift(
      input({
        inventory: [],
        serving: [servingRow('gpu1', 'scratch', 2399, { managedAs: null })],
        backends: [],
      }),
    );
    const scratch = row(report.rows, 'scratch');
    expect(scratch.summary).toBe('inventory wants 0, 1 answers, the gateway routes to 0');
    expect(kinds(scratch)).toEqual(['not-in-inventory', 'not-routed']);
    expect(scratch.issues.find((i) => i.kind === 'not-routed')?.message).toBe('scratch answers on gpu1 port 2399, and the gateway does not route to it.');
  });

  it('flagsAGatewayBackendThatReachesNothing', () => {
    const report = computeDrift(
      input({
        inventory: [],
        serving: [],
        backends: [backend('llama-old', 'gpu1', 'http://gpu1:2250/v1')],
      }),
    );
    const old = row(report.rows, 'llama-old');
    expect(old).toMatchObject({ wanted: 0, running: 0, answering: 0, routed: 1, status: 'drift' });
    expect(kinds(old)).toEqual(['routes-to-nothing']);
    expect(old.placements).toEqual([{ host: 'gpu1', gpus: [], port: 2250, inventoryName: null, running: false, healthy: null, routedBy: ['llama-old/gpu1'] }]);
  });

  it('flagsAStoppedBackendInFrontOfAServerThatAnswers', () => {
    const report = computeDrift(
      input({
        inventory: [inventoryFile('gemma-a', 'gpu1', [0], 2301, { servedName: 'gemma-3-27b' })],
        serving: [servingRow('gpu1', 'gemma-3-27b', 2301, { managedAs: 'gemma-a' })],
        backends: [backend('gemma-3-27b', 'gpu1-a', 'http://gpu1:2301/v1', { state: 'stopped', isHealthy: false })],
      }),
    );
    const gemma = row(report.rows, 'gemma-3-27b');
    expect(gemma.routed).toBe(0);
    expect(kinds(gemma)).toEqual(['route-stopped']);
  });

  it('doesNotFlagAStoppedBackendWhoseServerIsGone', () => {
    const report = computeDrift(input({ inventory: [], serving: [], backends: [backend('old', 'gpu1', 'http://gpu1:2250/v1', { state: 'stopped' })] }));
    expect(row(report.rows, 'old')).toMatchObject({ routed: 0, issues: [], status: 'ok' });
  });

  it('matchesABackendByUpstreamModelAndServedNameAliases', () => {
    const report = computeDrift(
      input({
        inventory: [inventoryFile('deepseek-v41-flash', 'gpu1', [4, 5, 6, 7], 2240, { servedName: 'DeepSeek-V4.1-Flash' })],
        serving: [
          servingRow('gpu1', 'DeepSeek-V4.1-Flash', 2240, { managedAs: 'deepseek-v41-flash', servedNames: ['DeepSeek-V4.1-Flash', 'deepseek'] }),
        ],
        backends: [backend('deepseek-chat', 'gpu1', 'http://gpu1:2240/v1', { upstreamModel: 'deepseek' })],
      }),
    );
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({ model: 'DeepSeek-V4.1-Flash', gatewayModels: ['deepseek-chat'], status: 'ok' });
  });

  it('matchesAFileToAServerByServedNameWhenTheServerIsNotManaged', () => {
    const report = computeDrift(
      input({
        inventory: [inventoryFile('chat', 'gpu1', [2], 2301, { servedName: 'Chat' })],
        serving: [servingRow('gpu1', 'Chat', 2301, { managedAs: null })],
        backends: [backend('Chat', 'gpu1', 'http://gpu1:2301/v1')],
      }),
    );
    expect(row(report.rows, 'Chat')).toMatchObject({ status: 'ok', wanted: 1, answering: 1 });
  });

  it('doesNotMatchAFileToTheSameNameOnAnotherHost', () => {
    const report = computeDrift(
      input({
        inventory: [inventoryFile('chat', 'gpu2', [0], 2301, { servedName: 'Chat' })],
        serving: [servingRow('gpu1', 'Chat', 2301, { managedAs: null })],
        backends: [backend('Chat', 'gpu1', 'http://gpu1:2301/v1')],
      }),
    );
    expect(kinds(row(report.rows, 'Chat'))).toEqual(['not-in-inventory', 'not-running']);
  });

  it('placesBackendsOnTheRightServerWhenTwoHostsServeTheSameModel', () => {
    const report = computeDrift(
      input({
        inventory: [
          inventoryFile('gemma-a', 'gpu1', [0], 2301, { servedName: 'gemma' }),
          inventoryFile('gemma-b', 'gpu2', [0], 2301, { servedName: 'gemma' }),
        ],
        serving: [servingRow('gpu1', 'gemma', 2301, { managedAs: 'gemma-a' }), servingRow('gpu2', 'gemma', 2301, { managedAs: 'gemma-b' })],
        backends: [backend('gemma', 'one', 'http://gpu1:2301/v1'), backend('gemma', 'two', 'http://10.0.0.2:2301/v1')],
      }),
    );
    const gemma = row(report.rows, 'gemma');
    expect(gemma.placements.map((p) => [p.host, p.routedBy])).toEqual([
      ['gpu1', ['gemma/one']],
      ['gpu2', ['gemma/two']],
    ]);
    expect(gemma.status).toBe('ok');
  });

  it('marksABackendOutside40sotunAsInformationNotDrift', () => {
    const report = computeDrift(input({ inventory: [], serving: [], backends: [backend('lab', 'b', 'http://lab-box:8000/v1')] }));
    const lab = row(report.rows, 'lab');
    expect(kinds(lab)).toEqual(['routes-elsewhere']);
    expect(lab.status).toBe('ok');
  });

  it('ignoresPaidProviders', () => {
    const report = computeDrift(input({ backends: [backend('gpt-5', 'openai', 'https://api.openai.com/v1', { provider: 'openai' })] }));
    expect(report.rows).toEqual([]);
  });

  it('doesNotCallAServerOnAnUnansweredHostMissing', () => {
    const report = computeDrift(
      input({
        inventory: [inventoryFile('gemma-b', 'gpu2', [0], 2301, { servedName: 'gemma' })],
        serving: [],
        unanswered: ['gpu2'],
        backends: [backend('gemma', 'two', 'http://10.0.0.2:2301/v1')],
      }),
    );
    const gemma = row(report.rows, 'gemma');
    expect(kinds(gemma)).toEqual(['host-unanswered']);
    expect(gemma.partialHosts).toEqual(['gpu2']);
    expect(gemma.status).toBe('unknown');
    expect(report.unansweredHosts).toEqual(['gpu2']);
  });

  it('saysWhatItDoesNotKnowWhenAListIsMissing', () => {
    const noInventory = computeDrift(input({ inventory: null, serving: [servingRow('gpu1', 'm', 2301, { managedAs: null })], backends: [backend('m', 'b', 'http://gpu1:2301')] }));
    const m = row(noInventory.rows, 'm');
    expect(m).toMatchObject({ wanted: null, status: 'unknown' });
    expect(m.summary).toBe('inventory not read, 1 answers, the gateway routes to 1');
    expect(kinds(m)).toEqual([]); // no "not in inventory" when the inventory was not read

    const noServing = computeDrift(input({ inventory: [inventoryFile('m', 'gpu1', [0], 2301)], serving: null, backends: [] }));
    expect(row(noServing.rows, 'm')).toMatchObject({ running: null, answering: null, status: 'unknown', issues: [] });

    const noBackends = computeDrift(input({ inventory: [], serving: [servingRow('gpu1', 'm', 2301, { managedAs: null })], backends: null }));
    expect(row(noBackends.rows, 'm')).toMatchObject({ routed: null });
    expect(kinds(row(noBackends.rows, 'm'))).toEqual(['not-in-inventory']);
  });

  it('listsUnreadableInventoryFilesApart', () => {
    const report = computeDrift(input({ inventory: [inventoryFile('broken', '', [], 0, { error: 'Not TOML: x' })] }));
    expect(report.rows).toEqual([]);
    expect(report.unreadable).toEqual([{ name: 'broken', path: 'inventory/servers/broken.toml', error: 'Not TOML: x' }]);
  });

  it('putsTheRowsThatDriftFirst', () => {
    const report = computeDrift(
      input({
        inventory: [inventoryFile('a', 'gpu1', [0], 2301), inventoryFile('z', 'gpu1', [1], 2302)],
        serving: [servingRow('gpu1', 'a', 2301, { managedAs: 'a' })],
        backends: [backend('a', 'b', 'http://gpu1:2301'), backend('z', 'b', 'http://gpu1:2302')],
      }),
    );
    expect(report.rows.map((r) => [r.model, r.status])).toEqual([
      ['z', 'drift'],
      ['a', 'ok'],
    ]);
  });

  it('isEmptyWithNothing', () => {
    expect(computeDrift({ inventory: null, serving: null, backends: null })).toEqual({ rows: [], unreadable: [], unansweredHosts: [] });
  });
});

describe('driftSummary', () => {
  it('saysOneAnswer', () => {
    expect(driftSummary({ wanted: 1, answering: 1, routed: 0 })).toBe('inventory wants 1, 1 answers, the gateway routes to 0');
    expect(driftSummary({ wanted: 3, answering: 0, routed: null })).toBe('inventory wants 3, 0 answer, gateway routes not known');
  });
});
