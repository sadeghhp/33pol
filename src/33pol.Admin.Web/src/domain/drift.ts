import type { HubInventory, HubNodes, HubServing, HubServingRow } from './sotun40';

/**
 * Drift between what should run on the GPUs, what does, and what the gateway sends traffic to.
 *
 * Three lists, joined by the name a model is served as:
 * - 40sotun's inventory (`GET /admin/40sotun/api/inventory`): one file per model server that
 *   should run, with its host, GPUs and port;
 * - 40sotun's serving list (`GET /admin/40sotun/api/serving`): every model server the hosts run
 *   and whether it answers;
 * - the gateway's backends (`GET /admin/api/backends`): where each self-hosted model is routed.
 *
 * A gateway backend is placed on a host by its URL (the host's hub address or name) and on a
 * server by its port: the serving list reports the port each server answers on, as the host sees
 * it, which is the port the gateway calls.
 */

/** One row of `GET /admin/api/backends` (BackendAdminDto, camelCase), the fields drift reads. */
export interface GatewayBackend {
  modelId: string;
  backend: string;
  url: string;
  upstreamModel: string;
  provider: string;
  /** `serving` or `stopped`. */
  state: string;
  isHealthy: boolean;
  alias: string;
}

const SELF_HOSTED = 'self-hosted';

export function readBackends(data: unknown): GatewayBackend[] {
  const rows = Array.isArray(data)
    ? data
    : Array.isArray((data as { items?: unknown } | null)?.items)
      ? (data as { items: unknown[] }).items
      : [];
  return rows
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .filter((r) => typeof r.modelId === 'string' && typeof r.backend === 'string')
    .map((r) => ({
      modelId: r.modelId as string,
      backend: r.backend as string,
      url: typeof r.url === 'string' ? r.url : '',
      upstreamModel: typeof r.upstreamModel === 'string' ? r.upstreamModel : '',
      provider: typeof r.provider === 'string' ? r.provider : '',
      state: typeof r.state === 'string' ? r.state : '',
      isHealthy: r.isHealthy === true,
      alias: typeof r.alias === 'string' ? r.alias : '',
    }));
}

export type DriftIssueKind =
  /** An inventory file names a host, and no server of that name runs there. */
  | 'not-running'
  /** A server runs and does not answer. */
  | 'not-answering'
  /** A server runs with no inventory file: started by hand, or its file was removed. */
  | 'not-in-inventory'
  /** A server answers and the gateway has no backend that reaches it. */
  | 'not-routed'
  /** The gateway has a backend for it, stopped. */
  | 'route-stopped'
  /** A gateway backend points at a 40sotun host where no server of that name answers that port. */
  | 'routes-to-nothing'
  /** A self-hosted gateway backend on a host 40sotun does not know. Information, not drift. */
  | 'routes-elsewhere'
  /** A host did not answer the hub, so what it runs is unknown. */
  | 'host-unanswered';

export interface DriftIssue {
  kind: DriftIssueKind;
  host: string | null;
  /** Plain-language sentence for the UI. */
  message: string;
}

/** One model server, as far as any of the three lists knows it. */
export interface DriftPlacement {
  host: string | null;
  /** From the inventory file; empty when the server has no file. */
  gpus: number[];
  port: number | null;
  /** The inventory file's name, when there is one. */
  inventoryName: string | null;
  /** True when the serving list has the server; healthy says whether it answers. */
  running: boolean;
  healthy: boolean | null;
  /** The gateway backends that reach this server: `model/backend`. */
  routedBy: string[];
}

export type DriftStatus = 'ok' | 'drift' | 'unknown';

