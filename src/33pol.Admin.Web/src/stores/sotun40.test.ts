import { createRoot, createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readBackends } from '../domain/drift';
import { backend, gpu, inventoryFile, rawInventory, rawNodes, rawServing, servingRow } from '../domain/sotun40.fixtures';
import { createSotun40Client, SOTUN40_POLL_MS, SOTUN40_THROTTLE_WAIT_MS, type Sotun40ClientDeps } from './sotun40';

const OPERATOR_KEY = 'operator-key-abcd';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A hub: who it signs in, and what it answers. Records every call. */
function fakeHub(options: { role?: (key: string) => string | null; throttled?: () => boolean; me?: () => Response } = {}) {
  const calls: { url: string; method: string; body?: string }[] = [];
  let signedInAs: string | null = null;
  const role = options.role ?? ((key: string) => (key === OPERATOR_KEY ? 'operator' : null));
  const send = vi.fn(async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    calls.push({ url, method, body: init.body as string | undefined });
    const path = url.replace('/admin/40sotun/api', '');
    if (path === '/session' && method === 'POST') {
      if (options.throttled?.()) return json(429, { code: 'too_many_attempts', message: 'Too many failed sign-ins. Wait a minute and try again.' });
      const key = JSON.parse(init.body as string).key as string;
      const r = role(key);
      if (!r) return json(401, { code: 'key_refused', message: '33pol did not accept that key as an operator key.' });
      signedInAs = `key …${key.slice(-4)}|${r}`;
      return json(200, { actor: `key …${key.slice(-4)}`, role: r });
    }
    if (path === '/session' && method === 'DELETE') {
      signedInAs = null;
      return new Response(null, { status: 204 });
    }
    if (!signedInAs) return json(401, { code: 'signed_out', message: 'Sign in with a 33pol admin key.' });
    if (path === '/me') {
      if (options.me) return options.me();
      const [actor, r] = signedInAs.split('|');
      return json(200, { actor, role: r, expiresAt: 9e9, canWrite: r === 'operator', version: '0.6.0' });
    }
    if (path === '/nodes') return json(200, rawNodes([gpu(0)]));
    if (path === '/serving') return json(200, rawServing([servingRow('gpu1', 'gemma', 2301, { managedAs: 'gemma' })]));
    if (path === '/inventory') return json(200, rawInventory([inventoryFile('gemma', 'gpu1', [0], 2301)]));
    if (path === '/changes') return json(200, { time: 1, changes: [] });
    return json(404, { code: 'not_found', message: 'No such route.' });
  });
  return {
    send,
    calls,
    signOut: () => {
      signedInAs = null;
    },
    signIns: () => calls.filter((c) => c.url.endsWith('/session') && c.method === 'POST').length,
    reads: (path: string) => calls.filter((c) => c.url.endsWith(path) && c.method === 'GET').length,
  };
}

let dispose: (() => void) | null = null;

function setup(
  hub: ReturnType<typeof fakeHub>,
  over: Pick<Partial<Sotun40ClientDeps>, 'send'> & { key?: string; operator?: boolean | null; available?: boolean } = {},
) {
  return createRoot((d) => {
    dispose = d;
    const [key, setKey] = createSignal(over.key ?? OPERATOR_KEY);
    const [operator, setOperator] = createSignal<boolean | null>(over.operator === undefined ? true : over.operator);
    const [available, setAvailable] = createSignal(over.available ?? true);
    const [hidden, setHidden] = createSignal(false);
    let visible: (() => void) | null = null;
    const client = createSotun40Client({
      apiKey: key,
      isOperator: operator,
      available,
      send: hub.send,
      isHidden: hidden,
      onVisible: (fn) => {
        visible = fn;
        return () => {
          visible = null;
        };
      },
      loadBackends: async () => readBackends([backend('gemma', 'gpu1', 'http://gpu1:2301/v1')]),
      ...(over.send ? { send: over.send } : {}),
    });
    return { client, setKey, setOperator, setAvailable, setHidden, becomeVisible: () => visible?.() };
  });
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  vi.useRealTimers();
});

