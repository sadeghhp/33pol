import { expect, test, type Page } from '@playwright/test';
import { signInThroughGate } from './fixtures/gateway-auth';
import { openTenantsAndKeys } from './fixtures/tenants-keys';

/** The bootstrap tenant: the only one a fresh gateway has, and the one whose admin keys are operators. */
const operatorItem = (page: Page) =>
  page.locator('.tk-tenants .tk-tenant-item').filter({ has: page.locator('.chip', { hasText: 'operator' }) });

test.beforeEach(async ({ page }) => {
  await signInThroughGate(page);
  await openTenantsAndKeys(page);
});

test('lists the operator tenant first and shows it with its shared limit', async ({ page }) => {
  await expect(operatorItem(page)).toBeVisible();
  await expect(page.locator('.tk-tenants .tk-tenant-item').first()).toContainText('operator');
  // With no tenant in the address the first one listed is open.
  await expect(page.locator('.tk-tenant-item.is-current')).toContainText('operator');
  await expect(page.locator('.tk-summary .tn-nums')).toContainText('rpm');
  await expect(page.locator('#tk-section-keys')).toBeVisible();
});

test('creates a tenant, gives it a limit of its own and reads it back', async ({ page }) => {
  const slug = `e2e-${Date.now().toString(36)}`;
  await page.getByRole('button', { name: 'New tenant' }).click();
  const drawer = page.getByRole('dialog');
  await drawer.getByPlaceholder('e.g. easy-agent').fill(slug);
  await drawer.getByRole('button', { name: 'Create tenant' }).click();

  // Creating a tenant opens it.
  await expect(page.locator('.tk-tenant h2')).toContainText(slug);
  await expect(page.locator('.tk-tenant-item.is-current')).toContainText(slug);
  await expect(page.locator('.tn-shared')).toContainText('default tier');

  await page.getByRole('button', { name: 'Give this tenant its own limit' }).click();
  const rule = page.getByRole('dialog');
  await rule.locator('.rl-bignums input').first().fill('42');
  await rule.getByRole('button', { name: 'Apply to draft' }).click();
  await page.locator('.rl-savebar').getByRole('button', { name: 'Review and save' }).click();
  const tray = page.getByRole('dialog').filter({ hasText: 'Changes to review' });
  await tray.getByRole('button', { name: /^Save all/ }).click();
  await expect(page.locator('.toast.success', { hasText: /saved/i })).toBeVisible({ timeout: 20_000 });

  await expect(page.locator('.tn-shared')).toContainText('its own tenant rule');
  await expect(page.locator('.tn-shared .tn-nums')).toContainText('42');
  await expect(page.locator('.tn-limits .rl-rules-table tbody tr')).toHaveCount(1);
});

test("the tenant's model list is on its page", async ({ page }) => {
  await operatorItem(page).click();
  const access = page.locator('#tk-section-access');
  await expect(access.getByRole('radio', { name: /All self-hosted models/ })).toBeChecked();
  // Edits go to the change tray; the card has no Save of its own.
  await expect(access.getByRole('button', { name: 'Save model access' })).toHaveCount(0);
  // Choosing "only chosen" with nothing ticked is not an edit that could be saved, so nothing is staged.
  await access.getByRole('radio', { name: /Only chosen models/ }).check();
  await expect(access.locator('.notice.warn')).toContainText('Tick at least one model');
  await expect(access.getByText('This edit waits in the change tray')).toHaveCount(0);
});

test('an old tenant link with a tab still opens the tenant at that part', async ({ page }) => {
  await operatorItem(page).click();
  const id = await page.locator('.tk-tenant').getAttribute('data-tenant-id');
  await page.goto(`./#/tenants/${id}?tab=limits`);
  await expect(page.locator('#tk-section-limits')).toBeInViewport();
});