export interface DriftRow {
  /** The name the model is served as (vLLM `--served-model-name`, the gateway's upstream model). */
  model: string;
  /** The gateway model ids that route to it. */
  gatewayModels: string[];
  /** Inventory files for it; null when the inventory could not be read. */
  wanted: number | null;
  /** Servers of it that run; null when the serving list could not be read. */
  running: number | null;
  /** Of those, the ones that answer. */
  answering: number | null;
  /** Gateway backends for it that are serving (not stopped); null without the gateway's list. */
  routed: number | null;
  placements: DriftPlacement[];
  issues: DriftIssue[];
  /** Hosts that did not answer the serving question: `running`/`answering` may be low. */
  partialHosts: string[];
  status: DriftStatus;
  /** "inventory wants 2, 1 answers, the gateway routes to 2". */
  summary: string;
}

export interface DriftInput {
  inventory: HubInventory | null;
  serving: HubServing | null;
  backends: GatewayBackend[] | null;
  /** Used to place gateway backends on a host by its address. Optional: host names work too. */
  nodes?: HubNodes | null;
}

export interface DriftReport {
  rows: DriftRow[];
  /** Inventory files the hub could not read, with its reason. */
  unreadable: { name: string; path: string; error: string }[];
  /** Hosts that did not answer the serving question. */
  unansweredHosts: string[];
}

/** `127.0.0.1:2240` or `http://gpu1:2240/v1` → 2240. */
export function portOf(address: string): number | null {
  const fromUrl = (() => {
    try {
      const u = new URL(address.includes('://') ? address : `http://${address}`);
      if (u.port) return Number(u.port);
      return address.includes('://') ? (u.protocol === 'https:' ? 443 : 80) : null;
    } catch {
      return null;
    }
  })();
  return fromUrl !== null && Number.isInteger(fromUrl) ? fromUrl : null;
}

