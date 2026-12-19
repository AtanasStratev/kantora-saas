import { expect, test } from '@playwright/test';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

test('payroll parameters 2026 are listed with sources; tables fold open (ADR-0045)', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  await page.goto('/parameters');
  await expect(page.getByRole('cell', { name: /Минимална месечна работна заплата/ })).toBeVisible();
  await expect(page.getByText('работодател 4,8 · служител 3,2')).toBeVisible();
  const calendar = page.getByText('18 дни');
  await calendar.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Неприсъствен ден \(въвеждане на еврото\)/)).toBeVisible();
  await expect(page.getByText('86 дейности × 9 групи професии').first()).toBeVisible();
  await checkThemes(page, context, { parameters: '/parameters' });
});
