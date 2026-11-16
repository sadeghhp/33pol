import { expect, test } from '@playwright/test';
import { openPrimaryTab, signInThroughGate } from './fixtures/gateway-auth';

test.beforeEach(async ({ page }) => {
  await signInThroughGate(page);
  await openPrimaryTab(page, 'Settings', '#panel-settings');
});

test('shows the four gateway-wide cards on one page', async ({ page }) => {
  const panel = page.locator('#panel-settings');
  for (const name of ['Configuration', 'Browser origins allowed (CORS)', 'Connected tools', 'Your session']) {
    await expect(panel.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  await expect(panel.locator('.sub-nav')).toHaveCount(0);
});

test('has a health line each for Loki, Grafana, Prometheus and 40sotun', async ({ page }) => {
  const tools = page.locator('#panel-settings').getByRole('list', { name: 'Connected tools' });
  await expect(tools.getByRole('listitem')).toHaveCount(4);
  for (const id of ['loki', 'grafana', 'prometheus', 'sotun40']) {
    await expect(tools.locator(`li[data-tool="${id}"] .chip`)).not.toHaveText('checking', { timeout: 20_000 });
  }
});

test('confirms config reload from disk and reloads at once', async ({ page }) => {
  await page.getByRole('button', { name: 'Reload config from disk' }).click();
  await expect(page.getByRole('heading', { name: 'Reload config from disk?' })).toBeVisible();
  // The CORS card has a Reload button of its own; this is the confirmation's.
  await page.getByRole('dialog').getByRole('button', { name: 'Reload', exact: true }).click();
  await expect(page.locator('.toast.success')).toContainText(/reload/i, { timeout: 20_000 });
  // Reload is not a staged change.
  await expect(page.getByRole('dialog').filter({ hasText: 'Changes to review' })).toHaveCount(0);
});

test('shows the key in use and offers change key and sign out', async ({ page }) => {
  const session = page.locator('#st-session');
  await expect(session.getByText('Signed in as')).toBeVisible();
  await session.getByRole('button', { name: 'Change key' }).click();
  await expect(session.getByLabel('New admin key')).toBeVisible();
  await session.getByRole('button', { name: 'Cancel' }).click();
  await expect(session.getByLabel('New admin key')).toHaveCount(0);
  await expect(session.getByRole('button', { name: 'Sign out' })).toBeVisible();
});
