import { createSignal, type Accessor } from 'solid-js';
import {
  actorLabelOf,
  readAudit,
  readChanges,
  readFailure,
  readHistory,
  readInventory,
  readMe,
  readNodes,
  readServing,
  type HubAuditEntry,
  type HubChange,
  type HubHistory,
  type HubInventory,
  type HubNodes,
  type HubServing,
} from '../domain/sotun40';
import type { GatewayBackend } from '../domain/drift';

/**
 * 40sotun, the GPU and model console. It is not the gateway's: the edge in front sends this path
 * to a separate deployment, which signs people in itself with the same admin key.
 */
export const SOTUN40_PATH = '/admin/40sotun/';
const API = `${SOTUN40_PATH}api`;
/** The header 40sotun asks of its own console's writes; a cross-site form post cannot add it. */
const REQUEST_HEADER = { 'x-sotun40-request': '1' };

export const SOTUN40_POLL_MS = 15_000;
/** The hub's failed sign-in throttle forgets a failure after a minute (`auth.Throttle`). */
export const SOTUN40_THROTTLE_WAIT_MS = 60_000;
/** Inventory is a GitLab read the hub caches; every fourth poll is often enough. */
const INVENTORY_EVERY_TICKS = 4;

type Send = (url: string, init: RequestInit) => Promise<Response>;
const defaultSend: Send = (url, init) => fetch(url, init);

/**
 * Signs the browser out of 40sotun. Its session is a cookie of its own and outlives this console's
 * key, so without this a tab opened after switching to a tenant's key still acted as the operator
 * who opened 40sotun before. The header is the one 40sotun asks of its own console's writes.
 */
export function closeSotun40Session(send: Send = defaultSend): void {
  void send(`${API}/session`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: REQUEST_HEADER,
  }).catch(() => {});
}

/**
 * Where the console stands with the hub.
 * - `off`: nothing to ask: no key, no hub, or the gateway has not said yet whether the key is an
 *   operator's.
 * - `not-operator`: the gateway says the key is a tenant's. The hub is never asked: its sign-in
 *   would refuse it and count a failure against everyone.
 * - `signing-in`, `ready`.
 * - `refused`: the hub refused this key (401 key_refused, or let it in only as a viewer). Not
 *   asked again for this key.
 * - `throttled`: the hub's failed sign-in throttle is closed (429). Asked again after a minute.
 * - `error`: the hub or the gateway behind it did not answer; asked again on the next poll.
 */
export type Sotun40Access = 'off' | 'not-operator' | 'signing-in' | 'ready' | 'refused' | 'throttled' | 'error';

export interface Sotun40Error {
  status: number;
  code: string;
  message: string;
}

export interface Sotun40ClientDeps {
  /** The key the console holds. */
  apiKey: Accessor<string>;
  /** The gateway's word on the key: true operator, false tenant, null not known yet. */
  isOperator: Accessor<boolean | null>;
  /** Whether /admin/40sotun/healthz answered 200 (stores/panels.ts). */
  available: Accessor<boolean>;
  /** The gateway's backends, for drift. */
  loadBackends?: (signal: AbortSignal) => Promise<GatewayBackend[]>;
  send?: Send;
  isHidden?: () => boolean;
  now?: () => number;
  intervalMs?: number;
  setIntervalImpl?: typeof setInterval;
  clearIntervalImpl?: typeof clearInterval;
  /** Registers a callback for the page becoming visible; returns its removal. */
  onVisible?: (fn: () => void) => () => void;
}

export type FeedName = 'nodes' | 'serving' | 'inventory' | 'backends';

export interface WatchOptions {
  /** Also keep the inventory and the gateway's backends fresh, for drift. */
  drift?: boolean;
}

