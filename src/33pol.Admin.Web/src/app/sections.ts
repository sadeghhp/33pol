/**
 * The console's seven sections (console redesign, phase 0) and the pages behind each.
 *
 * Until a section's own page is built, it is made of today's pages: "Logs and errors" is the
 * Errors and Logs pages, "Models and GPUs" is Routing and Providers, and so on. The rail shows the
 * section; a row of tabs over the page lists the section's pages when there is more than one.
 *
 * Who sees what is unchanged: a page marked `tenant` is also offered to a tenant's own admin key,
 * `tenantOnly` only to such a key. The routes enforce it (`operatorOnly` in router.tsx); this list
 * only decides what the menu offers.
 */
export type SectionGroup = 'watch' | 'configure' | 'money' | 'gateway';

export interface SectionPage {
  /** The tab name `tabFromPath` gives this page. */
  key: string;
  label: string;
  path: string;
  tenant?: boolean;
  tenantOnly?: boolean;
}

export interface Section {
  id: 'home' | 'logs' | 'models' | 'tenants' | 'limits' | 'usage' | 'settings';
  label: string;
  group: SectionGroup;
  /** The section's own address. Points at its first page until the section has a page of its own. */
  hash: string;
  pages: SectionPage[];
}

export const GROUP_LABELS: Record<SectionGroup, string> = {
  watch: 'Watch',
  configure: 'Configure',
  money: 'Money',
  gateway: 'Gateway',
};

export const SECTIONS: Section[] = [
  {
    id: 'home',
    label: 'Home',
    group: 'watch',
    hash: '/home',
    pages: [{ key: 'dashboard', label: 'Overview', path: '/dashboard' }],
  },
  {
    id: 'logs',
    label: 'Logs and errors',
    group: 'watch',
    hash: '/logs-and-errors',
    pages: [
      { key: 'errors', label: 'Errors', path: '/errors' },
      { key: 'logs', label: 'Logs', path: '/logs' },
    ],
  },
  {
    id: 'models',
    label: 'Models and GPUs',
    group: 'configure',
    hash: '/models-and-gpus',
    pages: [
      { key: 'routing', label: 'Routing', path: '/routing' },
      { key: 'providers', label: 'Providers', path: '/providers' },
    ],
  },
  {
    id: 'tenants',
    label: 'Tenants and keys',
    group: 'configure',
    hash: '/tenants-and-keys',
    pages: [
      { key: 'tenants', label: 'Tenants', path: '/tenants' },
      { key: 'keys', label: 'API keys', path: '/keys', tenant: true },
      { key: 'access', label: 'Access grid', path: '/access', tenant: true },
    ],
  },
  {
    id: 'limits',
    label: 'Limits',
    group: 'configure',
    hash: '/all-limits',
    pages: [
      { key: 'ratelimits', label: 'Rate limits', path: '/ratelimits' },
      { key: 'limits', label: 'Limits', path: '/limits', tenant: true, tenantOnly: true },
    ],
  },
  {
    id: 'usage',
    label: 'Usage and cost',
    group: 'money',
    hash: '/usage',
    pages: [{ key: 'usage', label: 'Usage & cost', path: '/usage', tenant: true }],
  },
  {
    id: 'settings',
    label: 'Settings',
    group: 'gateway',
    hash: '/settings',
    pages: [{ key: 'settings', label: 'Settings', path: '/settings' }],
  },
];

/** The pages of a section this key may open: the same rule the old flat menu used. */
export function visiblePages(section: Section, tenantAdmin: boolean): SectionPage[] {
  return section.pages.filter((p) => (tenantAdmin ? p.tenant : !p.tenantOnly));
}

/** The sections this key is offered, each with at least one page it may open. */
export function visibleSections(tenantAdmin: boolean): Array<Section & { visible: SectionPage[] }> {
  return SECTIONS.map((s) => ({ ...s, visible: visiblePages(s, tenantAdmin) })).filter((s) => s.visible.length > 0);
}

/** The section a page belongs to, by the tab name `tabFromPath` gives it. */
export function sectionOfTab(tab: string): Section | undefined {
  return SECTIONS.find((s) => s.pages.some((p) => p.key === tab));
}

/** Where a section's own address leads for now: its first page this key may open. */
export function sectionTarget(section: Section, tenantAdmin: boolean): string {
  return (visiblePages(section, tenantAdmin)[0] ?? section.pages[0]).path;
}
