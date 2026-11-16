import { expect, test } from '@playwright/test';
import { signInThroughGate } from './fixtures/gateway-auth';

test.beforeEach(async ({ page }) => {
  await signInThroughGate(page);
});

test('renders Home and toggles pause', async ({ page }) => {
  await expect(page.locator('#panel-dashboard')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Home', level: 2 })).toBeVisible();
  const onboarding = page.getByText('No traffic yet');
  const vitals = page.getByText('Requests', { exact: true });
  await expect(onboarding.or(vitals)).toBeVisible();

  // The attention list always has a headline, even when nothing needs the operator.
  await expect(page.locator('#home-attention-title')).toHaveText(/needs? you/);

  const pauseBtn = page.getByRole('button', { name: 'Pause' });
  await pauseBtn.click();
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
});

test('#/home leads to Home with its query kept', async ({ page }) => {
  await page.goto('./#/home?window=1h');
  await expect(page).toHaveURL(/#\/dashboard\?window=1h/);
  await expect(page.locator('#panel-dashboard')).toBeVisible();
});

test('asks the gateway why a key is refused a model', async ({ page }) => {
  const card = page.locator('.home-refusal');
  await expect(card.getByRole('heading', { name: 'Why was a request refused?' })).toBeVisible();
  const keySelect = card.getByLabel('Key');
  // The e2e gateway seeds keys; pick the first one offered.
  await expect(keySelect.locator('option')).not.toHaveCount(1);
  const first = await keySelect.locator('option').nth(1).getAttribute('value');
  await keySelect.selectOption(first ?? '');
  await card.getByLabel('Model').fill('no-such-model-e2e');
  await card.getByRole('button', { name: 'Check' }).click();
  await expect(card.locator('.home-refusal-headline')).toContainText('is refused no-such-model-e2e');
  await expect(card.locator('.home-refusal-step.is-fail')).toHaveCount(1);
  await expect(card.getByRole('button', { name: 'Open Models and GPUs' })).toBeVisible();
});

test('More opens the live-summary cards and keeps it in the address', async ({ page }) => {
  const vitals = page.getByText('Requests', { exact: true });
  test.skip(!(await vitals.isVisible().catch(() => false)), 'No traffic on this gateway: More is not shown.');
  const toggle = page.locator('.home-more-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(page).toHaveURL(/more=1/);
  await expect(page.locator('#home-more-body')).toBeVisible();
  await expect(page.locator('#home-more-body .backends-card')).toBeVisible();
  await expect(page.locator('#home-more-body .finops-card')).toHaveCount(0);
});
