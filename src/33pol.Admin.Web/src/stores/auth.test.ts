import { beforeEach, describe, expect, it, vi } from 'vitest';

const closeSotun40Session = vi.hoisted(() => vi.fn());
vi.mock('./sotun40', () => ({ closeSotun40Session }));

import { clearSession, persistApiKey } from './auth';

describe('the 40sotun session follows the key', () => {
  beforeEach(() => {
    persistApiKey('');
    closeSotun40Session.mockReset();
  });

  it('endsItWhenAKeySignsIn', () => {
    persistApiKey('sk-33pol-tenant');
    expect(closeSotun40Session).toHaveBeenCalledTimes(1);
  });

  it('endsItWhenTheKeyChangesOrSignsOut', () => {
    persistApiKey('sk-33pol-operator');
    persistApiKey('sk-33pol-tenant');
    clearSession();
    expect(closeSotun40Session).toHaveBeenCalledTimes(3);
  });

  it('keepsItWhenTheSameKeyIsSavedAgain', () => {
    persistApiKey('sk-33pol-operator');
    persistApiKey(' sk-33pol-operator ');
    expect(closeSotun40Session).toHaveBeenCalledTimes(1);
  });
});
