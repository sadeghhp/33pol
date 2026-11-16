/**
 * What 40sotun's hub answers under /admin/40sotun/api, in the console's types.
 *
 * The shapes are the hub's (khaju `hub/sotun40_hub/app.py`, `nodes.py`, `inventory.py`) and the
 * node agent's status and serving reports it passes on (`agent/node_agent/gpu.py`, `procs.py`,
 * `serving.py`). The hub is another deployment with its own release cadence, so every reader here
 * is lenient: a missing or mistyped field becomes null or empty, never an exception, and a row
 * without the field that names it is dropped.
 */

/** A failure the hub or an agent reports in place of an answer. */
export interface HubFailure {
  code: string;
  message: string;
}

/** `GET /api/me`. */
export interface HubMe {
  /** `key …abcd`: the last four characters of the key that signed in. */
  actor: string;
  /** `operator`, or `viewer` when the hub runs with SOTUN40_SIGN_IN=admin. */
  role: string;
  expiresAt: number | null;
  canWrite: boolean;
  version: string;
}

/** A process nvidia-smi lists on a GPU, matched to a model server when it is one. */
export interface HubGpuProcess {
  pid: number | null;
  memoryMiB: number | null;
  /** `model` when the process is (part of) a model server, else `other`. */
  kind: string;
  /** The model server's served name; empty for other processes. */
  servedName: string;
  containerId: string;
}

export interface HubGpu {
  index: number;
  uuid: string;
  name: string;
  memoryUsedMiB: number | null;
  memoryTotalMiB: number | null;
  utilizationPct: number | null;
  temperatureC: number | null;
  powerW: number | null;
  powerLimitW: number | null;
  processes: HubGpuProcess[];
}

/** A vLLM server the agent found running on the host (`procs.ModelServer.to_json`). */
export interface HubHostServer {
  pid: number | null;
  model: string;
  servedName: string;
  port: number | null;
  containerName: string;
  /** CUDA_VISIBLE_DEVICES as the process saw it, e.g. `"2,3"`; empty when unknown. */
  visibleDevices: string;
  maxModelLen: number | null;
}

/** The agent's `/v1/status`, as the hub last received it. */
export interface HubNodeStatus {
  name: string;
  agentVersion: string;
  time: number | null;
  gpuOk: boolean;
  gpuError: HubFailure | null;
  gpus: HubGpu[];
  servers: HubHostServer[];
}

export interface HubNode {
  id: string;
  address: string;
  /** null until the hub's first poll of the host finished. */
  reachable: boolean | null;
  error: HubFailure | null;
  lastOkAt: number | null;
  lastPollAt: number | null;
  /** The last answer; it stays when the host stops answering, so read `reachable` with it. */
  status: HubNodeStatus | null;
}

/** `GET /api/nodes`. */
export interface HubNodes {
  time: number | null;
  pollSeconds: number | null;
  nodes: HubNode[];
}

/** Whether a host answered the hub's question at all (`from_every_host`). */
export interface HubHostAnswer {
  id: string;
  ok: boolean;
  error: HubFailure | null;
}

/** One model server and whether it answers (`serving.report`, with the host the hub asked). */
export interface HubServingRow {
  node: string;
  servedName: string;
  /** Every name the server answers to (vLLM's /v1/models). Empty when it did not answer. */
  servedNames: string[];
  model: string;
  /** `127.0.0.1:2301`, as seen from the host. */
  address: string;
  containerName: string;
  /** The inventory file's name when 40sotun runs it; null for a server started by hand. */
  managedAs: string | null;
  healthy: boolean;
  status: number | null;
  ms: number | null;
  error: string;
  contextTokens: number | null;
}

/** `GET /api/serving`. */
export interface HubServing {
  time: number | null;
  nodes: HubHostAnswer[];
  servers: HubServingRow[];
}

/** One file of inventory/servers on main (`inventory.entry`). */
export interface HubInventoryServer {
  name: string;
  path: string;
  /** Why the hub could not read the file; empty when it could. */
  error: string;
  host: string;
  gpus: number[];
  shared: boolean;
  model: string;
  servedName: string;
  port: number | null;
  replaces: string[];
}

/** `GET /api/inventory`. */
export interface HubInventory {
  commit: string;
  branch: string;
  servers: HubInventoryServer[];
  canPropose: boolean;
}

/** `GET /api/changes`: merge requests the 40sotun console opened that still wait. */
export interface HubChange {
  iid: number;
  url: string;
  node: string;
  gpus: number[];
  removes: string[];
  adds: string[];
  actor: string;
  at: number | null;
}

/** `GET /api/audit`. */
export interface HubAuditEntry {
  id: number;
  at: number | null;
  actor: string;
  action: string;
  node: string;
  target: string;
  outcome: string;
  detail: string;
}

/** `GET /api/nodes/{id}/history`: per point, per GPU index, the four readings in `fields` order. */
export interface HubHistory {
  id: string;
  fields: string[];
  points: { t: number; gpus: Record<string, (number | null)[]> }[];
}

type Obj = Record<string, unknown>;

function obj(value: unknown): Obj | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null;
}

