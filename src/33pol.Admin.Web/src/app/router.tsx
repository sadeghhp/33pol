import { Show, lazy, type Component } from 'solid-js';
import type { RouteDefinition } from '@solidjs/router';
import { Navigate, useLocation } from '@solidjs/router';
import { TENANT_HOME, isTenantAdmin } from '../stores/session';
import { SECTION_REDIRECTS, sectionRedirectTarget } from './hashRedirect';
import { MODELS_PAGE, OLD_MODEL_PATHS, modelsRedirectTarget } from './modelsRedirect';

const OverviewPage = lazy(() => import('../pages/overview/OverviewPage'));
const UsagePage = lazy(() => import('../pages/usage/UsagePage'));
const ModelsAndGpusPage = lazy(() => import('../pages/models/ModelsAndGpusPage'));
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

/** Routing, Providers and their sub-pages are tabs and drawers of Models and GPUs now. */
function ModelsRedirect() {
  const location = useLocation();
  return <Navigate href={modelsRedirectTarget(location.pathname, location.search) ?? MODELS_PAGE} />;
}

export const routes: RouteDefinition[] = [
  { path: '/', component: () => <Navigate href="/dashboard" /> },
  { path: '/dashboard', component: operatorOnly(OverviewPage) },
  { path: '/usage', component: UsagePage },
  { path: MODELS_PAGE, component: operatorOnly(ModelsAndGpusPage) },
  ...OLD_MODEL_PATHS.map((path) => ({ path, component: operatorOnly(ModelsRedirect) })),
  { path: '/providers/:id', component: operatorOnly(ModelsRedirect) },
  { path: '/tenants', component: operatorOnly(TenantsPage) },
  { path: '/tenants/:id', component: operatorOnly(TenantDetailPage) },
  { path: '/keys', component: KeysPage },
  { path: '/access', component: AccessPage },
  { path: '/ratelimits', component: operatorOnly(RateLimitsPage) },
  { path: '/limits', component: LimitsPage },
  { path: '/logs', component: operatorOnly(LogsPage) },
  { path: '/errors', component: operatorOnly(ErrorsPage) },
  { path: '/settings', component: operatorOnly(SettingsPage) },
  ...SECTION_REDIRECTS.map((s) => ({ path: s.hash, component: SectionRedirect })),
  { path: '/*', component: () => <Navigate href="/dashboard" /> },
];

export function tabFromPath(path: string): string {
  // The first segment names the section: `/tenants/<id>` is still the Tenants tab.
  const p = path.replace(/^\//, '').split('/')[0] || 'dashboard';
  if (p === 'routing' || p === 'models' || p === 'backends' || p === 'providers') return 'models-and-gpus';
  return p;
}