describe('signing in', () => {
  it('signsInOnceWithTheConsolesKeyAndReads', async () => {
    const hub = fakeHub();
    const { client } = setup(hub);
    await client.refresh();
    expect(client.access()).toBe('ready');
    expect(hub.signIns()).toBe(1);
    const post = hub.calls.find((c) => c.method === 'POST')!;
    expect(JSON.parse(post.body!)).toEqual({ key: OPERATOR_KEY });
    expect(client.nodes()?.nodes.map((n) => n.id)).toEqual(['gpu1', 'gpu2']);
    expect(client.serving()?.servers[0].servedName).toBe('gemma');

    await client.refresh();
    expect(hub.signIns()).toBe(1);
  });

  it('sendsTheHeaderTheHubAsksOfItsWritesAndTheCookie', async () => {
    const hub = fakeHub();
    const { client } = setup(hub);
    await client.refresh();
    const post = hub.send.mock.calls.find(([, init]) => init.method === 'POST')![1];
    expect(post.headers).toMatchObject({ 'x-sotun40-request': '1', 'content-type': 'application/json' });
    expect(post.credentials).toBe('same-origin');
  });

  it('reusesASessionTheBrowserHoldsForTheSameKey', async () => {
    const hub = fakeHub();
    // Signed in before (another tab, or before a reload) with the same key.
    await hub.send('/admin/40sotun/api/session', { method: 'POST', body: JSON.stringify({ key: OPERATOR_KEY }) });
    const before = hub.signIns();
    const { client } = setup(hub);
    await client.refresh();
    expect(client.access()).toBe('ready');
    expect(hub.signIns()).toBe(before);
  });

  it('signsInAgainWhenTheHeldSessionIsAnotherKeys', async () => {
    const otherOperator = 'another-operator-9999';
    const hub = fakeHub({ role: (k) => (k === OPERATOR_KEY || k === otherOperator ? 'operator' : null) });
    await hub.send('/admin/40sotun/api/session', { method: 'POST', body: JSON.stringify({ key: otherOperator }) });
    const { client } = setup(hub);
    await client.refresh();
    expect(hub.signIns()).toBe(2);
    expect(JSON.parse(hub.calls.filter((c) => c.method === 'POST')[1].body!)).toEqual({ key: OPERATOR_KEY });
  });

  it('sharesOneSignInBetweenConcurrentReads', async () => {
    const hub = fakeHub();
    const { client } = setup(hub);
    await Promise.all([client.refresh(), client.fetchChanges(), client.fetchAudit().catch(() => {})]);
    expect(hub.signIns()).toBe(1);
  });

  it('signsInAgainOnceWhenTheHubSessionEnds', async () => {
    const hub = fakeHub();
    const { client } = setup(hub);
    await client.refresh();
    hub.signOut(); // expired, or a 40sotun tab signed out
    await client.refresh();
    expect(hub.signIns()).toBe(2);
    expect(client.access()).toBe('ready');
    expect(client.feedError()).toEqual({});
  });
});

describe('keys the hub must not be asked about', () => {
  it('neverAsksForATenantKey', async () => {
    const hub = fakeHub();
    const { client } = setup(hub, { key: 'tenant-admin-key-1111', operator: false });
    client.watch();
    await client.refresh();
    expect(hub.send).not.toHaveBeenCalled();
    expect(client.access()).toBe('not-operator');
    expect(client.shown()).toBe(false);
    expect(client.nodes()).toBeNull();
    await expect(client.fetchChanges()).rejects.toBeDefined();
    expect(hub.send).not.toHaveBeenCalled();
  });

  it('waitsForTheGatewaysWordOnTheKey', async () => {
    const hub = fakeHub();
    const { client, setOperator } = setup(hub, { operator: null });
    await client.refresh();
    expect(hub.send).not.toHaveBeenCalled();
    expect(client.access()).toBe('off');
    setOperator(true);
    await client.refresh();
    expect(client.access()).toBe('ready');
  });

  it('asksNothingWithoutTheHub', async () => {
    const hub = fakeHub();
    const { client } = setup(hub, { available: false });
    await client.refresh();
    expect(hub.send).not.toHaveBeenCalled();
    expect(client.shown()).toBe(false);
  });

  it('asksNothingWithoutAKey', async () => {
    const hub = fakeHub();
    const { client } = setup(hub, { key: '' });
    await client.refresh();
    expect(hub.send).not.toHaveBeenCalled();
  });
});

