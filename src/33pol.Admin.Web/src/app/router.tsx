import { lazy } from 'solid-js';
import type { RouteDefinition } from '@solidjs/router';
import { Navigate } from '@solidjs/router';

const OverviewPage = lazy(() => import('../pages/overview/OverviewPage'));
const UsagePage = lazy(() => import('../pages/usage/UsagePage'));
const RoutingPage = lazy(() => import('../pages/routing/RoutingPage'));
const KeysPage = lazy(() => import('../pages/keys/KeysPage'));
const TenantsPage = lazy(() => import('../pages/tenants/TenantsPage'));
const TenantDetailPage = lazy(() => import('../pages/tenants/TenantDetailPage'));
const RateLimitsPage = lazy(() => import('../pages/ratelimits/RateLimitsPage'));
const LogsPage = lazy(() => import('../pages/logs/LogsPage'));
const ErrorsPage = lazy(() => import('../pages/errors/ErrorsPage'));
const SettingsPage = lazy(() => import('../pages/settings/SettingsPage'));

export const routes: RouteDefinition[] = [
  { path: '/', component: () => <Navigate href="/dashboard" /> },
  { path: '/dashboard', component: OverviewPage },
  { path: '/usage', component: UsagePage },
  { path: '/routing', component: RoutingPage },
  { path: '/tenants', component: TenantsPage },
  { path: '/tenants/:id', component: TenantDetailPage },
  { path: '/keys', component: KeysPage },
  { path: '/ratelimits', component: RateLimitsPage },
  { path: '/logs', component: LogsPage },
  { path: '/errors', component: ErrorsPage },
  { path: '/settings', component: SettingsPage },
  { path: '/models', component: () => <Navigate href="/routing?sub=models" /> },
  { path: '/backends', component: () => <Navigate href="/routing?sub=backends" /> },
  { path: '/*', component: () => <Navigate href="/dashboard" /> },
];

export function tabFromPath(path: string): string {
  // The first segment names the section: `/tenants/<id>` is still the Tenants tab.
  const p = path.replace(/^\//, '').split('/')[0] || 'dashboard';
  if (p === 'models' || p === 'backends') return 'routing';
  return p;
}
