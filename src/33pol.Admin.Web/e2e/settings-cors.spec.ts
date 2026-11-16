import { expect, test } from '@playwright/test';
import { openPrimaryTab, signInThroughGate } from './fixtures/gateway-auth';

test.beforeEach(async ({ page }) => {
  await signInThroughGate(page);
  await openPrimaryTab(page, 'Settings', '#panel-settings');
});

test('stages a CORS origin in the change tray and saves it from there', async ({ page }) => {
  const card = page.locator('#st-cors');
  await expect(card.getByRole('heading', { name: 'Browser origins allowed (CORS)' })).toBeVisible();
  await card.getByLabel('New origin').fill('https://e2e.test');
  await card.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(card.getByRole('list', { name: 'Allowed origins' })).toContainText('https://e2e.test');
  await expect(card.getByText('Waiting in the change tray')).toBeVisible();

  await card.getByRole('button', { name: 'Review and save' }).click();
  const tray = page.getByRole('dialog').filter({ hasText: 'Changes to review' });
  await expect(tray).toBeVisible();
  await expect(tray).toContainText('CORS allowed origins');
  await expect(tray).toContainText('https://e2e.test may call /v1/*');
  await tray.getByRole('button', { name: /^Save all/ }).click();
  await expect(page.locator('.toast.success')).toContainText(/saved/i, { timeout: 20_000 });
  await expect(card.getByText('Waiting in the change tray')).toBeHidden();

  // Put the gateway back as it was.
  await card.getByRole('button', { name: 'Remove https://e2e.test' }).click();
  await card.getByRole('button', { name: 'Review and save' }).click();
  await tray.getByRole('button', { name: /^Save all/ }).click();
  await expect(card.getByRole('list', { name: 'Allowed origins' }).getByText('https://e2e.test')).toHaveCount(0, { timeout: 20_000 });
});

test('refuses an origin with a path', async ({ page }) => {
  const card = page.locator('#st-cors');
  await card.getByLabel('New origin').fill('https://e2e.test/app');
  await card.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(card.getByRole('alert')).toContainText('no path');
});