describe('refusals', () => {
  it('doesNotRetryAKeyTheHubRefused', async () => {
    // The gateway called it an operator's, the hub disagrees (another gateway, or a key revoked since).
    const hub = fakeHub({ role: () => null });
    const { client } = setup(hub);
    const release = client.watch();
    await flush();
    expect(client.access()).toBe('refused');
    expect(client.lastError()?.code).toBe('key_refused');
    expect(client.shown()).toBe(false);
    await vi.advanceTimersByTimeAsync(SOTUN40_POLL_MS * 10);
    await client.refresh();
    expect(hub.signIns()).toBe(1);
    release();
  });

  it('asksAgainForANewKeyAfterARefusal', async () => {
    const hub = fakeHub({ role: (k) => (k === 'second-operator-2222' ? 'operator' : null) });
    const { client, setKey } = setup(hub);
    await client.refresh();
    expect(client.access()).toBe('refused');
    setKey('second-operator-2222');
    await client.refresh();
    expect(client.access()).toBe('ready');
    expect(hub.signIns()).toBe(2);
  });

  it('dropsAViewerSessionAndShowsNothing', async () => {
    // SOTUN40_SIGN_IN=admin lets a tenant admin key in as a viewer.
    const hub = fakeHub({ role: () => 'viewer' });
    const { client } = setup(hub);
    await client.refresh();
    expect(client.access()).toBe('refused');
    expect(client.shown()).toBe(false);
    expect(hub.calls.some((c) => c.method === 'DELETE')).toBe(true);
    expect(hub.reads('/nodes')).toBe(0);
    await client.refresh();
    expect(hub.signIns()).toBe(1);
  });

  it('waitsAMinuteWhenTheThrottleIsClosed', async () => {
    let closed = true;
    const hub = fakeHub({ throttled: () => closed });
    const { client } = setup(hub);
    const release = client.watch();
    await flush();
    expect(client.access()).toBe('throttled');
    expect(client.shown()).toBe(true);
    // Polls inside the minute do not ask again.
    await vi.advanceTimersByTimeAsync(SOTUN40_POLL_MS * 3);
    expect(hub.signIns()).toBe(1);
    closed = false;
    await vi.advanceTimersByTimeAsync(SOTUN40_THROTTLE_WAIT_MS - SOTUN40_POLL_MS * 3 + SOTUN40_POLL_MS);
    expect(hub.signIns()).toBe(2);
    expect(client.access()).toBe('ready');
    release();
  });

  it('triesAgainNextPollWhenTheGatewayBehindTheHubIsAway', async () => {
    let away = true;
    const hub = fakeHub();
    const send = vi.fn(async (url: string, init: RequestInit) =>
      away && init.method === 'POST' ? json(502, { code: 'gateway_unavailable', message: 'The 33pol gateway did not answer.' }) : hub.send(url, init),
    );
    const { client } = setup(hub, { send });
    const release = client.watch();
    await flush();
    expect(client.access()).toBe('error');
    expect(client.lastError()?.code).toBe('gateway_unavailable');
    away = false;
    await vi.advanceTimersByTimeAsync(SOTUN40_POLL_MS);
    expect(client.access()).toBe('ready');
    release();
  });
});

