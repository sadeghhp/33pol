import { expect, test } from '@playwright/test';
import { signInThroughGate } from './fixtures/gateway-auth';
import { openTenantsAndKeys } from './fixtures/tenants-keys';

test('built admin shell loads and shows sign-in', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('heading', { name: '33pol control plane' })).toBeVisible();
  await expect(page.getByLabel('Admin API key')).toBeVisible();
});

test('dialog closes on Escape after sign-in', async ({ page }) => {
  await signInThroughGate(page);
  await openTenantsAndKeys(page);
  await page.locator('#tk-section-keys').getByRole('button', { name: 'New key' }).click();
  await expect(page.getByRole('heading', { name: /^Create API key/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: /^Create API key/ })).toHaveCount(0);
});

test('the shell shows its top bar and the grouped rail', async ({ page }) => {
  await signInThroughGate(page);
  const topbar = page.locator('.topbar');
  await expect(topbar.getByRole('button', { name: 'Search the console' })).toBeEnabled();
  await expect(topbar.locator('.live-badge')).toBeVisible();
  await expect(topbar.locator('.key-tag')).toContainText('Operator');
  await expect(topbar.getByRole('group', { name: 'Theme' })).toBeVisible();
  const rail = page.getByRole('navigation', { name: 'Main' });
  for (const group of ['Watch', 'Configure', 'Money', 'Gateway']) {
    await expect(rail.getByRole('group', { name: group })).toBeVisible();
  }
});

test('Autumn light by default, Autumn Ember after the dark switch, and it sticks', async ({ page }) => {
  await signInThroughGate(page);
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'light');
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(await bg()).toBe('rgb(251, 246, 238)');

  await page.locator('.topbar').getByRole('button', { name: 'Dark' }).click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  expect(await bg()).toBe('rgb(23, 17, 13)');

  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.locator('.topbar').getByRole('button', { name: 'Light' }).click();
  await expect(html).toHaveAttribute('data-theme', 'light');
});
