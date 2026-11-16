import { Show, lazy, type Component } from 'solid-js';
import type { RouteDefinition } from '@solidjs/router';
import { Navigate, useLocation } from '@solidjs/router';
import { TENANT_HOME, isTenantAdmin } from '../stores/session';
import { SECTION_REDIRECTS, sectionRedirectTarget } from './hashRedirect';

const OverviewPage = lazy(() => import('../pages/overview/OverviewPage'));
const UsagePage = lazy(() => import('../pages/usage/UsagePage'));
const RoutingPage = lazy(() => import('../pages/routing/RoutingPage'));
const ProvidersPage = lazy(() => import('../pages/providers/ProvidersPage'));
const ProviderDetailPage = lazy(() => import('../pages/providers/ProviderDetailPage'));
const KeysPage = lazy(() => import('../pages/keys/KeysPage'));
const TenantsPage = lazy(() => import('../pages/tenants/TenantsPage'));
const TenantDetailPage = lazy(() => import('../pages/tenants/TenantDetailPage'));
const RateLimitsPage = lazy(() => import('../pages/ratelimits/RateLimitsPage'));
const LogsPage = lazy(() => import('../pages/logs/LogsPage'));
const ErrorsPage = lazy(() => import('../pages/errors/ErrorsPage'));
const SettingsPage = lazy(() => import('../pages/settings/SettingsPage'));
const LimitsPage = lazy(() => import('../pages/limits/LimitsPage'));
const AccessPage = lazy(() => import('../pages/access/AccessPage'));

/**
 * A page whose data only an operator key may read. A tenant's own admin key is sent to its first
 * page instead of being shown a screen of refusals.
 */
function operatorOnly(Page: Component): Component {
  return () => (
    <Show when={!isTenantAdmin()} fallback={<Navigate href={TENANT_HOME} />}>
      <Page />
    </Show>
  );
}

/** A section address (`#/home`, `#/logs-and-errors`, ...) leads to the section's current page. */
function SectionRedirect() {
  const location = useLocation();
  return <Navigate href={sectionRedirectTarget(location.pathname, location.search, isTenantAdmin()) ?? '/dashboard'} />;
}

export const routes: RouteDefinition[] = [
  { path: '/', component: () => <Navigate href="/dashboard" /> },
  { path: '/dashboard', component: operatorOnly(OverviewPage) },
  { path: '/usage', component: UsagePage },
  { path: '/routing', component: operatorOnly(RoutingPage) },
  { path: '/providers', component: operatorOnly(ProvidersPage) },
  { path: '/providers/:id', component: operatorOnly(ProviderDetailPage) },
  { path: '/tenants', component: operatorOnly(TenantsPage) },
  { path: '/tenants/:id', component: operatorOnly(TenantDetailPage) },
  { path: '/keys', component: KeysPage },
  { path: '/access', component: AccessPage },
  { path: '/ratelimits', component: operatorOnly(RateLimitsPage) },
  { path: '/limits', component: LimitsPage },
  { path: '/logs', component: operatorOnly(LogsPage) },
  { path: '/errors', component: operatorOnly(ErrorsPage) },
  { path: '/settings', component: operatorOnly(SettingsPage) },
  { path: '/models', component: () => <Navigate href="/routing?sub=models" /> },
  { path: '/backends', component: () => <Navigate href="/routing?sub=backends" /> },
  ...SECTION_REDIRECTS.map((s) => ({ path: s.hash, component: SectionRedirect })),
  { path: '/*', component: () => <Navigate href="/dashboard" /> },
];

export function tabFromPath(path: string): string {
  // The first segment names the section: `/tenants/<id>` is still the Tenants tab.
  const p = path.replace(/^\//, '').split('/')[0] || 'dashboard';
  if (p === 'models' || p === 'backends') return 'routing';
  return p;
}