describe('the key changes', () => {
  it('dropsTheDataAndSignsInWithTheNewKey', async () => {
    const second = 'second-operator-2222';
    const hub = fakeHub({ role: (k) => (k === OPERATOR_KEY || k === second ? 'operator' : null) });
    const { client, setKey } = setup(hub);
    await client.refresh();
    expect(client.nodes()).not.toBeNull();
    setKey(second);
    // Not shown with the new key before it has read anything itself.
    expect(client.nodes()).toBeNull();
    await client.refresh();
    expect(JSON.parse(hub.calls.filter((c) => c.method === 'POST').at(-1)!.body!)).toEqual({ key: second });
    expect(client.nodes()).not.toBeNull();
  });

  it('hidesEverythingWhenTheNewKeyIsATenants', async () => {
    const hub = fakeHub();
    const { client, setKey, setOperator } = setup(hub);
    await client.refresh();
    setKey('tenant-admin-key-1111');
    setOperator(false);
    expect(client.nodes()).toBeNull();
    const before = hub.send.mock.calls.length;
    await client.refresh();
    expect(hub.send.mock.calls.length).toBe(before);
    expect(client.access()).toBe('not-operator');
  });
});

describe('polling', () => {
  it('pollsNodesAndServingEvery15sWhileWatched', async () => {
    const hub = fakeHub();
    const { client } = setup(hub);
    const release = client.watch();
    await flush();
    expect(hub.reads('/nodes')).toBe(1);
    expect(hub.reads('/serving')).toBe(1);
    expect(hub.reads('/inventory')).toBe(0);
    await vi.advanceTimersByTimeAsync(SOTUN40_POLL_MS);
    expect(hub.reads('/nodes')).toBe(2);
    release();
    await vi.advanceTimersByTimeAsync(SOTUN40_POLL_MS * 4);
    expect(hub.reads('/nodes')).toBe(2);
  });

  it('keepsPollingUntilTheLastWatcherLeaves', async () => {
    const hub = fakeHub();
    const { client } = setup(hub);
    const a = client.watch();
    const b = client.watch();
    await flush();
    a();
    a(); // twice is once
    await vi.advanceTimersByTimeAsync(SOTUN40_POLL_MS);
    expect(hub.reads('/nodes')).toBe(2);
    b();
    await vi.advanceTimersByTimeAsync(SOTUN40_POLL_MS * 2);
    expect(hub.reads('/nodes')).toBe(2);
  });

  it('pausesWhileThePageIsHiddenAndCatchesUpWhenShown', async () => {
    const hub = fakeHub();
    const { client, setHidden, becomeVisible } = setup(hub);
    const release = client.watch();
    await flush();
    setHidden(true);
    await vi.advanceTimersByTimeAsync(SOTUN40_POLL_MS * 3);
    expect(hub.reads('/nodes')).toBe(1);
    setHidden(false);
    becomeVisible();
    await flush();
    expect(hub.reads('/nodes')).toBe(2);
    release();
  });

  it('readsInventoryAndBackendsForADriftWatcher', async () => {
    const hub = fakeHub();
    const { client } = setup(hub);
    const release = client.watch({ drift: true });
    await flush();
    expect(hub.reads('/inventory')).toBe(1);
    expect(client.inventory()?.servers[0].name).toBe('gemma');
    expect(client.backends()?.[0].modelId).toBe('gemma');
    // The inventory every fourth poll, nodes and serving every poll.
    await vi.advanceTimersByTimeAsync(SOTUN40_POLL_MS * 3);
    expect(hub.reads('/inventory')).toBe(1);
    expect(hub.reads('/nodes')).toBe(4);
    await vi.advanceTimersByTimeAsync(SOTUN40_POLL_MS);
    expect(hub.reads('/inventory')).toBe(2);
    release();
  });

  it('saysWhichFeedFailedAndKeepsTheOthers', async () => {
    const hub = fakeHub();
    const send = vi.fn(async (url: string, init: RequestInit) =>
      url.endsWith('/inventory')
        ? json(409, { code: 'gitlab_not_set_up', message: 'The hub has no GitLab token (SOTUN40_GITLAB_TOKEN in hub.env), so it cannot read the inventory.' })
        : hub.send(url, init),
    );
    const { client } = setup(hub, { send });
    await client.refresh({ drift: true });
    expect(client.feedError().inventory?.code).toBe('gitlab_not_set_up');
    expect(client.inventory()).toBeNull();
    expect(client.nodes()).not.toBeNull();
  });
});
