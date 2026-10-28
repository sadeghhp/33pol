import { expect, test } from '@playwright/test';
import { openPrimaryTab, signInThroughGate } from './fixtures/gateway-auth';

test('reads the grid from the gateway, one request per tenant', async ({ page }) => {
  const statuses: number[] = [];
  page.on('response', (r) => {
    if (r.url().includes('/admin/api/access/matrix')) statuses.push(r.status());
  });
  await signInThroughGate(page);
  await openPrimaryTab(page, 'Access grid', '#panel-access');

  // The e2e gateway registers no models, so the grid says so rather than drawing empty columns.
  await expect(page.locator('#panel-access .am-empty')).toContainText('No models are registered');
  expect(statuses.length).toBeGreaterThan(0);
  expect(statuses.every((s) => s === 200)).toBe(true);
});

/** Two models, one key allowed on one and refused on the other, for the tenant the operator key belongs to. */
const STUB = {
  models: [
    { id: 'local-a', provider: 'self-hosted', providerDisplayName: 'Self-hosted', paid: false, serving: true },
    { id: 'or/gpt', provider: 'openrouter', providerDisplayName: 'OpenRouter', paid: true, serving: true },
  ],
  keys: [
    {
      id: '00000000-0000-0000-0000-0000000000a1',
      keyPrefix: 'sk-e2e-acc',
      label: 'e2e-access-app',
      status: 'active',
      cells: [
        { allowed: true, rule: 'local-a' },
        { allowed: false, reason: 'provider_closed_for_key' },
      ],
    },
  ],
  tenantRestricted: false,
  tenantOpenProviders: ['openrouter'],
};

test('explains one cell and filters by outcome', async ({ page }) => {
  await page.route('**/admin/api/access/matrix', (route) => route.fulfill({ json: STUB }));
  await signInThroughGate(page);
  await openPrimaryTab(page, 'Access grid', '#panel-access');
  const panel = page.locator('#panel-access');

  const allowed = panel.getByRole('button', { name: 'e2e-access-app, local-a: Allowed' }).first();
  const refused = panel.getByRole('button', { name: 'e2e-access-app, or/gpt: Provider closed' }).first();
  await expect(allowed).toHaveText('✓');
  await expect(refused).toHaveText('P');

  await refused.click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toContainText('Refused');
  await expect(drawer.locator('.am-step.is-pass')).toContainText('OpenRouter is open for the tenant');
  await expect(drawer.locator('.am-step.is-fail')).toContainText('OpenRouter is open for the key');
  await expect(drawer.locator('.am-step.is-skipped')).toHaveCount(3);
  await expect(drawer.getByRole('button', { name: 'Edit key access' })).toBeVisible();
  await page.keyboard.press('Escape');

  await panel.getByLabel('Outcome').selectOption('refused');
  await expect(page).toHaveURL(/only=refused/);
  await expect(panel.getByRole('button', { name: /local-a: Allowed/ })).toHaveCount(0);
  await expect(refused).toBeVisible();

  // A query that names a model narrows the columns to it.
  await panel.getByLabel('Outcome').selectOption('');
  await panel.getByLabel('Find a tenant, key or model').fill('gpt');
  await expect(panel.locator('th.am-model')).toHaveCount(1);
  await expect(panel.locator('th.am-model')).toContainText('or/gpt');
});
