import { Show, lazy, type Component } from 'solid-js';
import type { RouteDefinition } from '@solidjs/router';
import { Navigate, useLocation } from '@solidjs/router';
import { TENANT_HOME, isTenantAdmin } from '../stores/session';
import { SECTION_REDIRECTS, accessRedirectTarget, keysRedirectTarget, sectionRedirectTarget } from './hashRedirect';
import { MODELS_PAGE, OLD_MODEL_PATHS, modelsRedirectTarget } from './modelsRedirect';
import { LOGS_PAGE, logsRedirectTarget } from '../domain/logsHistory';

const HomePage = lazy(() => import('../pages/home/HomePage'));
const UsagePage = lazy(() => import('../pages/usage/UsagePage'));
const ModelsAndGpusPage = lazy(() => import('../pages/models/ModelsAndGpusPage'));
const TenantsKeysPage = lazy(() => import('../pages/tenants/TenantsKeysPage'));
const RateLimitsPage = lazy(() => import('../pages/ratelimits/RateLimitsPage'));
const LogsAndErrorsPage = lazy(() => import('../pages/logs/LogsAndErrorsPage'));
const SettingsPage = lazy(() => import('../pages/settings/SettingsPage'));
const LimitsPage = lazy(() => import('../pages/limits/LimitsPage'));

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

/** `#/keys?tenant=…` and `#/access?…` open Tenants and keys, with their filters kept. */
function KeysRedirect() {
  const location = useLocation();
  return <Navigate href={keysRedirectTarget(location.search)} />;
}

function AccessRedirect() {
  const location = useLocation();
  return <Navigate href={accessRedirectTarget(location.search)} />;
}

/** A section address (`#/home`, `#/logs-and-errors`, ...) leads to the section's current page. */
function SectionRedirect() {
  const location = useLocation();
  return <Navigate href={sectionRedirectTarget(location.pathname, location.search, isTenantAdmin()) ?? '/dashboard'} />;
}

/** `#/logs` and `#/errors?model=…` open Logs and errors on the matching source, filters kept. */
function LogsRedirect() {
  const location = useLocation();
  return <Navigate href={logsRedirectTarget(location.pathname, location.search)} />;
}

/** Routing, Providers and their sub-pages are tabs and drawers of Models and GPUs now. */
function ModelsRedirect() {
  const location = useLocation();
  return <Navigate href={modelsRedirectTarget(location.pathname, location.search) ?? MODELS_PAGE} />;
}

export const routes: RouteDefinition[] = [
  { path: '/', component: () => <Navigate href="/dashboard" /> },
  // Home (phase 6). `#/home` is the section's address and leads here with its query kept.
  { path: '/dashboard', component: operatorOnly(HomePage) },
  { path: '/usage', component: UsagePage },
  { path: MODELS_PAGE, component: operatorOnly(ModelsAndGpusPage) },
  ...OLD_MODEL_PATHS.map((path) => ({ path, component: operatorOnly(ModelsRedirect) })),
  { path: '/providers/:id', component: operatorOnly(ModelsRedirect) },
  // A tenant's own admin key opens it too, on its own tenant only.
  { path: '/tenants', component: TenantsKeysPage },
  { path: '/tenants/:id', component: TenantsKeysPage },
  { path: '/keys', component: KeysRedirect },
  { path: '/access', component: AccessRedirect },
  { path: '/ratelimits', component: operatorOnly(RateLimitsPage) },
  { path: '/limits', component: LimitsPage },
  { path: LOGS_PAGE, component: operatorOnly(LogsAndErrorsPage) },
  { path: '/logs', component: operatorOnly(LogsRedirect) },
  { path: '/errors', component: operatorOnly(LogsRedirect) },
  { path: '/settings', component: operatorOnly(SettingsPage) },
  ...SECTION_REDIRECTS.map((s) => ({ path: s.hash, component: SectionRedirect })),
  { path: '/*', component: () => <Navigate href="/dashboard" /> },
];

export function tabFromPath(path: string): string {
  // The first segment names the section: `/tenants/<id>` is still the Tenants tab.
  const p = path.replace(/^\//, '').split('/')[0] || 'dashboard';
  if (p === 'routing' || p === 'models' || p === 'backends' || p === 'providers') return 'models-and-gpus';
  if (p === 'keys' || p === 'access') return 'tenants';
  if (p === 'logs' || p === 'errors') return 'logs-and-errors';
  return p;
}
