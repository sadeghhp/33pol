import { expect, test } from '@playwright/test';
import { signInThroughGate } from './fixtures/gateway-auth';
import { createKeyHere, openTenantsAndKeys } from './fixtures/tenants-keys';

test.beforeEach(async ({ page }) => {
  await signInThroughGate(page);
  await openTenantsAndKeys(page);
});

test('creates a key in the tenant on screen and shows the one-time secret', async ({ page }) => {
  const label = `e2e-bot-${Date.now().toString(36)}`;
  await createKeyHere(page, label, 'qa');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('.t-tenant-keys tbody tr', { hasText: label })).toBeVisible({ timeout: 20_000 });
});

test('offers archived and revoked status filters', async ({ page }) => {
  const statusSelect = page.locator('#tk-key-status');
  await expect(statusSelect.locator('option[value="archived"]')).toHaveText('Archived');
  await expect(statusSelect.locator('option[value="revoked"]')).toHaveText('Revoked');
});

test('the old keys address opens Tenants and keys', async ({ page }) => {
  await page.goto('./#/keys');
  await expect(page).toHaveURL(/#\/tenants/);
  await expect(page.locator('#panel-tenants')).toBeVisible();
});
