import { expect, type Page } from '@playwright/test';
import { openSection } from './gateway-auth';

/** Opens Tenants and keys from the rail and waits for the page. */
export async function openTenantsAndKeys(page: Page): Promise<void> {
  await openSection(page, 'Tenants and keys');
  await page.locator('#panel-tenants').waitFor({ state: 'visible' });
}

/** Switches the page between "By tenant" and "Access grid". */
export async function switchView(page: Page, view: 'By tenant' | 'Access grid'): Promise<void> {
  await page.locator('#panel-tenants .page-actions').getByRole('button', { name: view, exact: true }).click();
}

/** The key drawer (the open drawer that holds `.kd`). */
export const keyDrawer = (page: Page) => page.locator('.drawer[role="dialog"]').filter({ has: page.locator('.kd') });

/** Creates a key in the tenant on screen, acknowledges its secret and closes the drawer. */
export async function createKeyHere(page: Page, label: string, assignee = ''): Promise<void> {
  await page.locator('#tk-section-keys').getByRole('button', { name: 'New key' }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('heading', { name: /^Create API key/ })).toBeVisible();
  await drawer.getByPlaceholder('e.g. prod-chatbot').fill(label);
  if (assignee) await drawer.getByPlaceholder('Person or team name').fill(assignee);
  await drawer.getByRole('button', { name: 'Create key' }).click();
  await expect(page.getByText(/copy now/i)).toBeVisible();
  await expect(page.locator('.secret-display')).toContainText(/^sk-/);
  await page.getByLabel(/saved this secret/i).check();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: /^Create API key/ })).toHaveCount(0);
}

/** Opens the change tray from the key drawer and saves everything staged. */
export async function saveFromKeyDrawer(page: Page): Promise<void> {
  await keyDrawer(page).getByRole('button', { name: 'Review and save' }).click();
  const tray = page.getByRole('dialog').filter({ hasText: 'Changes to review' });
  await expect(tray).toBeVisible();
  await tray.getByRole('button', { name: /^Save all/ }).click();
  await expect(tray).toBeHidden({ timeout: 20_000 });
}
