/**
 * 40sotun, the GPU and model console. It is not the gateway's: the edge in front sends this path
 * to a separate deployment, which signs people in itself with the same admin key.
 */
export const SOTUN40_PATH = '/admin/40sotun/';

/**
 * Signs the browser out of 40sotun. Its session is a cookie of its own and outlives this console's
 * key, so without this a tab opened after switching to a tenant's key still acted as the operator
 * who opened 40sotun before. The header is the one 40sotun asks of its own console's writes.
 */
export function closeSotun40Session(
  send: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
): void {
  void send(`${SOTUN40_PATH}api/session`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { 'x-sotun40-request': '1' },
  }).catch(() => {});
}
