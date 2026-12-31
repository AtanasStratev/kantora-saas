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
  const minWage = page.getByRole('row', { name: /Минимална месечна работна заплата/ });
  await expect(minWage.filter({ hasText: '620,2' })).toContainText('до 31.12.2026');
  await expect(minWage.filter({ hasText: '660' })).toContainText('от 01.01.2027');
  await expect(page.getByText('работодател 4,8 · служител 3,2').first()).toBeVisible();
  const years = page.getByRole('region', { name: 'Готовност по години' });
  await expect(years.getByText(/2027 г\.:/)).toBeVisible();
  const calendar = page.getByText('18 дни');
  await calendar.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Неприсъствен ден \(въвеждане на еврото\)/)).toBeVisible();
  await expect(page.getByText('86 дейности × 9 групи професии').first()).toBeVisible();
  await checkThemes(page, context, { parameters: '/parameters' });
});
