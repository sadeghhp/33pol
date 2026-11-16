/**
 * Raw hub answers for tests, in the shapes khaju's hub tests use (hub/tests/test_hub.py: status_of,
 * FakeAgent.serving, the inventory files) and the agent's reports (agent/node_agent/gpu.py,
 * procs.py, serving.py). Two hosts: gpu1 answers, gpu2 does not.
 */

export function gpu(index: number, over: Record<string, unknown> = {}) {
  return {
    index,
    uuid: `GPU-${index}`,
    name: 'NVIDIA H100 80GB HBM3',
    memoryUsedMiB: 1000,
    memoryTotalMiB: 81559,
    utilizationPct: 12,
    temperatureC: 41,
    powerW: 90,
    powerLimitW: 700,
    eccUncorrected: 0,
    pciBusId: `0000:0${index}:00.0`,
    numaNode: 0,
    error: null,
    processes: [],
    ...over,
  };
}

export function modelProcess(servedName: string, memoryMiB: number | null = 70000) {
  return { pid: 4242, memoryMiB, kind: 'model', servedName, serverPid: 4242, user: 'root', containerId: 'abc123', command: 'python3', source: 'nvidia-smi' };
}

export function hostServer(servedName: string, port: number, visibleDevices: string) {
  return {
    pid: 4242,
    model: `/data/huggingface/hub2/${servedName}`,
    servedName,
    port: 8000,
    hostPorts: [port],
    tensorParallel: 1,
    gpuMemoryUtilization: 0.9,
    maxModelLen: 131072,
    containerId: 'abc123',
    containerName: `40sotun-${servedName.toLowerCase()}`,
    startedAt: 1.0,
    visibleDevices,
  };
}

export function rawNodes(gpu1Gpus: unknown[], gpu1Servers: unknown[] = []) {
  return {
    time: 100,
    pollSeconds: 5,
    nodes: [
      {
        id: 'gpu1',
        address: 'gpu1.test:7070',
        reachable: true,
        error: null,
        lastOkAt: 99,
        lastPollAt: 99,
        status: { name: 'gpu1', agentVersion: '0.5.0', gpu: { ok: true, error: null, gpus: gpu1Gpus }, servers: gpu1Servers },
      },
      {
        id: 'gpu2',
        address: '10.0.0.2:7070',
        reachable: false,
        error: { code: 'unreachable', message: 'The agent on gpu2 did not answer at 10.0.0.2:7070: connection refused' },
        lastOkAt: 50,
        lastPollAt: 99,
        status: { name: 'gpu2', agentVersion: '0.5.0', gpu: { ok: true, error: null, gpus: [gpu(0)] }, servers: [] },
      },
    ],
  };
}

export function servingRow(node: string, servedName: string, port: number, over: Record<string, unknown> = {}) {
  return {
    node,
    servedName,
    servedNames: [servedName],
    model: `/data/huggingface/hub2/${servedName}`,
    address: `127.0.0.1:${port}`,
    containerName: `40sotun-${servedName.toLowerCase()}`,
    managedAs: servedName.toLowerCase(),
    startedAt: 1.0,
    healthy: true,
    status: 200,
    ms: 12,
    error: '',
    contextTokens: 131072,
    contextFrom: 'server',
    ...over,
  };
}

export function rawServing(rows: unknown[], unanswered: string[] = []) {
  const hosts = ['gpu1', 'gpu2'];
  return {
    time: 100,
    nodes: hosts.map((id) =>
      unanswered.includes(id)
        ? { id, ok: false, error: { code: 'unreachable', message: `The agent on ${id} did not answer.` } }
        : { id, ok: true, error: null },
    ),
    servers: rows,
  };
}

export function inventoryFile(name: string, host: string, gpus: number[], port: number, over: Record<string, unknown> = {}) {
  return {
    name,
    path: `inventory/servers/${name}.toml`,
    content: '',
    error: '',
    host,
    gpus,
    shared: false,
    model: `/data/huggingface/hub2/${name}`,
    revision: '',
    image: 'vllm/vllm-openai:v1',
    port,
    servedName: name,
    replaces: [],
    args: [],
    hasEnv: false,
    ...over,
  };
}

export function rawInventory(files: unknown[]) {
  return { commit: 'abc123', branch: 'main', servers: files, canPropose: true };
}

export function backend(modelId: string, name: string, url: string, over: Record<string, unknown> = {}) {
  return {
    modelId,
    backend: name,
    url,
    maxContextLength: 131072,
    priority: 'primary',
    upstreamModel: modelId,
    provider: 'self-hosted',
    inFlight: 0,
    labels: {},
    isHealthy: true,
    state: 'serving',
    alias: null,
    statusCode: 200,
    error: null,
    lastCheckedUtc: '2026-11-16T10:00:00Z',
    lastTransitionUtc: null,
    ...over,
  };
}
