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
export const OLD_PAGES: Record<string, { section: string; tab?: string }> = {
  Overview: { section: 'Home' },
  Errors: { section: 'Logs and errors', tab: 'Errors' },
  Logs: { section: 'Logs and errors', tab: 'Logs' },
  // One page with its own tabs (Models, Paid providers, GPUs) since the redesign's phase 3.
  Routing: { section: 'Models and GPUs' },
  Providers: { section: 'Models and GPUs' },
  'Models and GPUs': { section: 'Models and GPUs' },
  Tenants: { section: 'Tenants and keys', tab: 'Tenants' },
  Keys: { section: 'Tenants and keys', tab: 'API keys' },
  'API keys': { section: 'Tenants and keys', tab: 'API keys' },
  'Access grid': { section: 'Tenants and keys', tab: 'Access grid' },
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

/** Opens an old menu page (by its old label) through the new rail, then waits for its panel. */
export async function openPrimaryTab(page: Page, label: string, panel: string): Promise<void> {
  const where = OLD_PAGES[label];
  if (!where) throw new Error(`No rail place for "${label}"`);
  await openSection(page, where.section);
  if (where.tab) await openSectionTab(page, where.tab);
  await page.locator(panel).waitFor({ state: 'visible' });
}
