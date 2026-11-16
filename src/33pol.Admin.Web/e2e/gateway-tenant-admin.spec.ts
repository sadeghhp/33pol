import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { ADMIN_E2E_KEY, openSection, signInThroughGate } from './fixtures/gateway-auth';

const asOperator = { Authorization: `Bearer ${ADMIN_E2E_KEY}` };

/** As if 40sotun were deployed beside the gateway; returns the sign-outs the console sent it. */
async function stubSotun40(page: Page): Promise<string[]> {
  const signOuts: string[] = [];
  await page.route('**/admin/40sotun/healthz', (route) => route.fulfill({ status: 200, body: '{"ok":true}' }));
  await page.route('**/admin/40sotun/api/session', (route) => {
    signOuts.push(route.request().method());
    return route.fulfill({ status: 204 });
  });
  return signOuts;
}

/** A tenant of its own with an admin key, an application key and a limit on that key. */
async function seedTenant(request: APIRequestContext) {
  const slug = `e2e-team-${Date.now().toString(36)}`;
  const tenant = await request.post('/admin/api/tenants', { headers: asOperator, data: { slug, name: `Team ${slug}` } });
  expect(tenant.status()).toBe(201);
  const tenantId = (await tenant.json()).id as string;
  const inTenant = { ...asOperator, 'X-33pol-Tenant': tenantId };

  const admin = await request.post('/admin/api/keys', { headers: inTenant, data: { role: 'Admin', label: 'team-admin' } });
  expect(admin.status()).toBe(201);
  const app = await request.post('/admin/api/keys', { headers: inTenant, data: { role: 'Inference', label: 'team-app' } });
  expect(app.status()).toBe(201);

  const rule = await request.put('/admin/api/rate-limits/rules', {
    headers: asOperator,
    data: { scope: 'api_key', target: (await app.json()).id, rpm: 61, burst: 7, maxConcurrentStreams: 3, tpm: 250000 },
  });
  expect(rule.status()).toBe(200);

  return { slug, adminSecret: (await admin.json()).secret as string };
}

test("a tenant's own admin key signs in and sees only its tenant", async ({ page, request }) => {
  const { slug, adminSecret } = await seedTenant(request);
  await stubSotun40(page);

  await signInThroughGate(page, adminSecret);

  // It lands on the first page it may open, with the operator's pages left out of the menu.
  await expect(page.locator('#panel-usage, .page').first()).toBeVisible();
  await expect(page).toHaveURL(/#\/usage/);
  const rail = page.getByRole('navigation', { name: 'Main' });
  await expect(rail.getByRole('link')).toHaveText(['Tenants and keys', 'Limits', 'Usage and cost']);
  await expect(page.locator('.topbar .key-tag').first()).toContainText(`Team ${slug}`);
  // 40sotun runs the GPUs every tenant shares: not this key's to open.
  await expect(page.locator('.rail-link', { hasText: '40sotun' })).toHaveCount(0);

  await openSection(page, 'Limits');
  const limits = page.locator('#panel-limits');
  await expect(limits.locator('.tn-shared')).toContainText('default tier');
  await expect(limits.locator('.tn-shared .tn-nums')).toContainText('rpm');
  const row = limits.locator('tbody tr');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('team-app');
  await expect(row).toContainText('61');
  await expect(row).toContainText('250,000');

  await openSection(page, 'Tenants and keys');
  // Its own tenant only: no tenant list, no operator controls, its keys and its access grid.
  const tenantPage = page.locator('#panel-tenants');
  await expect(tenantPage).toBeVisible();
  await expect(page.locator('.section-tabs')).toHaveCount(0);
  await expect(tenantPage.locator('.tk-list')).toHaveCount(0);
  await expect(tenantPage.getByRole('button', { name: 'New tenant' })).toHaveCount(0);
  await expect(tenantPage.getByRole('button', { name: /Move to another tenant/ })).toHaveCount(0);
  await expect(tenantPage.getByRole('button', { name: 'Edit tenant' })).toHaveCount(0);
  await expect(tenantPage.locator('.tk-tenant h2')).toContainText(`Team ${slug}`);
  await expect(tenantPage.locator('.t-tenant-keys tbody tr', { hasText: 'team-app' })).toBeVisible();
  await expect(tenantPage.locator('.t-tenant-keys tbody tr', { hasText: 'team-admin' })).toBeVisible();
  // Its limits are listed read-only, with the way to its Limits page.
  await expect(tenantPage.locator('#tk-section-limits tbody tr', { hasText: 'team-app' })).toContainText('61');
  await expect(tenantPage.locator('#tk-section-limits').getByRole('link', { name: 'Open Limits' })).toBeVisible();

  // The key drawer offers no rotation, which is the operator's.
  await tenantPage.getByRole('button', { name: 'Open key team-app' }).click();
  const drawer = page.locator('.drawer[role="dialog"]').filter({ has: page.locator('.kd') });
  await expect(drawer.getByRole('button', { name: 'Revoke key' })).toBeVisible();
  await expect(drawer.getByRole('button', { name: /Rotate key/ })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // The access grid shows its own tenant, by name and without a link to a tenant page.
  await tenantPage.locator('.page-actions').getByRole('button', { name: 'Access grid', exact: true }).click();
  await expect(page.locator('#panel-access')).toBeVisible();
  await expect(page.locator('#panel-access .am-tenant a')).toHaveCount(0);

  // An operator page typed into the address bar goes back to the tenant's own.
  await page.goto('./#/ratelimits');
  await expect(page).toHaveURL(/#\/usage/);
  await expect(page.locator('.alert, .notice.error')).toHaveCount(0);
});

test('an operator key still gets the whole console', async ({ page }) => {
  const signOuts = await stubSotun40(page);
  await signInThroughGate(page);
  await expect(page).toHaveURL(/#\/dashboard/);
  // Its Limits section is the gateway-wide rate limits page, not a tenant's read-only one.
  await openSection(page, 'Limits');
  await expect(page).toHaveURL(/#\/ratelimits/);
  await expect(page.locator('#panel-ratelimits')).toBeVisible();
  await expect(page.locator('.rail-link', { hasText: '40sotun' })).toBeVisible();

  // Signing out ends the 40sotun session too, so the next key does not inherit it.
  signOuts.length = 0;
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect.poll(() => signOuts).toEqual(['DELETE']);
});
