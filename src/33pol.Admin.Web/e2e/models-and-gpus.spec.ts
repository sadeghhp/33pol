import { expect, test, type Page } from '@playwright/test';
import { openPrimaryTab, signInThroughGate } from './fixtures/gateway-auth';

test.beforeEach(async ({ page }) => {
  await signInThroughGate(page);
  await openPrimaryTab(page, 'Models and GPUs', '#panel-models-and-gpus');
});

/**
 * The e2e gateway registers no models, so the tests that need one stub the model and backend lists
 * for that page only (and remember a stop or start), while every other call goes to the gateway.
 */
async function stubOneModel(page: Page, initial: 'serving' | 'stopped'): Promise<void> {
  let state: string = initial;
  const id = 'e2e-model';
  await page.route(/\/admin\/api\/models(\?|$)/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: [{ model: { id, url: 'http://127.0.0.1:9/e2e', aliases: [], state, maxContextLength: 8192 }, hasUpstreamCredential: false, pricing: null }] })
      : route.fallback(),
  );
  await page.route(/\/admin\/api\/backends(\?|$)/, (route) =>
    route.fulfill({ json: [{ modelId: id, backend: 'default', url: 'http://127.0.0.1:9/e2e', maxContextLength: 8192, inFlight: 0, priority: 'primary', provider: 'self-hosted', labels: {}, isHealthy: true, state }] }),
  );
  await page.route(/\/admin\/api\/models\/[^/]+\/(stop|start)$/, (route) => {
    const stop = route.request().url().endsWith('/stop');
    state = stop ? 'stopped' : 'serving';
    return route.fulfill({ json: { success: true, message: `Model "${id}" ${stop ? 'stopped' : 'started'}.` } });
  });
  await page.reload();
  await page.locator('#mg-panel-models tbody tr').first().waitFor();
}

const tabs = (page: Page) => page.locator('#panel-models-and-gpus').getByRole('tablist', { name: 'Models and GPUs' });

test('shows the Models and Paid providers tabs, and no GPUs tab without 40sotun', async ({ page }) => {
  await expect(tabs(page).getByRole('tab', { name: 'Models' })).toHaveAttribute('aria-selected', 'true');
  await expect(tabs(page).getByRole('tab', { name: 'Paid providers' })).toBeVisible();
  // The e2e gateway has no 40sotun hub: its tab is hidden, as the 40sotun link is.
  await expect(tabs(page).getByRole('tab', { name: /GPUs/ })).toHaveCount(0);
  await page.goto('./#/models-and-gpus?tab=gpus');
  await expect(page.locator('#mg-panel-models')).toBeVisible();
});

test('keeps the filters in the address', async ({ page }) => {
  await page.locator('#mg-panel-models').getByRole('group', { name: 'Source' }).getByRole('button', { name: 'Paid' }).click();
  await expect(page).toHaveURL(/source=paid/);
  await page.locator('#mg-panel-models').getByRole('group', { name: 'State' }).getByRole('button', { name: 'Stopped' }).click();
  await expect(page).toHaveURL(/state=stopped/);
  await page.reload();
  await expect(page.locator('#mg-panel-models').getByRole('group', { name: 'Source' }).getByRole('button', { name: 'Paid' })).toHaveAttribute('aria-pressed', 'true');
});

test('opens the paid providers as cards', async ({ page }) => {
  await tabs(page).getByRole('tab', { name: 'Paid providers' }).click();
  await expect(page).toHaveURL(/tab=providers/);
  const panel = page.locator('#mg-panel-providers');
  await expect(panel).toBeVisible();
  // The gateway lists every paid provider, configured or not, so there is always a card.
  const cards = panel.locator('.pv-card');
  await expect(cards.first()).toBeVisible();
  await cards.first().getByRole('button', { name: /^Open / }).click();
  await expect(page).toHaveURL(/provider=/);
  await expect(page.locator('#panel-provider')).toBeVisible();
});

test('an old provider address opens its drawer', async ({ page }) => {
  await page.goto('./#/providers/openrouter');
  await expect(page).toHaveURL(/#\/models-and-gpus\?tab=providers&provider=openrouter/);
  await expect(page.getByRole('dialog').locator('#panel-provider')).toBeVisible();
});

test('stops a serving model after confirmation, through the change tray', async ({ page }) => {
  await stubOneModel(page, 'serving');
  const rows = page.locator('#mg-panel-models tbody tr');
  const stopBtn = rows.first().getByRole('button', { name: 'Stop model' });

  await stopBtn.click();
  await expect(page.getByRole('heading', { name: 'Stop model?' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.locator('.toast')).toContainText(/Staged/);
  await expect(rows.first()).toContainText('staged');

  await page.getByRole('button', { name: /^1 change to review$/ }).click();
  const tray = page.getByRole('dialog').filter({ hasText: 'Changes to review' });
  await expect(tray).toBeVisible();
  await expect(tray).toContainText('Stop model');
  await tray.getByRole('button', { name: /^Save all/ }).click();
  await expect(tray).toBeHidden();
});

test('starts a stopped model after confirmation, through the change tray', async ({ page }) => {
  await stubOneModel(page, 'stopped');
  const rows = page.locator('#mg-panel-models tbody tr');
  const startBtn = rows.first().getByRole('button', { name: 'Start model' });

  await startBtn.click();
  await expect(page.getByRole('heading', { name: 'Start model?' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.locator('.toast')).toContainText(/Staged/);
});

test('a model opens its drawer with its backends', async ({ page }) => {
  await stubOneModel(page, 'serving');
  const rows = page.locator('#mg-panel-models tbody tr');
  await rows.first().click();
  await expect(page).toHaveURL(/model=/);
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('heading', { name: 'Backends' })).toBeVisible();
  await expect(drawer.getByRole('heading', { name: 'Who can call it' })).toBeVisible();
});
