import { expect, test } from '@playwright/test';
import { openSection, signInThroughGate } from './fixtures/gateway-auth';

test.beforeEach(async ({ page }) => {
  await signInThroughGate(page);
  await openSection(page, 'Usage and cost');
  await page.locator('#panel-usage').waitFor({ state: 'visible' });
});

test('shows tiles, the per-day chart and the tables for the default 30 days', async ({ page }) => {
  const panel = page.locator('#panel-usage');
  await expect(panel.getByRole('group', { name: 'Date range' }).getByRole('button', { name: '30 days' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(panel.getByRole('heading', { name: 'Cost per day' })).toBeVisible();
  // One column per UTC day of the range, zero days included.
  await expect(panel.locator('.us-bar-col')).toHaveCount(30);
  await expect(panel.locator('.us-yaxis span').first()).toBeVisible();
  for (const name of ['Daily rollups', 'Billing ledger']) {
    await expect(panel.getByRole('heading', { name })).toBeVisible();
  }
});

test('presets change the range and Custom flags From after To', async ({ page }) => {
  const panel = page.locator('#panel-usage');
  const range = panel.getByRole('group', { name: 'Date range' });
  await range.getByRole('button', { name: '7 days' }).click();
  await expect(panel.locator('.us-bar-col')).toHaveCount(7, { timeout: 20_000 });

  await range.getByRole('button', { name: 'Custom' }).click();
  await panel.getByLabel('From', { exact: true }).fill('2026-11-10');
  await panel.getByLabel('To', { exact: true }).fill('2026-11-01');
  await expect(panel.getByRole('alert')).toContainText('"From" must be on or before "To"');
  await expect(panel.getByRole('button', { name: 'Apply' })).toBeDisabled();
  await expect(page.getByRole('group', { name: 'Export daily rollups' }).getByRole('button', { name: 'CSV' })).toBeDisabled();
});

test('remembers the anonymous toggle', async ({ page }) => {
  const toggle = page.locator('#panel-usage').getByRole('switch', { name: /Include anonymous usage/ });
  const before = await toggle.getAttribute('aria-checked');
  await toggle.click();
  await page.reload();
  await expect(page.locator('#panel-usage').getByRole('switch', { name: /Include anonymous usage/ })).toHaveAttribute(
    'aria-checked',
    before === 'true' ? 'false' : 'true',
  );
});

test('sorts the daily rollups by a column', async ({ page }) => {
  const table = page.locator('#panel-usage table.t-usage-rollups');
  test.skip((await table.count()) === 0, 'no usage recorded on this gateway');
  const cost = table.getByRole('columnheader', { name: /Cost/ });
  await cost.getByRole('button').click();
  await expect(cost).toHaveAttribute('aria-sort', 'descending');
  await cost.getByRole('button').click();
  await expect(cost).toHaveAttribute('aria-sort', 'ascending');
});
