const STORAGE_KEY = '33pol-admin-theme';

export type ThemeMode = 'light' | 'dark' | 'system';

/** Autumn light unless the operator picked dark or "match system" before. */
export function getStoredTheme(): ThemeMode {
  const v = localStorage.getItem(STORAGE_KEY);
  if (v === 'light' || v === 'dark' || v === 'system') return v;
  return 'light';
}

function prefersDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Sets `data-theme` on <html>; tokens.css switches every colour on it. */
export function applyTheme(mode: ThemeMode): void {
  localStorage.setItem(STORAGE_KEY, mode);
  const dark = mode === 'dark' || (mode === 'system' && prefersDark());
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

let watching = false;

export function initTheme(): void {
  applyTheme(getStoredTheme());
  if (watching || typeof window.matchMedia !== 'function') return;
  watching = true;
  // "Match system" follows the OS when it switches while the console is open.
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (getStoredTheme() === 'system') applyTheme('system');
  });
}
