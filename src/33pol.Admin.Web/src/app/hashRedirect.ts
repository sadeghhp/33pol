import { SECTIONS, sectionTarget, type Section } from './sections';

/** Legacy Alpine hashes used `#tab?params`; Solid HashRouter uses `#/tab?params`. */
export function migrateLegacyHash(): void {
  const hash = location.hash;
  if (!hash || hash.startsWith('#/')) return;
  const match = /^#([a-z][a-z0-9-]*)(\?.*)?$/i.exec(hash);
  if (!match) return;
  location.replace(`#/${match[1]}${match[2] ?? ''}`);
}

/**
 * The section addresses that are not yet a page of their own (`#/home`, `#/logs-and-errors`,
 * `#/models-and-gpus`, `#/tenants-and-keys`, `#/all-limits`). `#/usage` and `#/settings` already
 * are the section's page, so they are left out. Every old hash keeps its own route.
 */
export const SECTION_REDIRECTS: Section[] = SECTIONS.filter((s) => !s.pages.some((p) => p.path === s.hash));

/**
 * Where a section address leads for this key, with its query kept so filters survive:
 * `#/logs-and-errors?model=x` opens `#/errors?model=x`. Undefined for any other address.
 */
export function sectionRedirectTarget(path: string, search: string, tenantAdmin: boolean): string | undefined {
  const section = SECTION_REDIRECTS.find((s) => s.hash === path);
  if (!section) return undefined;
  const query = search && search !== '?' ? (search.startsWith('?') ? search : `?${search}`) : '';
  return `${sectionTarget(section, tenantAdmin)}${query}`;
}
