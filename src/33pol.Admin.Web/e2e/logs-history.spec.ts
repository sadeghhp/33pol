import { expect, test } from '@playwright/test';
import { LOKI_REQUEST_ID, installLokiMocks } from './fixtures/admin-api';
import { openLogsSource, openSection, signInThroughGate } from './fixtures/gateway-auth';

// The e2e gateway runs without Loki, so the panels answer and the History route are stubbed
// (fixtures/admin-api.ts); everything else is the real gateway.
test.beforeEach(async ({ page }) => {
  await installLokiMocks(page);
  await signInThroughGate(page);
  await openSection(page, 'Logs and errors');
});

test('History searches Loki with structured filters and shows the LogQL it ran', async ({ page }) => {
  const asked = page.waitForRequest((r) => r.url().includes('/admin/api/logs/history'));
  await openLogsSource(page, 'History (Loki)');
  const url = new URL((await asked).url());
  expect(url.searchParams.has('from')).toBe(true);
  expect(url.searchParams.has('logql')).toBe(false);

  const pane = page.locator('#panel-history');
  await expect(pane.locator('.t-history')).toContainText('local-mock');
  await expect(pane.locator('.le-bars')).toBeVisible();
  await expect(pane.getByRole('button', { name: 'Copy LogQL' })).toBeEnabled();
  await expect(pane.getByRole('button', { name: 'Open in Grafana Explore' })).toBeVisible();
});

test('a History line opens the request trace, laid out as steps', async ({ page }) => {
  await openLogsSource(page, 'History (Loki)');
  await page.getByRole('button', { name: `Trace request ${LOKI_REQUEST_ID}` }).click();
  const drawer = page.getByRole('dialog').filter({ hasText: 'Request trace' });
  await expect(drawer).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`trace=${LOKI_REQUEST_ID}`));
  await expect(drawer.locator('[data-step="limit"]')).toHaveClass(/trace-bad/);
  await expect(drawer.locator('[data-step="route"]')).toHaveClass(/trace-skipped/);
  await expect(drawer.getByRole('button', { name: 'Open rate limits' })).toBeVisible();
});

test('an address with a trace opens it, and the filters of History stay in the address', async ({ page }) => {
  await page.goto(`./#/logs-and-errors?source=history&model=local-mock&trace=${LOKI_REQUEST_ID}`);
  await expect(page.getByRole('dialog').filter({ hasText: 'Request trace' })).toBeVisible();
  await expect(page.locator('#panel-history')).toContainText('model=local-mock');
});
