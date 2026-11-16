import { describe, expect, it } from 'vitest';
import { gpuCardTotals, selectGpuCards, visibleIndexes } from './gpuCards';
import { readInventory, readNodes, readServing } from './sotun40';
import { gpu, hostServer, inventoryFile, modelProcess, rawInventory, rawNodes, rawServing, servingRow } from './sotun40.fixtures';

describe('visibleIndexes', () => {
  const gpus = readNodes(rawNodes([gpu(0), gpu(1), gpu(2)])).nodes[0].status!.gpus;

  it('readsIndexesAndUuids', () => {
    expect(visibleIndexes('0,2', gpus)).toEqual([0, 2]);
    expect(visibleIndexes('GPU-1', gpus)).toEqual([1]);
    expect(visibleIndexes(' 1 , GPU-2 ', gpus)).toEqual([1, 2]);
  });

  it('ignoresWhatTheHostDoesNotHave', () => {
    expect(visibleIndexes('', gpus)).toEqual([]);
    expect(visibleIndexes('7,all', gpus)).toEqual([]);
  });
});

describe('selectGpuCards', () => {
  const nodes = readNodes(
    rawNodes(
      [
        gpu(0, { utilizationPct: 87, memoryUsedMiB: 72000, temperatureC: 66, processes: [modelProcess('gemma-3-27b', 71000)] }),
        gpu(1, { processes: [modelProcess('Qwen3.8-27B')] }),
        gpu(2, { memoryUsedMiB: 0, utilizationPct: 0 }),
        gpu(3),
      ],
      [hostServer('gemma-3-27b', 2301, '0'), hostServer('embed', 2302, '3')],
    ),
  );
  const serving = readServing(
    rawServing([
      servingRow('gpu1', 'gemma-3-27b', 2301, { managedAs: 'gemma-a' }),
      servingRow('gpu1', 'Qwen3.8-27B', 2238, { managedAs: null, healthy: false, error: '/health answered 503' }),
      servingRow('gpu1', 'embed', 2302, { managedAs: 'embed' }),
    ]),
  );
  const inventory = readInventory(
    rawInventory([
      inventoryFile('gemma-a', 'gpu1', [0], 2301, { servedName: 'gemma-3-27b' }),
      inventoryFile('chat', 'gpu1', [2], 2303, { servedName: 'Chat' }),
      inventoryFile('embed', 'gpu1', [3], 2302),
    ]),
  );

  const hosts = selectGpuCards(nodes, serving, inventory);
  const card = (host: string, index: number) => hosts.find((h) => h.host === host)!.cards.find((c) => c.index === index)!;

  it('keepsTheHubsHostOrder', () => {
    expect(hosts.map((h) => [h.host, h.reachable])).toEqual([
      ['gpu1', true],
      ['gpu2', false],
    ]);
  });

  it('givesLoadMemoryAndTemperature', () => {
    expect(card('gpu1', 0)).toMatchObject({
      loadPct: 87,
      memoryUsedMiB: 72000,
      memoryTotalMiB: 81559,
      memoryPct: 88,
      temperatureC: 66,
      powerW: 90,
      name: 'NVIDIA H100 80GB HBM3',
    });
  });

  it('saysWhichServerIsOnTheCardAndThatItAnswers', () => {
    expect(card('gpu1', 0).servers).toEqual([
      { servedName: 'gemma-3-27b', healthy: true, error: '', inventoryName: 'gemma-a', memoryMiB: 71000 },
    ]);
    expect(card('gpu1', 0).health).toBe('healthy');
  });

  it('marksACardWhoseServerDoesNotAnswer', () => {
    expect(card('gpu1', 1)).toMatchObject({ health: 'unhealthy' });
    expect(card('gpu1', 1).servers[0]).toMatchObject({ servedName: 'Qwen3.8-27B', healthy: false, error: '/health answered 503', inventoryName: null });
  });

  it('readsTheCardFromTheContainersDevicesWithoutAProcessList', () => {
    expect(card('gpu1', 3).servers).toEqual([{ servedName: 'embed', healthy: true, error: '', inventoryName: 'embed', memoryMiB: null }]);
  });

  it('saysAnIdleCardIsWantedByAFileThatDoesNotRun', () => {
    expect(card('gpu1', 2)).toMatchObject({ health: 'idle', servers: [], wantedBy: ['chat'] });
    expect(card('gpu1', 0).wantedBy).toEqual([]);
  });

  it('marksTheLastReadingsOfAnUnreachableHostStale', () => {
    expect(card('gpu2', 0)).toMatchObject({ stale: true, health: 'unknown' });
    expect(hosts[1].error?.code).toBe('unreachable');
  });

  it('isUnknownWithoutTheServingList', () => {
    const blind = selectGpuCards(nodes, null);
    expect(blind[0].cards.find((c) => c.index === 0)!.health).toBe('unknown');
    expect(blind[0].cards.find((c) => c.index === 2)!.health).toBe('idle');
  });

  it('countsOtherProcesses', () => {
    const n = readNodes(rawNodes([gpu(0, { processes: [{ pid: 1, memoryMiB: 10, kind: 'other', servedName: '' }] })]));
    expect(selectGpuCards(n, null)[0].cards[0]).toMatchObject({ otherProcesses: 1, servers: [], health: 'idle' });
  });

  it('sumsMemoryOfOneServersProcessesOnACard', () => {
    const n = readNodes(rawNodes([gpu(0, { processes: [modelProcess('m', 100), modelProcess('m', 50)] })]));
    expect(selectGpuCards(n, null)[0].cards[0].servers[0].memoryMiB).toBe(150);
  });

  it('reportsANvidiaSmiFailureOnTheHost', () => {
    const raw = rawNodes([]);
    (raw.nodes[0].status.gpu as Record<string, unknown>) = { ok: false, error: { code: 'nvml', message: 'Failed to initialize NVML' }, gpus: [] };
    const [h] = selectGpuCards(readNodes(raw), null);
    expect(h.gpuError).toEqual({ code: 'nvml', message: 'Failed to initialize NVML' });
    expect(h.cards).toEqual([]);
  });

  it('isEmptyWithoutNodes', () => {
    expect(selectGpuCards(null, null)).toEqual([]);
  });

  it('totalsForTheHomeStrip', () => {
    expect(gpuCardTotals(hosts)).toEqual({ cards: 5, unhealthy: 1, idle: 1, unknown: 1 });
  });
});
