import type { Page } from '@playwright/test';

/** Matches GatewayWebApplicationFactory bootstrap admin key. */
export const ADMIN_E2E_KEY = process.env.ADMIN_E2E_KEY ?? 'sk-33pol-integration-admin-key';

export async function signInThroughGate(page: Page, apiKey = ADMIN_E2E_KEY): Promise<void> {
  await page.goto('./');
  await page.getByLabel('Admin API key').fill(apiKey);
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.getByRole('navigation', { name: 'Main' }).waitFor();
}

/**
 * Where each of the old menu's pages lives in the grouped rail: a section, and the tab over the
 * page when the section has more than one page for an operator key.
 */
export const OLD_PAGES: Record<string, { section: string; tab?: string; source?: string }> = {
  Overview: { section: 'Home' },
  // One page since phase 5; the old tabs are its sources (Everything, Errors grouped, History).
  Errors: { section: 'Logs and errors', source: 'Errors, grouped' },
  Logs: { section: 'Logs and errors', source: 'Everything' },
  // One page with its own tabs (Models, Paid providers, GPUs) since the redesign's phase 3.
  Routing: { section: 'Models and GPUs' },
  Providers: { section: 'Models and GPUs' },
  'Models and GPUs': { section: 'Models and GPUs' },
  // One page since phase 2; the access grid is its view toggle (e2e/fixtures/tenants-keys.ts).
  Tenants: { section: 'Tenants and keys' },
  Keys: { section: 'Tenants and keys' },
  'API keys': { section: 'Tenants and keys' },
  'Rate limits': { section: 'Limits' },
  Limits: { section: 'Limits' },
  Usage: { section: 'Usage and cost' },
  Settings: { section: 'Settings' },
};

/** Opens a section from the rail by its name. */
export async function openSection(page: Page, section: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: section, exact: true }).click();
}

/** Opens one of the tabs over the page that list the section's pages. */
export async function openSectionTab(page: Page, tab: string): Promise<void> {
  await page.locator('.section-tabs').getByRole('tab', { name: tab, exact: true }).click();
}

/** Picks a source of the Logs and errors page: Everything, Errors grouped or History (Loki). */
export async function openLogsSource(page: Page, source: string): Promise<void> {
  await page.getByRole('group', { name: 'Source' }).getByRole('button', { name: source, exact: true }).click();
}

/** Opens an old menu page (by its old label) through the new rail, then waits for its panel. */
export async function openPrimaryTab(page: Page, label: string, panel: string): Promise<void> {
  const where = OLD_PAGES[label];
  if (!where) throw new Error(`No rail place for "${label}"`);
  await openSection(page, where.section);
  if (where.tab) await openSectionTab(page, where.tab);
  if (where.source) await openLogsSource(page, where.source);
  await page.locator(panel).waitFor({ state: 'visible' });
}