function hostnameOf(address: string): string {
  try {
    return new URL(address.includes('://') ? address : `http://${address}`).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Which 40sotun host a gateway backend URL points at: one whose hub address has the same host
 * name, or whose id is the URL's host name or its first label (`gpu1`, `gpu1.lan`).
 */
export function hostOfUrl(url: string, hosts: { id: string; address: string }[]): string | null {
  const name = hostnameOf(url);
  if (!name) return null;
  for (const h of hosts) {
    const addressName = h.address ? hostnameOf(h.address) : '';
    if (addressName && addressName === name) return h.id;
  }
  for (const h of hosts) {
    const id = h.id.toLowerCase();
    if (name === id || name.startsWith(id + '.')) return h.id;
  }
  return null;
}

function servingNames(row: HubServingRow): string[] {
  return row.servedNames.length ? [row.servedName, ...row.servedNames] : [row.servedName];
}

function backendNames(b: GatewayBackend): string[] {
  return [b.upstreamModel, b.modelId, b.alias].filter((n) => !!n);
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

export function driftSummary(row: Pick<DriftRow, 'wanted' | 'answering' | 'routed'>): string {
  const parts = [
    row.wanted === null ? 'inventory not read' : `inventory wants ${row.wanted}`,
    row.answering === null ? 'serving not known' : `${row.answering} ${plural(row.answering, 'answers', 'answer')}`,
    row.routed === null ? 'gateway routes not known' : `the gateway routes to ${row.routed}`,
  ];
  return parts.join(', ');
}

interface Building {
  model: string;
  gatewayModels: Set<string>;
  placements: DriftPlacement[];
  issues: DriftIssue[];
}

/** Joins the three lists into one row per served model, the rows that drift first. */
export function computeDrift(input: DriftInput): DriftReport {
  const { inventory, serving, backends } = input;
  const hosts = new Map<string, string>();
  for (const n of input.nodes?.nodes ?? []) hosts.set(n.id, n.address);
  for (const n of serving?.nodes ?? []) if (!hosts.has(n.id)) hosts.set(n.id, '');
  for (const s of inventory?.servers ?? []) if (s.host && !hosts.has(s.host)) hosts.set(s.host, '');
  const hostList = [...hosts].map(([id, address]) => ({ id, address }));
  const unansweredHosts = (serving?.nodes ?? []).filter((n) => !n.ok).map((n) => n.id);
  const unanswered = new Set(unansweredHosts);

  const rows = new Map<string, Building>();
  const rowFor = (model: string): Building => {
    let row = rows.get(model);
    if (!row) {
      row = { model, gatewayModels: new Set(), placements: [], issues: [] };
      rows.set(model, row);
    }
    return row;
  };

  // 1. What runs. Every serving row is a placement of the model it is served as.
  const servingPlacement = new Map<HubServingRow, { row: Building; placement: DriftPlacement }>();
  for (const s of serving?.servers ?? []) {
    const row = rowFor(s.servedName);
    const placement: DriftPlacement = {
      host: s.node,
      gpus: [],
      port: portOf(s.address),
      inventoryName: null,
      running: true,
      healthy: s.healthy,
      routedBy: [],
    };
    row.placements.push(placement);
    servingPlacement.set(s, { row, placement });
  }

  // 2. What should run. A file matches a server on its host by the name 40sotun manages it as,
  // else by the served name.
  const claimed = new Set<HubServingRow>();
  const readable = (inventory?.servers ?? []).filter((f) => !f.error);
  for (const file of readable) {
    const onHost = (serving?.servers ?? []).filter((s) => s.node === file.host && !claimed.has(s));
    const match =
      onHost.find((s) => s.managedAs === file.name) ??
      onHost.find((s) => !s.managedAs && servingNames(s).includes(file.servedName));
    if (match) {
      claimed.add(match);
      const { placement } = servingPlacement.get(match)!;
      placement.inventoryName = file.name;
      placement.gpus = file.gpus;
      placement.port ??= file.port;
      continue;
    }
    rowFor(file.servedName).placements.push({
      host: file.host,
      gpus: file.gpus,
      port: file.port,
      inventoryName: file.name,
      running: false,
      healthy: null,
      routedBy: [],
    });
  }

  // 3. Where the gateway sends traffic.
  const selfHosted = (backends ?? []).filter((b) => !b.provider || b.provider === SELF_HOSTED);
  const backendTargets = new Map<GatewayBackend, { row: Building; placement: DriftPlacement | null; host: string | null }>();
  for (const b of selfHosted) {
    const names = backendNames(b);
    const host = hostOfUrl(b.url, hostList);
    const port = portOf(b.url);
    const candidates = [...servingPlacement].filter(([s]) => names.some((n) => servingNames(s).includes(n)));
    // Same host and port; else, on its host, the only server of that name whose port is not
    // known; with no known host, the only server of that name on that port.
    const onlyOne = <T,>(found: T[]): T | undefined => (found.length === 1 ? found[0] : undefined);
    const target =
      host !== null
        ? (candidates.find(([s, p]) => s.node === host && p.placement.port === port) ??
          onlyOne(candidates.filter(([s, p]) => s.node === host && (port === null || p.placement.port === null))))
        : onlyOne(candidates.filter(([, p]) => port !== null && p.placement.port === port));
    if (target) {
      const { row, placement } = target[1];
      placement.routedBy.push(`${b.modelId}/${b.backend}`);
      row.gatewayModels.add(b.modelId);
      backendTargets.set(b, { row, placement, host });
      continue;
    }
    // Not reaching a running server: put it on the row of a file that should be there, if any.
    const row = rowFor(names.find((n) => rows.has(n)) || b.upstreamModel || b.modelId);
    row.gatewayModels.add(b.modelId);
    const planned = row.placements.find((p) => !p.running && p.host === host && (port === null || p.port === port));
    if (planned) planned.routedBy.push(`${b.modelId}/${b.backend}`);
    else
      row.placements.push({
        host,
        gpus: [],
        port,
        inventoryName: null,
        running: false,
        healthy: null,
        routedBy: [`${b.modelId}/${b.backend}`],
      });
    backendTargets.set(b, { row, placement: planned ?? null, host });
  }

  // 4. The issues, per row.
  for (const [b, { row, placement, host }] of backendTargets) {
    const label = `${b.modelId}/${b.backend}`;
    if (b.state && b.state !== 'serving') {
      if (placement?.running && placement.healthy) {
        row.issues.push({ kind: 'route-stopped', host, message: `The gateway's backend ${label} is stopped, and the server it reaches answers.` });
      }
      continue;
    }
    // Reaching a server, or a file's server that does not run: that file's issue says it.
    if (placement) continue;
    if (host === null) {
      row.issues.push({ kind: 'routes-elsewhere', host: null, message: `The gateway's backend ${label} points at ${hostnameOf(b.url) || b.url}, which is not a 40sotun host.` });
    } else if (!unanswered.has(host) && serving) {
      row.issues.push({ kind: 'routes-to-nothing', host, message: `The gateway's backend ${label} routes to ${host}, where no server of ${row.model} answers on port ${portOf(b.url) ?? '?'}.` });
    }
  }

  for (const row of rows.values()) {
    for (const p of row.placements) {
      const where = p.host ?? 'an unknown host';
      if (p.inventoryName && !p.running && serving && p.host && !unanswered.has(p.host)) {
        row.issues.push({ kind: 'not-running', host: p.host, message: `Inventory file ${p.inventoryName} wants ${row.model} on ${where}${p.gpus.length ? `, GPU ${p.gpus.join(', ')}` : ''}, and it does not run there.` });
      }
      if (p.running && !p.healthy) {
        row.issues.push({ kind: 'not-answering', host: p.host, message: `${row.model} runs on ${where} and does not answer.` });
      }
      if (p.running && !p.inventoryName && inventory) {
        row.issues.push({ kind: 'not-in-inventory', host: p.host, message: `${row.model} runs on ${where} with no inventory file.` });
      }
      if (p.running && p.healthy && p.routedBy.length === 0 && backends) {
        const stopped = row.issues.some((i) => i.kind === 'route-stopped' && i.host === p.host);
        if (!stopped) row.issues.push({ kind: 'not-routed', host: p.host, message: `${row.model} answers on ${where}${p.port ? ` port ${p.port}` : ''}, and the gateway does not route to it.` });
      }
    }
    for (const h of unansweredHosts) {
      if (row.placements.some((p) => p.host === h)) {
        row.issues.push({ kind: 'host-unanswered', host: h, message: `${h} did not answer, so whether ${row.model} runs there is not known.` });
      }
    }
  }

  const out: DriftRow[] = [...rows.values()].map((row) => {
    const files = readable.filter((f) => row.placements.some((p) => p.inventoryName === f.name));
    const runningPlacements = row.placements.filter((p) => p.running);
    const routedBackends = [...backendTargets].filter(([b, t]) => t.row === row && (!b.state || b.state === 'serving'));
    const partialHosts = unansweredHosts.filter((h) => row.placements.some((p) => p.host === h));
    const wanted = inventory ? files.length : null;
    const answering = serving ? runningPlacements.filter((p) => p.healthy).length : null;
    const routed = backends ? routedBackends.length : null;
    const drifting = row.issues.some((i) => i.kind !== 'routes-elsewhere' && i.kind !== 'host-unanswered');
    const status: DriftStatus = drifting ? 'drift' : !inventory || !serving || !backends || partialHosts.length ? 'unknown' : 'ok';
    return {
      model: row.model,
      gatewayModels: [...row.gatewayModels].sort(),
      wanted,
      running: serving ? runningPlacements.length : null,
      answering,
      routed,
      placements: row.placements.sort(
        (a, b) => (a.host ?? '~').localeCompare(b.host ?? '~') || (a.gpus[0] ?? 999) - (b.gpus[0] ?? 999) || (a.port ?? 0) - (b.port ?? 0),
      ),
      issues: row.issues,
      partialHosts,
      status,
      summary: driftSummary({ wanted, answering, routed }),
    };
  });

  const rank: Record<DriftStatus, number> = { drift: 0, unknown: 1, ok: 2 };
  out.sort((a, b) => rank[a.status] - rank[b.status] || a.model.localeCompare(b.model));

  return {
    rows: out,
    unreadable: (inventory?.servers ?? []).filter((f) => f.error).map((f) => ({ name: f.name, path: f.path, error: f.error })),
    unansweredHosts,
  };
}
