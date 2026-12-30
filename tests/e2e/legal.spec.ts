import { expect, test } from '@playwright/test';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

const PAGES = [
  ['Общи условия', '/terms'],
  ['Поверителност', '/privacy'],
  ['Обработване на данни', '/data-processing'],
] as const;

test('the legal texts open without signing in, and say that they are drafts', async ({ page }) => {
  for (const from of ['/login', '/register']) {
    for (const [name, url] of PAGES) {
      await page.goto(from);
      await page.getByRole('link', { name, exact: true }).press('Enter');
      await expect(page).toHaveURL(url);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(page.getByRole('note')).toContainText('още не е в сила');
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    }
  }
});

test.describe('themes', () => {
  test.use({ storageState: OWNER_STATE });
  test('the legal texts in the three themes', async ({ page, context }) => {
    test.setTimeout(180_000);
    await checkThemes(page, context, {
      'legal-terms': '/terms',
      'legal-privacy': '/privacy',
      'legal-data-processing': '/data-processing',
      'legal-register-form': '/register',
    });
  });
});
