/**
 * The old Routing and Providers addresses, and where they now lead on the Models and GPUs page.
 * Filters ride along: `#/routing?sub=backends&q=gemma` opens the Models tab searching "gemma",
 * `#/providers/deepseek` opens the Paid providers tab with DeepSeek's drawer.
 */
export const MODELS_PAGE = '/models-and-gpus';

/** Old addresses handled here (`/providers/:id` too). */
export const OLD_MODEL_PATHS = ['/routing', '/models', '/backends', '/providers'] as const;

export function modelsRedirectTarget(path: string, search: string): string | undefined {
  const query = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  // `sub` chose a sub-tab of the old Routing page; both are the Models tab now.
  query.delete('sub');
  const provider = /^\/providers\/([^/]+)\/?$/.exec(path);
  if (provider) {
    query.set('tab', 'providers');
    query.set('provider', decodeURIComponent(provider[1]));
  } else if (path === '/providers') {
    query.set('tab', 'providers');
  } else if (path === '/routing' || path === '/models' || path === '/backends') {
    query.delete('tab');
  } else {
    return undefined;
  }
  const rest = query.toString();
  return rest ? `${MODELS_PAGE}?${rest}` : MODELS_PAGE;
}
