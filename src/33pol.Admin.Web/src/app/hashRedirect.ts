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

function queryOf(search: string): URLSearchParams {
  return new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
}

function withQuery(path: string, query: URLSearchParams): string {
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/**
 * Where the old API keys page leads (phase 2): Tenants and keys, on the tenant it was filtered to.
 * `#/keys?tenant=t1` opens `#/tenants/t1`; any other parameter is kept.
 */
export function keysRedirectTarget(search: string): string {
  const query = queryOf(search);
  const tenant = query.get('tenant') ?? '';
  query.delete('tenant');
  return withQuery(tenant ? `/tenants/${encodeURIComponent(tenant)}` : '/tenants', query);
}

/**
 * Where the old Access grid leads (phase 2): the grid view of Tenants and keys, with its filters
 * (`q`, `provider`, `only`, `inactive`) kept: `#/access?only=refused` opens
 * `#/tenants?view=grid&only=refused`.
 */
export function accessRedirectTarget(search: string): string {
  const query = queryOf(search);
  query.delete('view');
  const rest = query.toString();
  return `/tenants?view=grid${rest ? `&${rest}` : ''}`;
}
