import { expect, test, type Page } from '@playwright/test';
import { totp } from '../../scripts/dev-totp.mjs';
import { latestLink } from '../../scripts/mailpit.mjs';
import { checkThemes } from './a11y';
import { freshCode, newIdentity, registerOwner, signIn, signOut } from './helpers';

const alert = (page: Page) => page.getByRole('alert').filter({ hasText: /\S/ }).first();

test('a password that is easy to guess or known from a leak is refused', async ({ page }) => {
  const who = newIdentity('weak');
  const tryWith = async (password: string) => {
    await page.goto('/register');
    await page.getByLabel('Име на кантората').fill('Кантора Парола');
    await page.locator('#name').fill(who.name);
    await page.locator('#email').fill(who.email);
    await page.locator('#password').fill(password);
    await page.locator('#password2').fill(password);
    await page.keyboard.press('Enter');
  };
  await tryWith('Kantora-2026!');
  await expect(alert(page)).toContainText('отгатва лесно');
  await tryWith('tri-sini-chasha-9471');
  await expect(alert(page)).toContainText('изтекли пароли');
});

test('new password, new phone, a used code, and the list of sign-ins', async ({
  page,
  browser,
  context,
}) => {
  test.setTimeout(240_000);
  const user = await registerOwner(page, 'E2E Защита');
  const other = await browser.newContext();
  const laptop = await other.newPage();
  await signIn(laptop, user);
  await expect(laptop.locator('header')).toContainText('E2E Защита');

  // --- The password: wrong first, then changed; the other device is out.
  await page.goto('/account');
  const change = async (current: string, next: string) => {
    await page.getByLabel('Сегашна парола').fill(current);
    await page.getByLabel('Нова парола', { exact: true }).fill(next);
    await page.getByLabel('Повторете новата парола').fill(next);
    await page.keyboard.press('Enter');
  };
  const next = newIdentity('x').password;
  await change('not-the-password-7', next);
  await expect(alert(page)).toContainText('Паролата е грешна');
  await change(user.password, 'tri-sini-chasha-9471');
  await expect(alert(page)).toContainText('изтекли пароли');
  const after = Date.now() - 1000;
  await change(user.password, next);
  await expect(page.getByRole('status')).toContainText('Паролата е сменена');
  user.password = next;
  await laptop.goto('/');
  await expect(laptop).toHaveURL(/\/login/);
  // The person hears about it by mail; the text has no link to it.
  await expect(
    latestLink(user.email, 'Промяна в защитата', { after, timeoutMs: 1500 }),
  ).rejects.toThrow();

  // --- A code that has just been used does not open a second session.
  await signIn(laptop, user);
  await expect(laptop.locator('header')).toContainText('E2E Защита');
  const used = totp(user.secret);
  await signOut(laptop);
  await laptop.getByLabel('Имейл').fill(user.email);
  await laptop.getByLabel('Парола').fill(user.password);
  await laptop.keyboard.press('Enter');
  await expect(laptop).toHaveURL(/\/login\/2fa/);
  await laptop.getByLabel('Код от приложението').fill(await freshCode(user.secret));
  await laptop.keyboard.press('Enter');
  await expect(laptop.locator('header')).toContainText('E2E Защита');
  const replay = await laptop.request.post('/api/auth/two-factor/verify-totp', {
    headers: { Origin: 'http://localhost:3000' },
    data: { code: used },
  });
  expect(replay.status()).toBe(401);
  const trust = await laptop.request.post('/api/auth/two-factor/verify-totp', {
    headers: { Origin: 'http://localhost:3000' },
    data: { code: '000000', trustDevice: true },
  });
  expect(trust.status()).toBe(400);

  // --- A new phone: the old one works until the new one has given a code.
  await page.goto('/account');
  await page.getByLabel('Парола', { exact: true }).fill(user.password);
  await page.getByLabel('Код от стария телефон').fill('000000');
  await page.keyboard.press('Enter');
  await expect(alert(page)).toContainText('Кодът не е верен');
  await page.getByLabel('Код от стария телефон').fill(await freshCode(user.secret));
  await page.keyboard.press('Enter');
  const secret = (await page.locator('code').first().textContent())?.trim() ?? '';
  expect(secret).toMatch(/^[A-Z2-7]{40,}$/);
  expect(secret).not.toBe(user.secret);
  const backup = ((await page.locator('pre').textContent()) ?? '').split('\n');
  expect(backup).toHaveLength(10);
  await page.screenshot({ path: 'test-results/screens/new-phone-light.png', fullPage: true });
  await page.getByLabel(/6-цифрения код/).fill(await freshCode(secret));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toContainText('на новия телефон');
  // The old codes and the sessions of the other devices are over; the new ones work.
  await laptop.goto('/login');
  await laptop.getByLabel('Имейл').fill(user.email);
  await laptop.getByLabel('Парола').fill(user.password);
  await laptop.keyboard.press('Enter');
  await expect(laptop).toHaveURL(/\/login\/2fa/);
  await laptop.getByLabel('Код от приложението').fill(await freshCode(user.secret));
  await laptop.keyboard.press('Enter');
  await expect(alert(laptop)).toContainText('Кодът е грешен');
  const byBackup = await laptop.request.post('/api/auth/two-factor/verify-backup-code', {
    headers: { Origin: 'http://localhost:3000' },
    data: { code: backup[0] },
  });
  expect(byBackup.status()).toBe(200);
  expect(await byBackup.json()).not.toHaveProperty('token');
  user.secret = secret;

  // --- One session is ended by its row; the key of the session is nowhere in the page.
  await page.goto('/account');
  const keys = (await context.cookies()).filter((c) => c.name.includes('session_token'));
  expect(keys).toHaveLength(1);
  expect(await page.content()).not.toContain(
    decodeURIComponent(keys[0]?.value ?? '').split('.')[0],
  );
  await page.getByRole('button', { name: 'Прекрати', exact: true }).click();
  await expect(page.getByText('Няма други активни сесии')).toBeVisible();

  await expect(page.locator('header').getByRole('button', { name: 'Изход' })).toBeVisible();

  // --- The owner sees it all.
  await page.goto('/audit');
  await page.getByRole('link', { name: '„Входове“' }).click();
  const table = page.getByRole('table', { name: 'Входове' });
  for (const text of [
    'Прекратена сесия',
    'Вход с резервен код',
    'Грешен код',
    'Нов телефон за кодовете',
    'Сменена парола',
    'Грешна парола',
    'Изход',
    'Вярна парола, чака код',
    'Включена двуфакторна защита',
    'Вход през връзка от имейл',
  ]) {
    await expect(table.getByRole('cell', { name: text }).first()).toBeVisible();
  }
  await expect(table).toContainText('Chrome на Windows');
  await checkThemes(page, context, { 'sign-ins': '/audit/sign-ins', account: '/account' });
  await other.close();
});
