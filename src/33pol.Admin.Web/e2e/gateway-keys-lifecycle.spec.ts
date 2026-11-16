import { expect, test } from '@playwright/test';
import { signInThroughGate } from './fixtures/gateway-auth';
import { createKeyHere, keyDrawer, openTenantsAndKeys, saveFromKeyDrawer } from './fixtures/tenants-keys';

test.beforeEach(async ({ page }) => {
  await signInThroughGate(page);
  await openTenantsAndKeys(page);
});

test('creates a key, stages an edit in the key drawer, saves it from the tray and revokes the key', async ({ page }) => {
  const label = `e2e-${Date.now()}`;
  await createKeyHere(page, label);

  await page.getByRole('button', { name: 'Refresh' }).click();
  const row = page.locator('.t-tenant-keys tbody tr', { hasText: label });
  await expect(row).toBeVisible({ timeout: 20_000 });

  await row.getByRole('button', { name: `Open key ${label}` }).click();
  const drawer = keyDrawer(page);
  await expect(drawer.getByRole('heading', { name: label })).toBeVisible();
  await expect(page).toHaveURL(/key=/);

  // An edit is staged, not saved: the drawer says so and the tray holds its sentence.
  await drawer.getByLabel('Label').fill(`${label}-edited`);
  await expect(drawer.locator('.kd-staged')).toContainText('waiting in the tray');
  await saveFromKeyDrawer(page);
  await expect(page.locator('.toast.success', { hasText: /updated/i })).toBeVisible();

  const editedRow = page.locator('.t-tenant-keys tbody tr', { hasText: `${label}-edited` });
  await expect(editedRow).toBeVisible({ timeout: 20_000 });
  await editedRow.getByRole('button', { name: `Open key ${label}-edited` }).click();

  // Revoke stays immediate, behind its confirmation.
  await keyDrawer(page).getByRole('button', { name: 'Revoke key' }).click();
  await keyDrawer(page).getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click();
  await expect(keyDrawer(page).locator('.kd-head')).toContainText('revoked');
  await page.keyboard.press('Escape');
  await expect(keyDrawer(page)).toHaveCount(0);

  await page.locator('#tk-key-status').selectOption('revoked');
  const revokedRow = page.locator('.t-tenant-keys tbody tr', { hasText: `${label}-edited` });
  await expect(revokedRow.getByText('revoked')).toBeVisible();
});
