import type { HubFailure, HubGpu, HubInventory, HubNode, HubNodes, HubServing, HubServingRow } from './sotun40';

/** A model server on a GPU card. */
export interface GpuCardServer {
  servedName: string;
  /** From the serving list: does it answer. null when the serving list has no row for it. */
  healthy: boolean | null;
  /** Why it does not answer, as the agent said. */
  error: string;
  /** The inventory file that put it there; null for a server started by hand. */
  inventoryName: string | null;
  /** GPU memory its processes hold on this card, when nvidia-smi said. */
  memoryMiB: number | null;
}

/**
 * `healthy`: every server on it answers. `unhealthy`: one does not. `idle`: no model server.
 * `unknown`: the host did not answer (the readings are its last) or the serving list is missing.
 */
export type GpuCardHealth = 'healthy' | 'unhealthy' | 'idle' | 'unknown';

export interface GpuCard {
  host: string;
  index: number;
  name: string;
  loadPct: number | null;
  memoryUsedMiB: number | null;
  memoryTotalMiB: number | null;
  memoryPct: number | null;
  temperatureC: number | null;
  powerW: number | null;
  servers: GpuCardServer[];
  /** Inventory files that want this GPU and are not running on it. */
  wantedBy: string[];
  /** Processes on it that are not a model server (a research sandbox, a stray job). */
  otherProcesses: number;
  health: GpuCardHealth;
  /** The host did not answer the last poll: these are its last readings. */
  stale: boolean;
}

export interface HostGpus {
  host: string;
  address: string;
  /** null until the hub's first poll of the host finished. */
  reachable: boolean | null;
  error: HubFailure | null;
  /** nvidia-smi failed on the host; the cards may be empty. */
  gpuError: HubFailure | null;
  lastOkAt: number | null;
  cards: GpuCard[];
}

/** `"2,3"` or `"GPU-1a2b…"` (CUDA_VISIBLE_DEVICES) → the indexes of the host's GPUs it names. */
export function visibleIndexes(visible: string, gpus: HubGpu[]): number[] {
  const out: number[] = [];
  for (const raw of visible.split(',')) {
    const part = raw.trim();
    if (!part) continue;
    const byUuid = gpus.find((g) => g.uuid && g.uuid === part);
    if (byUuid) out.push(byUuid.index);
    else if (/^\d+$/.test(part) && gpus.some((g) => g.index === Number(part))) out.push(Number(part));
  }
  return out;
}

function servingOn(host: string, servedName: string, serving: HubServing | null): HubServingRow | undefined {
  return serving?.servers.find(
    (s) => s.node === host && (s.servedName === servedName || s.servedNames.includes(servedName)),
  );
}

function hostCards(node: HubNode, serving: HubServing | null, inventory: HubInventory | null): GpuCard[] {
  const status = node.status;
  if (!status) return [];
  const stale = node.reachable !== true;
  const files = (inventory?.servers ?? []).filter((f) => !f.error && f.host === node.id);

  return status.gpus.map((gpu) => {
    const servers = new Map<string, GpuCardServer>();
    const add = (servedName: string, memoryMiB: number | null) => {
      if (!servedName) return;
      const known = servers.get(servedName);
      if (known) {
        if (memoryMiB !== null) known.memoryMiB = (known.memoryMiB ?? 0) + memoryMiB;
        return;
      }
      const row = servingOn(node.id, servedName, serving);
      const file =
        files.find((f) => row?.managedAs && f.name === row.managedAs) ??
        files.find((f) => f.servedName === servedName && f.gpus.includes(gpu.index));
      servers.set(servedName, {
        servedName,
        healthy: row ? row.healthy : null,
        error: row?.error ?? '',
        inventoryName: file?.name ?? null,
        memoryMiB,
      });
    };

    // nvidia-smi's process list says which server holds memory on the card...
    for (const p of gpu.processes) if (p.kind === 'model') add(p.servedName, p.memoryMiB);
    // ...and without one, the cards Docker handed each server's container.
    for (const s of status.servers) {
      if (visibleIndexes(s.visibleDevices, status.gpus).includes(gpu.index)) add(s.servedName, null);
    }

    const list = [...servers.values()].sort((a, b) => a.servedName.localeCompare(b.servedName));
    const wantedBy = files
      .filter((f) => f.gpus.includes(gpu.index) && !list.some((s) => s.inventoryName === f.name))
      .map((f) => f.name)
      .sort();

    let health: GpuCardHealth;
    if (stale) health = 'unknown';
    else if (list.length === 0) health = 'idle';
    else if (list.some((s) => s.healthy === false)) health = 'unhealthy';
    else if (list.some((s) => s.healthy === null)) health = 'unknown';
    else health = 'healthy';

    const memoryPct =
      gpu.memoryUsedMiB !== null && gpu.memoryTotalMiB ? Math.round((gpu.memoryUsedMiB / gpu.memoryTotalMiB) * 100) : null;

    return {
      host: node.id,
      index: gpu.index,
      name: gpu.name,
      loadPct: gpu.utilizationPct,
      memoryUsedMiB: gpu.memoryUsedMiB,
      memoryTotalMiB: gpu.memoryTotalMiB,
      memoryPct,
      temperatureC: gpu.temperatureC,
      powerW: gpu.powerW,
      servers: list,
      wantedBy,
      otherProcesses: gpu.processes.filter((p) => p.kind !== 'model').length,
      health,
      stale,
    };
  });
}

/**
 * The GPU cards per host, for the GPUs tab and the Home strip: per GPU index its load, memory,
 * temperature, the model servers on it and whether they answer. Hosts keep the hub's order.
 */
export function selectGpuCards(
  nodes: HubNodes | null,
  serving: HubServing | null,
  inventory: HubInventory | null = null,
): HostGpus[] {
  return (nodes?.nodes ?? []).map((node) => ({
    host: node.id,
    address: node.address,
    reachable: node.reachable,
    error: node.error,
    gpuError: node.status && !node.status.gpuOk ? node.status.gpuError : null,
    lastOkAt: node.lastOkAt,
    cards: hostCards(node, serving, inventory),
  }));
}

/** Home strip counts: cards, cards with a model server that does not answer, idle cards. */
export function gpuCardTotals(hosts: HostGpus[]): { cards: number; unhealthy: number; idle: number; unknown: number } {
  const cards = hosts.flatMap((h) => h.cards);
  return {
    cards: cards.length,
    unhealthy: cards.filter((c) => c.health === 'unhealthy').length,
    idle: cards.filter((c) => c.health === 'idle').length,
    unknown: cards.filter((c) => c.health === 'unknown').length,
  };
}
