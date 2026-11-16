import { expect, test } from '@playwright/test';
import { openSection, openSectionTab, signInThroughGate } from './fixtures/gateway-auth';

/** The grouped rail, top to bottom, and the old pages each section opens. */
const RAIL = [
  { group: 'Watch', section: 'Home', pages: [{ tab: '', panel: '#panel-dashboard' }] },
  { group: 'Watch', section: 'Logs and errors', pages: [{ tab: '', panel: '#panel-logs-and-errors' }] },
  { group: 'Configure', section: 'Models and GPUs', pages: [{ tab: '', panel: '#panel-models-and-gpus' }] },
  {
    group: 'Configure',
    section: 'Tenants and keys',
    // One page since phase 2: tenants, keys and the access grid.
    pages: [{ tab: '', panel: '#panel-tenants' }],
  },
  { group: 'Configure', section: 'Limits', pages: [{ tab: '', panel: '#panel-ratelimits' }] },
  { group: 'Money', section: 'Usage and cost', pages: [{ tab: '', panel: '#panel-usage' }] },
  { group: 'Gateway', section: 'Settings', pages: [{ tab: '', panel: '#panel-settings' }] },
];

test.beforeEach(async ({ page }) => {
  await signInThroughGate(page);
});

test('the rail groups the seven sections', async ({ page }) => {
  const rail = page.getByRole('navigation', { name: 'Main' });
  for (const group of ['Watch', 'Configure', 'Money', 'Gateway']) {
    const sections = RAIL.filter((r) => r.group === group).map((r) => r.section);
    await expect(rail.getByRole('group', { name: group }).getByRole('link')).toHaveText(sections);
  }
});

test('navigates across every section and every page in it', async ({ page }) => {
  for (const item of RAIL) {
    await openSection(page, item.section);
    await expect(page.getByRole('link', { name: item.section, exact: true })).toHaveAttribute('aria-current', 'page');
    for (const p of item.pages) {
      if (p.tab) {
        await openSectionTab(page, p.tab);
        await expect(page.locator('.section-tabs').getByRole('tab', { name: p.tab, exact: true })).toHaveAttribute('aria-selected', 'true');
      } else {
        await expect(page.locator('.section-tabs')).toHaveCount(0);
      }
      await expect(page.locator(p.panel).first()).toBeVisible();
    }
  }
});

test('the new section addresses open the section, filters kept', async ({ page }) => {
  await page.goto('./#/home');
  await expect(page).toHaveURL(/#\/dashboard/);
  await page.goto('./#/logs-and-errors?model=e2e-model');
  await expect(page).toHaveURL(/#\/logs-and-errors\?model=e2e-model/);
  await expect(page.locator('#panel-errors')).toBeVisible();
  await page.goto('./#/models-and-gpus');
  await expect(page.locator('#panel-models-and-gpus')).toBeVisible();
  await page.goto('./#/tenants-and-keys');
  await expect(page.locator('#panel-tenants')).toBeVisible();
  await page.goto('./#/all-limits');
  await expect(page.locator('#panel-ratelimits')).toBeVisible();
});

test('old Logs and Errors addresses open Logs and errors on their source, filters kept', async ({ page }) => {
  await page.goto('./#/errors?model=e2e-model&range=7d');
  await expect(page).toHaveURL(/#\/logs-and-errors\?source=errors&model=e2e-model&range=7d/);
  await expect(page.locator('#panel-errors')).toBeVisible();
  await page.goto('./#/logs');
  await expect(page).toHaveURL(/#\/logs-and-errors\?source=everything/);
  await expect(page.locator('#panel-logs')).toBeVisible();
});

test('old Settings links for rate limits and model access land on their new pages', async ({ page }) => {
  await page.goto('./#/settings?sub=ratelimits');
  await expect(page.locator('#panel-ratelimits')).toBeVisible();
  await page.goto('./#/settings?sub=access');
  await expect(page.locator('#panel-tenants')).toBeVisible();
});

test('old Routing and Providers addresses open Models and GPUs', async ({ page }) => {
  for (const hash of ['#/routing', '#/routing?sub=backends', '#/models', '#/backends']) {
    await page.goto(`./${hash}`);
    await expect(page, hash).toHaveURL(/#\/models-and-gpus(\?|$)/);
    await expect(page.locator('#mg-panel-models'), hash).toBeVisible();
  }
  await page.goto('./#/providers');
  await expect(page).toHaveURL(/#\/models-and-gpus\?tab=providers/);
  await expect(page.locator('#mg-panel-providers')).toBeVisible();
});

test('every old page hash still opens its page', async ({ page }) => {
  for (const [hash, panel] of [
    ['#/dashboard', '#panel-dashboard'],
    ['#/errors', '#panel-errors'],
    ['#/logs', '#panel-logs'],
    ['#/routing', '#panel-models-and-gpus'],
    ['#/providers', '#panel-models-and-gpus'],
    ['#/tenants', '#panel-tenants'],
    ['#/keys', '#panel-tenants'],
    ['#/access', '#panel-access'],
    ['#/ratelimits', '#panel-ratelimits'],
    ['#/usage', '#panel-usage'],
    ['#/settings', '#panel-settings'],
  ]) {
    await page.goto(`./${hash}`);
    await expect(page.locator(panel), hash).toBeVisible();
  }
});
