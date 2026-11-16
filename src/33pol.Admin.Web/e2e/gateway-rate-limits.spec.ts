import { expect, test } from '@playwright/test';
import { openPrimaryTab, signInThroughGate } from './fixtures/gateway-auth';

test.beforeEach(async ({ page }) => {
  await signInThroughGate(page);
  await openPrimaryTab(page, 'Rate limits', '#panel-ratelimits');
});

test('loads rate limits panel and saves a rule change through the change tray', async ({ page }) => {
  await expect(page.locator('.rate-limits-panel')).toBeVisible({ timeout: 20_000 });
  const firstRule = page.locator('.rate-limits-panel .rl-rules-table tbody tr').first();
  await expect(firstRule).toBeVisible();
  await firstRule.locator('.rl-col-on label.rl-switch').click();
  await expect(page.locator('.rate-limits-panel .rl-savebar')).toBeVisible();
  await page.locator('.rate-limits-panel .rl-savebar').getByRole('button', { name: 'Review and save' }).click();
  const tray = page.getByRole('dialog').filter({ hasText: 'Changes to review' });
  await expect(tray).toBeVisible();
  await expect(tray.locator('.change-tray-item')).toHaveCount(1);
  await expect(tray).toContainText('Rate limits');
  await tray.getByRole('button', { name: /^Save all/ }).click();
  await expect(page.locator('.toast.success')).toContainText(/saved/i, { timeout: 20_000 });
  await expect(tray).toBeHidden();
  await expect(page.locator('.rate-limits-panel .rl-savebar')).toBeHidden();
});