export interface Sotun40Client {
  access: Accessor<Sotun40Access>;
  /** The hub's last refusal or failure, for the UI to say. */
  lastError: Accessor<Sotun40Error | null>;
  /** Whether the GPUs tab and the Home strip are shown: hub deployed and an operator's key. */
  shown: Accessor<boolean>;
  nodes: Accessor<HubNodes | null>;
  serving: Accessor<HubServing | null>;
  inventory: Accessor<HubInventory | null>;
  backends: Accessor<GatewayBackend[] | null>;
  /** Per feed, the last failure; cleared by the next success. */
  feedError: Accessor<Partial<Record<FeedName, Sotun40Error>>>;
  /** When nodes and serving were last read, ms. */
  fetchedAt: Accessor<number>;
  /**
   * Polls nodes and serving every 15 s while at least one watcher is registered and the page is
   * visible. Call from a visible consumer's mount; call the returned function on its cleanup.
   */
  watch: (options?: WatchOptions) => () => void;
  /** Reads now, once; a no-op unless signed in or able to sign in. */
  refresh: (options?: WatchOptions) => Promise<void>;
  /** One-shot reads for the pages that need them. They throw a Sotun40Error. */
  fetchChanges: () => Promise<HubChange[]>;
  fetchAudit: () => Promise<HubAuditEntry[]>;
  fetchHistory: (nodeId: string) => Promise<HubHistory | null>;
  /** Raw `GET /api/store` and `/api/downloads`: shown as 40sotun shows them, links out for writes. */
  fetchRaw: (path: '/store' | '/downloads') => Promise<unknown>;
  /** Forgets the session and the data. Called on key change and sign-out. */
  reset: () => void;
  /** Stops polling. */
  dispose: () => void;
}

async function errorOf(response: Response): Promise<Sotun40Error> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    /* not JSON */
  }
  const failure = readFailure(body);
  return {
    status: response.status,
    code: failure?.code || `http_${response.status}`,
    message: failure?.message || `40sotun answered ${response.status}.`,
  };
}

function networkError(e: unknown): Sotun40Error {
  return { status: 0, code: 'network', message: e instanceof Error ? e.message : '40sotun did not answer.' };
}

function isSotun40Error(e: unknown): e is Sotun40Error {
  return !!e && typeof e === 'object' && 'status' in e && 'code' in e;
}