function list(value: unknown): Obj[] {
  return Array.isArray(value) ? value.map(obj).filter((row): row is Obj => row !== null) : [];
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function int(value: unknown): number | null {
  return Number.isInteger(value) ? (value as number) : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function ints(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((v): v is number => Number.isInteger(v)) : [];
}

export function readFailure(value: unknown): HubFailure | null {
  const o = obj(value);
  if (!o) return null;
  return { code: str(o.code), message: str(o.message) || str(o.title) };
}

export function readMe(data: unknown): HubMe | null {
  const o = obj(data);
  if (!o || typeof o.role !== 'string') return null;
  return {
    actor: str(o.actor),
    role: o.role,
    expiresAt: num(o.expiresAt),
    canWrite: o.canWrite === true,
    version: str(o.version),
  };
}

function readGpu(o: Obj): HubGpu | null {
  const index = int(o.index);
  if (index === null) return null;
  return {
    index,
    uuid: str(o.uuid),
    name: str(o.name),
    memoryUsedMiB: num(o.memoryUsedMiB),
    memoryTotalMiB: num(o.memoryTotalMiB),
    utilizationPct: num(o.utilizationPct),
    temperatureC: num(o.temperatureC),
    powerW: num(o.powerW),
    powerLimitW: num(o.powerLimitW),
    processes: list(o.processes).map((p) => ({
      pid: int(p.pid),
      memoryMiB: num(p.memoryMiB),
      kind: str(p.kind) || 'other',
      servedName: str(p.servedName),
      containerId: str(p.containerId),
    })),
  };
}

function readStatus(value: unknown): HubNodeStatus | null {
  const o = obj(value);
  if (!o) return null;
  const gpu = obj(o.gpu);
  return {
    name: str(o.name),
    agentVersion: str(o.agentVersion),
    time: num(o.time),
    gpuOk: gpu?.ok === true,
    gpuError: readFailure(gpu?.error),
    gpus: list(gpu?.gpus)
      .map(readGpu)
      .filter((g): g is HubGpu => g !== null)
      .sort((a, b) => a.index - b.index),
    servers: list(o.servers).map((s) => ({
      pid: int(s.pid),
      model: str(s.model),
      servedName: str(s.servedName),
      port: int(s.port),
      containerName: str(s.containerName),
      visibleDevices: str(s.visibleDevices),
      maxModelLen: int(s.maxModelLen),
    })),
  };
}

export function readNodes(data: unknown): HubNodes {
  const o = obj(data);
  return {
    time: num(o?.time),
    pollSeconds: num(o?.pollSeconds),
    nodes: list(o?.nodes)
      .filter((n) => typeof n.id === 'string' && n.id)
      .map((n) => ({
        id: n.id as string,
        address: str(n.address),
        reachable: typeof n.reachable === 'boolean' ? n.reachable : null,
        error: readFailure(n.error),
        lastOkAt: num(n.lastOkAt),
        lastPollAt: num(n.lastPollAt),
        status: readStatus(n.status),
      })),
  };
}

function readHostAnswers(value: unknown): HubHostAnswer[] {
  return list(value)
    .filter((n) => typeof n.id === 'string' && n.id)
    .map((n) => ({ id: n.id as string, ok: n.ok === true, error: readFailure(n.error) }));
}

export function readServing(data: unknown): HubServing {
  const o = obj(data);
  return {
    time: num(o?.time),
    nodes: readHostAnswers(o?.nodes),
    servers: list(o?.servers)
      .filter((s) => typeof s.node === 'string' && typeof s.servedName === 'string')
      .map((s) => ({
        node: s.node as string,
        servedName: s.servedName as string,
        servedNames: strings(s.servedNames),
        model: str(s.model),
        address: str(s.address),
        containerName: str(s.containerName),
        managedAs: typeof s.managedAs === 'string' && s.managedAs ? s.managedAs : null,
        healthy: s.healthy === true,
        status: int(s.status),
        ms: num(s.ms),
        error: str(s.error),
        contextTokens: int(s.contextTokens),
      })),
  };
}

export function readInventory(data: unknown): HubInventory {
  const o = obj(data);
  return {
    commit: str(o?.commit),
    branch: str(o?.branch),
    canPropose: o?.canPropose === true,
    servers: list(o?.servers)
      .filter((s) => typeof s.name === 'string' && s.name)
      .map((s) => ({
        name: s.name as string,
        path: str(s.path),
        error: str(s.error),
        host: str(s.host),
        gpus: ints(s.gpus),
        shared: s.shared === true,
        model: str(s.model),
        servedName: str(s.servedName) || (s.name as string),
        port: int(s.port),
        replaces: strings(s.replaces),
      })),
  };
}

export function readChanges(data: unknown): HubChange[] {
  return list(obj(data)?.changes)
    .filter((c) => Number.isInteger(c.iid))
    .map((c) => ({
      iid: c.iid as number,
      url: str(c.url),
      node: str(c.node),
      gpus: ints(c.gpus),
      removes: strings(c.removes),
      adds: strings(c.adds),
      actor: str(c.actor),
      at: num(c.at),
    }));
}

export function readAudit(data: unknown): HubAuditEntry[] {
  return list(obj(data)?.entries)
    .filter((e) => Number.isInteger(e.id))
    .map((e) => ({
      id: e.id as number,
      at: num(e.at),
      actor: str(e.actor),
      action: str(e.action),
      node: str(e.node),
      target: str(e.target),
      outcome: str(e.outcome),
      detail: str(e.detail),
    }));
}

export function readHistory(data: unknown): HubHistory | null {
  const o = obj(data);
  if (!o || typeof o.id !== 'string') return null;
  return {
    id: o.id,
    fields: strings(o.fields),
    points: list(o.points)
      .filter((p) => typeof p.t === 'number')
      .map((p) => {
        const gpus: Record<string, (number | null)[]> = {};
        for (const [index, readings] of Object.entries(obj(p.gpus) ?? {})) {
          if (Array.isArray(readings)) gpus[index] = readings.map(num);
        }
        return { t: p.t as number, gpus };
      }),
  };
}

/** How the hub names the key a session was opened with (`auth.actor_label`). */
export function actorLabelOf(key: string): string {
  return 'key …' + key.slice(-4);
}
