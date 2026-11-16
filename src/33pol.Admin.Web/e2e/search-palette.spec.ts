import { expect, test, type Page } from '@playwright/test';
import { signInThroughGate } from './fixtures/gateway-auth';
import { createKeyHere, keyDrawer, openTenantsAndKeys } from './fixtures/tenants-keys';

const palette = (page: Page) => page.getByRole('dialog', { name: 'Search the console' });
const input = (page: Page) => palette(page).getByRole('combobox');
const options = (page: Page) => palette(page).getByRole('option');

test.beforeEach(async ({ page }) => {
  await signInThroughGate(page);
});

test('the top-bar button opens the palette, Esc closes it and gives the focus back', async ({ page }) => {
  const button = page.locator('#topbar-search');
  await button.click();
  await expect(palette(page)).toBeVisible();
  await expect(input(page)).toBeFocused();
  // Empty: the suggested actions first.
  await expect(options(page).first()).toContainText('Action');
  await page.keyboard.press('Escape');
  await expect(palette(page)).toHaveCount(0);
  await expect(button).toBeFocused();
});

test('Ctrl K and / open it; / typed in a field does not', async ({ page }) => {
  await page.keyboard.press('Control+k');
  await expect(palette(page)).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(palette(page)).toHaveCount(0);

  await page.locator('body').click();
  await page.keyboard.press('/');
  await expect(palette(page)).toBeVisible();
  // Pressed at once, before focus has reached the input: it must still close the palette.
  await page.keyboard.press('Escape');
  await expect(palette(page)).toHaveCount(0);

  await openTenantsAndKeys(page);
  const filter = page.locator('#panel-tenants input[type="search"], #panel-tenants input[type="text"]').first();
  if ((await filter.count()) > 0) {
    await filter.click();
    await page.keyboard.press('/');
    await expect(palette(page)).toHaveCount(0);
  }
});

test('arrow keys move the highlight and Tab stays inside', async ({ page }) => {
  await page.keyboard.press('Control+k');
  const first = options(page).nth(0);
  const second = options(page).nth(1);
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(second).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const inside = await palette(page).evaluate((el) => el.contains(document.activeElement));
  expect(inside).toBe(true);
});

test('finds a key by its label and opens its drawer', async ({ page }) => {
  const label = `search-e2e-${Date.now()}`;
  await openTenantsAndKeys(page);
  await createKeyHere(page, label, 'Palette Tester');

  await page.keyboard.press('Control+k');
  await input(page).fill(label);
  await expect(options(page).first()).toContainText(label);
  await page.keyboard.press('Enter');

  await expect(palette(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#\/tenants(\/[^?]+)?\?key=/);
  await expect(keyDrawer(page)).toBeVisible();
  await expect(keyDrawer(page)).toContainText(label);
});

test('finds a key by its assignee', async ({ page }) => {
  const label = `search-assignee-${Date.now()}`;
  const assignee = `Assignee ${Date.now()}`;
  await openTenantsAndKeys(page);
  await createKeyHere(page, label, assignee);

  await page.keyboard.press('Control+k');
  await input(page).fill(assignee);
  await expect(options(page).first()).toContainText(label);
});

test('"New key" opens the create key drawer', async ({ page }) => {
  await page.keyboard.press('Control+k');
  await input(page).fill('new key');
  await expect(options(page).first()).toContainText('New key');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: /^Create API key/ })).toBeVisible();
  await expect(page).not.toHaveURL(/new=key/);
});

test('a request ID offers a logs search', async ({ page }) => {
  const id = 'req_0123456789abcdef0123456789abcdef';
  await page.keyboard.press('Control+k');
  await input(page).fill(id);
  await expect(options(page).first()).toContainText(`Search logs for ${id}`);
  await options(page).first().click();
  await expect(page).toHaveURL(new RegExp(`#/logs-and-errors\\?.*trace=${id}`));
  await expect(page.getByRole('dialog').filter({ hasText: 'Request trace' })).toBeVisible();
});

test('a settings section opens the Settings page', async ({ page }) => {
  await page.keyboard.press('Control+k');
  await input(page).fill('cors');
  await expect(options(page).first()).toContainText('Browser origins allowed (CORS)');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/settings\?sub=cors/);
  await expect(page.locator('#panel-settings')).toBeVisible();
});