export function createSotun40Client(deps: Sotun40ClientDeps): Sotun40Client {
  const send = deps.send ?? defaultSend;
  const now = deps.now ?? (() => Date.now());
  const intervalMs = deps.intervalMs ?? SOTUN40_POLL_MS;
  const setIntervalImpl = deps.setIntervalImpl ?? setInterval;
  const clearIntervalImpl = deps.clearIntervalImpl ?? clearInterval;
  const isHidden = deps.isHidden ?? (() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  const onVisible =
    deps.onVisible ??
    ((fn: () => void) => {
      if (typeof document === 'undefined') return () => {};
      const listener = () => {
        if (document.visibilityState === 'visible') fn();
      };
      document.addEventListener('visibilitychange', listener);
      return () => document.removeEventListener('visibilitychange', listener);
    });

  const [access, setAccess] = createSignal<Sotun40Access>('off');
  const [lastError, setLastError] = createSignal<Sotun40Error | null>(null);
  const [nodesRaw, setNodes] = createSignal<HubNodes | null>(null);
  const [servingRaw, setServing] = createSignal<HubServing | null>(null);
  const [inventoryRaw, setInventory] = createSignal<HubInventory | null>(null);
  const [backendsRaw, setBackends] = createSignal<GatewayBackend[] | null>(null);
  const [feedError, setFeedError] = createSignal<Partial<Record<FeedName, Sotun40Error>>>({});
  const [fetchedAt, setFetchedAt] = createSignal(0);
  // The key the data was read with: data never outlives the key that could read it.
  const [dataKey, setDataKey] = createSignal('');

  /** The key the hub session was opened with; '' when there is none we know of. */
  let sessionKey = '';
  /** The key the hub refused. Kept in memory only, beside the key the console already holds. */
  let refusedKey = '';
  let throttledUntil = 0;
  let signingIn: Promise<boolean> | null = null;
  let generation = 0;

  const shown = () => deps.available() && deps.isOperator() === true && access() !== 'refused' && access() !== 'not-operator';
  const ownData = <T,>(read: Accessor<T | null>): Accessor<T | null> => () =>
    dataKey() && dataKey() === deps.apiKey() && shown() ? read() : null;

  function forget(): void {
    generation++;
    sessionKey = '';
    signingIn = null;
    setDataKey('');
    setNodes(null);
    setServing(null);
    setInventory(null);
    setBackends(null);
    setFeedError({});
    setFetchedAt(0);
    setLastError(null);
    setAccess('off');
  }

  /** Whether the hub may be asked to sign this key in now, and the state when not. */
  function gate(key: string): Sotun40Access | null {
    if (!key || !deps.available()) return 'off';
    const operator = deps.isOperator();
    if (operator === false) return 'not-operator';
    if (operator !== true) return 'off';
    if (key === refusedKey) return 'refused';
    if (throttledUntil > now()) return 'throttled';
    return null;
  }

  async function signIn(key: string, gen: number): Promise<boolean> {
    setAccess('signing-in');
    try {
      // A session this browser already holds for the same key is used as it is: no new sign-in.
      const me = await send(`${API}/me`, { credentials: 'same-origin', cache: 'no-store' });
      if (gen !== generation) return false;
      if (me.ok) {
        const who = readMe(await me.json());
        if (gen !== generation) return false;
        if (who && who.role === 'operator' && who.actor === actorLabelOf(key)) {
          sessionKey = key;
          setAccess('ready');
          setLastError(null);
          return true;
        }
      }
      const response = await send(`${API}/session`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { ...REQUEST_HEADER, 'content-type': 'application/json' },
        body: JSON.stringify({ key }),
      });
      if (gen !== generation) return false;
      if (response.ok) {
        const who = readMe(await response.json());
        if (gen !== generation) return false;
        if (who?.role !== 'operator') {
          // SOTUN40_SIGN_IN=admin lets a tenant key in as a viewer. The console shows nothing to
          // a non-operator, so it does not keep that session either.
          closeSotun40Session(send);
          refusedKey = key;
          setLastError({ status: 200, code: 'not_operator', message: '40sotun signed this key in as a viewer, not an operator.' });
          setAccess('refused');
          return false;
        }
        sessionKey = key;
        setAccess('ready');
        setLastError(null);
        return true;
      }
      const err = await errorOf(response);
      setLastError(err);
      if (response.status === 401 || response.status === 400) {
        refusedKey = key;
        setAccess('refused');
      } else if (response.status === 429) {
        throttledUntil = now() + SOTUN40_THROTTLE_WAIT_MS;
        setAccess('throttled');
      } else {
        setAccess('error');
      }
      return false;
    } catch (e) {
      if (gen !== generation) return false;
      setLastError(networkError(e));
      setAccess('error');
      return false;
    }
  }

  /** Signs in once per key; concurrent callers share the attempt. */
  function ensureSession(): Promise<boolean> {
    const key = deps.apiKey();
    if (key !== dataKey() && dataKey()) forget();
    const blocked = gate(key);
    if (blocked) {
      if (blocked !== 'throttled' || access() !== 'throttled') setAccess(blocked);
      return Promise.resolve(false);
    }
    if (sessionKey === key) return Promise.resolve(true);
    if (sessionKey) forget();
    if (!signingIn) {
      const gen = generation;
      signingIn = signIn(key, gen).finally(() => {
        if (gen === generation) signingIn = null;
      });
    }
    return signingIn;
  }

  /**
   * A GET under /api. A 401 means the hub session ended (it expires, or another tab signed out):
   * sign in again once, and ask once more.
   */
  async function get(path: string, signal?: AbortSignal): Promise<unknown> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!(await ensureSession())) throw lastError() ?? { status: 0, code: access(), message: '40sotun is not signed in.' };
      const key = deps.apiKey();
      let response: Response;
      try {
        response = await send(`${API}${path}`, { credentials: 'same-origin', cache: 'no-store', signal });
      } catch (e) {
        throw networkError(e);
      }
      if (response.status === 401 && attempt === 0) {
        if (sessionKey === key) sessionKey = '';
        continue;
      }
      if (!response.ok) throw await errorOf(response);
      return response.json();
    }
    throw { status: 401, code: 'signed_out', message: '40sotun signed this console out.' } satisfies Sotun40Error;
  }

  let watchers = 0;
  let driftWatchers = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let removeVisible: (() => void) | null = null;
  let tick = 0;
  let inFlight: Promise<void> | null = null;
  let controller: AbortController | null = null;

  function feedFailed(feed: FeedName, e: unknown): void {
    const err = isSotun40Error(e) ? e : networkError(e);
    setFeedError((prev) => ({ ...prev, [feed]: err }));
  }

  function feedOk(feed: FeedName): void {
    setFeedError((prev) => {
      if (!(feed in prev)) return prev;
      const next = { ...prev };
      delete next[feed];
      return next;
    });
  }

  async function read(options: { drift: boolean; inventory: boolean }): Promise<void> {
    if (!(await ensureSession())) return;
    const gen = generation;
    const key = deps.apiKey();
    controller = new AbortController();
    const signal = controller.signal;
    const feed = <T,>(name: FeedName, load: Promise<T>, apply: (value: T) => void): Promise<void> =>
      load.then(
        (value) => {
          if (gen !== generation) return;
          apply(value);
          feedOk(name);
        },
        (e) => {
          if (gen === generation && !signal.aborted) feedFailed(name, e);
        },
      );
    const jobs = [
      feed('nodes', get('/nodes', signal), (d) => setNodes(readNodes(d))),
      feed('serving', get('/serving', signal), (d) => setServing(readServing(d))),
    ];
    if (options.drift && options.inventory) {
      jobs.push(feed('inventory', get('/inventory', signal), (d) => setInventory(readInventory(d))));
    }
    if (options.drift && deps.loadBackends) {
      jobs.push(feed('backends', deps.loadBackends(signal), (b) => setBackends(b)));
    }
    await Promise.all(jobs);
    if (gen === generation) {
      setDataKey(key);
      setFetchedAt(now());
    }
  }

  function poll(force = false): Promise<void> {
    if (inFlight) return inFlight;
    if (!force && isHidden()) return Promise.resolve();
    const drift = driftWatchers > 0;
    const inventory = tick % INVENTORY_EVERY_TICKS === 0 || inventoryRaw() === null;
    tick++;
    inFlight = read({ drift, inventory }).finally(() => {
      inFlight = null;
      controller = null;
    });
    return inFlight;
  }

  function start(): void {
    if (timer) return;
    tick = 0;
    void poll();
    timer = setIntervalImpl(() => void poll(), intervalMs);
    removeVisible = onVisible(() => {
      if (now() - fetchedAt() >= intervalMs) void poll();
    });
  }

  function stop(): void {
    if (timer) clearIntervalImpl(timer);
    timer = null;
    removeVisible?.();
    removeVisible = null;
    controller?.abort();
  }

  function watch(options?: WatchOptions): () => void {
    watchers++;
    const drift = options?.drift === true;
    if (drift) driftWatchers++;
    if (watchers === 1) start();
    else if (drift && driftWatchers === 1) {
      tick = 0;
      void poll(); // the first drift watcher should not wait up to 15 s for the inventory
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      watchers--;
      if (drift) driftWatchers--;
      if (watchers === 0) stop();
    };
  }

  async function one<T>(path: string, parse: (d: unknown) => T): Promise<T> {
    return parse(await get(path));
  }

  return {
    access,
    lastError,
    shown,
    nodes: ownData(nodesRaw),
    serving: ownData(servingRaw),
    inventory: ownData(inventoryRaw),
    backends: ownData(backendsRaw),
    feedError,
    fetchedAt,
    watch,
    refresh: async (options) => {
      if (options?.drift) {
        driftWatchers++;
        tick = 0;
        try {
          await poll(true);
        } finally {
          driftWatchers--;
        }
      } else await poll(true);
    },
    fetchChanges: () => one('/changes', readChanges),
    fetchAudit: () => one('/audit', readAudit),
    fetchHistory: (nodeId) => one(`/nodes/${encodeURIComponent(nodeId)}/history`, readHistory),
    fetchRaw: (path) => get(path),
    reset: () => {
      controller?.abort();
      forget();
    },
    dispose: () => {
      watchers = 0;
      driftWatchers = 0;
      stop();
    },
  };
}
