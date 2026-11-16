import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installLeaveGuard, resetChanges, useChangesStore, type StagedChange } from './changes';

function change(id: string, over: Partial<StagedChange> = {}): StagedChange {
  return {
    id,
    area: 'Test',
    title: `Change ${id}`,
    effect: `Does ${id}.`,
    before: 'old',
    after: 'new',
    apply: vi.fn(async () => {}),
    ...over,
  };
}

describe('changes store', () => {
  const store = useChangesStore();

  beforeEach(() => resetChanges());
  afterEach(() => resetChanges());

  it('stagesChangesInOrder', () => {
    store.stage(change('a'));
    store.stage(change('b'));
    expect(store.changes().map((c) => c.id)).toEqual(['a', 'b']);
    expect(store.count()).toBe(2);
    expect(store.hasChanges()).toBe(true);
  });

  it('replacesAChangeRestagedWithTheSameIdInPlace', () => {
    store.stage(change('a'));
    store.stage(change('b'));
    store.stage(change('a', { title: 'Second edit of a' }));
    expect(store.changes().map((c) => [c.id, c.title])).toEqual([
      ['a', 'Second edit of a'],
      ['b', 'Change b'],
    ]);
  });

  it('discardsOneChangeAndCallsItsDiscardHook', () => {
    const discard = vi.fn();
    store.stage(change('a', { discard }));
    store.stage(change('b'));
    store.discard('a');
    expect(store.changes().map((c) => c.id)).toEqual(['b']);
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('ignoresDiscardOfAnUnknownId', () => {
    store.stage(change('a'));
    store.discard('zzz');
    expect(store.count()).toBe(1);
  });

  it('unstageDropsWithoutCallingTheDiscardHook', () => {
    const discard = vi.fn();
    store.stage(change('a', { discard }));
    store.unstage('a');
    store.unstage('a');
    expect(store.count()).toBe(0);
    expect(discard).not.toHaveBeenCalled();
  });

  it('discardsAllAndCallsEveryHook', () => {
    const hooks = [vi.fn(), vi.fn()];
    store.stage(change('a', { discard: hooks[0] }));
    store.stage(change('b', { discard: hooks[1] }));
    store.stage(change('c'));
    store.discardAll();
    expect(store.count()).toBe(0);
    for (const h of hooks) expect(h).toHaveBeenCalledTimes(1);
  });

  it('savesAllInOrderAndEmptiesTheTray', async () => {
    const order: string[] = [];
    const mk = (id: string) => change(id, { apply: async () => void order.push(id) });
    store.stage(mk('a'));
    store.stage(mk('b'));
    store.stage(mk('c'));
    const result = await store.saveAll();
    expect(order).toEqual(['a', 'b', 'c']);
    expect(result).toEqual({ saved: ['a', 'b', 'c'], failed: null });
    expect(store.count()).toBe(0);
    expect(store.saving()).toBe(false);
  });

  it('runsApplySequentiallyNotInParallel', async () => {
    let running = 0;
    let maxRunning = 0;
    const slow = (id: string) =>
      change(id, {
        apply: async () => {
          running += 1;
          maxRunning = Math.max(maxRunning, running);
          await new Promise((r) => setTimeout(r, 1));
          running -= 1;
        },
      });
    store.stage(slow('a'));
    store.stage(slow('b'));
    await store.saveAll();
    expect(maxRunning).toBe(1);
  });

  it('stopsAtTheFirstFailureKeepingTheFailedOneWithItsErrorAndTheRest', async () => {
    const third = vi.fn(async () => {});
    store.stage(change('a'));
    store.stage(change('b', { apply: async () => { throw new Error('409 version conflict'); } }));
    store.stage(change('c', { apply: third }));

    const result = await store.saveAll();

    expect(result).toEqual({ saved: ['a'], failed: { id: 'b', error: '409 version conflict' } });
    expect(third).not.toHaveBeenCalled();
    expect(store.changes().map((c) => [c.id, c.error])).toEqual([
      ['b', '409 version conflict'],
      ['c', undefined],
    ]);
    expect(store.saving()).toBe(false);
  });

  it('clearsAnOldErrorWhenTheRetrySucceeds', async () => {
    let fail = true;
    store.stage(change('a', { apply: async () => { if (fail) throw new Error('boom'); } }));
    await store.saveAll();
    expect(store.changes()[0].error).toBe('boom');
    fail = false;
    const result = await store.saveAll();
    expect(result.saved).toEqual(['a']);
    expect(store.count()).toBe(0);
  });

  it('describesNonErrorRejections', async () => {
    store.stage(change('a', { apply: () => Promise.reject({ message: 'Forbidden' }) }));
    store.stage(change('b', { apply: () => Promise.reject(42) }));
    await store.saveAll();
    expect(store.changes()[0].error).toBe('Forbidden');
    store.unstage('a');
    await store.saveAll();
    expect(store.changes()[0].error).toBe('The save failed.');
  });

  it('ignoresASecondSaveAllWhileOneIsRunning', async () => {
    let release!: () => void;
    const apply = vi.fn(() => new Promise<void>((r) => { release = r; }));
    store.stage(change('a', { apply }));
    const first = store.saveAll();
    expect(store.saving()).toBe(true);
    const second = await store.saveAll();
    expect(second).toEqual({ saved: [], failed: null });
    store.discard('a');
    store.discardAll();
    expect(store.count()).toBe(1);
    release();
    await first;
    expect(apply).toHaveBeenCalledTimes(1);
    expect(store.count()).toBe(0);
  });

  it('dropsAChangeItsOwnApplyAlreadyUnstaged', async () => {
    // The rate-limit change unstages itself when its save makes the draft clean.
    store.stage(change('a', { apply: async () => store.unstage('a') }));
    const result = await store.saveAll();
    expect(result.saved).toEqual(['a']);
    expect(store.count()).toBe(0);
  });

  it('opensAndClosesTheTray', () => {
    store.openTray();
    expect(store.trayOpen()).toBe(true);
    store.closeTray();
    expect(store.trayOpen()).toBe(false);
  });

  it('asksBeforeLeavingWhileChangesAreStaged', () => {
    installLeaveGuard();
    const ev = () => {
      const e = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
      window.dispatchEvent(e);
      return e;
    };
    expect(ev().defaultPrevented).toBe(false);
    store.stage(change('a'));
    expect(ev().defaultPrevented).toBe(true);
    store.discardAll();
    expect(ev().defaultPrevented).toBe(false);
  });
});
