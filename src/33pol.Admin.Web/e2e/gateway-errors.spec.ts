import { expect, test } from '@playwright/test';
import { openLogsSource, openPrimaryTab, signInThroughGate } from './fixtures/gateway-auth';

test.beforeEach(async ({ page }) => {
  await signInThroughGate(page);
  await openPrimaryTab(page, 'Errors', '#panel-errors');
});

test('renders the errors table or its empty state', async ({ page }) => {
  // The table is only drawn when there is something in it; a quiet gateway shows the empty state.
  await expect(page.locator('#panel-errors .t-errors, #panel-errors .empty-state').first()).toBeVisible();
  await expect(page.getByText(/last seen|no errors/i).first()).toBeVisible();
});

test('one search box and one time range serve every source', async ({ page }) => {
  const search = page.getByRole('textbox', { name: 'Search logs and errors' });
  await search.fill('no-such-error-e2e');
  await expect(page).toHaveURL(/q=no-such-error-e2e/);
  await expect(page.locator('#panel-errors .empty-state')).toContainText(/no errors match/i);

  await page.getByRole('group', { name: 'Time range' }).getByRole('button', { name: 'Last 7 days' }).click();
  await expect(page).toHaveURL(/range=7d/);

  // The in-memory tail keeps the same search, and has no time range of its own.
  await openLogsSource(page, 'Everything');
  await expect(page.locator('#panel-logs')).toBeVisible();
  await expect(search).toHaveValue('no-such-error-e2e');
  await expect(page.getByRole('group', { name: 'Time range' })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Auto-refresh' })).toBeVisible();
});

test('History is not offered when the gateway has no Loki', async ({ page }) => {
  const sources = page.getByRole('group', { name: 'Source' });
  await expect(sources.getByRole('button', { name: 'Errors, grouped' })).toBeVisible();
  await expect(sources.getByRole('button', { name: 'History (Loki)' })).toHaveCount(0);
});

test('a pasted request ID opens the request trace', async ({ page }) => {
  await page.getByRole('textbox', { name: 'Search logs and errors' }).fill('req_e2e0000unknown');
  await page.getByRole('button', { name: 'Trace this request' }).click();
  const drawer = page.getByRole('dialog').filter({ hasText: 'Request trace' });
  await expect(drawer).toBeVisible();
  await expect(page).toHaveURL(/trace=req_e2e0000unknown/);
  await expect(drawer).toContainText(/no error recorded with this id/i);
  await drawer.getByRole('button', { name: 'Close' }).click();
  await expect(page).not.toHaveURL(/trace=/);
});
