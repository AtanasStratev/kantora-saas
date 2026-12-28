import { expect, test } from '@playwright/test';
import { readFileSync, statSync } from 'node:fs';
import { signIn, type TestUser } from '../e2e/helpers';

/** The full export (ADR-0068) of the biggest company, and how long the others wait meanwhile. */
test('full export of the biggest company', async ({ page }) => {
  test.setTimeout(280_000);
  const owner = JSON.parse(readFileSync('test-results-prod/load-owner.json', 'utf8')) as TestUser;
  await signIn(page, owner);
  await page.waitForURL('/');
  await page.goto('/data');
  page.setDefaultTimeout(10_000);
  await page.getByRole('combobox', { name: 'Какво да съдържа' }).press('Enter');
  await page.keyboard.type('Голяма');
  await page.getByRole('option', { name: /Голяма Търговия АД/ }).click();
  const password = page.locator('#export-password');
  await password.fill(owner.password);
  const t = performance.now();
  let making = true;
  let wait = 0;
  const others = (async () => {
    while (making) {
      const s = performance.now();
      await (await page.request.get('/health/live')).dispose();
      wait = Math.max(wait, performance.now() - s);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  })();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 250_000 }),
    password.press('Enter'),
  ]);
  const path = await download.path();
  making = false;
  await others;
  console.log(
    `full export: ${Math.round((performance.now() - t) / 1000)} s, ${Math.round(statSync(path).size / 1e6)} MB, others wait up to ${Math.round(wait)} ms`,
  );
  expect(statSync(path).size).toBeGreaterThan(1e6);
});
