import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { latestLink } from '../../scripts/mailpit.mjs';
import { checkThemes } from './a11y';
import {
  enableTwoFactor,
  newIdentity,
  openMailLink,
  registerOwner,
  signIn,
  submitRegistration,
} from './helpers';

/**
 * Абонаменти (ADR-0072): the panel with its own account; a payment, a stop and what the office sees;
 * then the lost phone of an owner and of a colleague.
 */
test('the panel, a stopped office and a lost phone', async ({ page, browser, baseURL }) => {
  test.setTimeout(360_000);
  const officeName = `Абонамент ${Date.now()}`;
  const owner = await registerOwner(page, officeName);
  // Someone who is not an operator has no panel.
  expect((await page.goto('/panel'))?.status()).toBe(404);
  await page.goto('/subscription');
  await expect(page.getByText('Пробен', { exact: true })).toBeVisible();

  // Our account: registered like any other, no office, then added with the script.
  const context = await browser.newContext(baseURL ? { baseURL } : {});
  const us = await context.newPage();
  const who = newIdentity('operator');
  const after = await submitRegistration(us, 'Няма', who);
  await openMailLink(us, who.email, 'Потвърдете имейла', after);
  await enableTwoFactor(us, who.password);
  await expect(us.getByLabel('Име на кантората')).toBeVisible();
  execFileSync(process.execPath, ['scripts/panel-operator.mjs', 'add', who.email]);
  await us.goto('/');
  await expect(us).toHaveURL(/\/panel$/);
  await us.getByLabel('Име').fill(officeName);
  await us.keyboard.press('Enter');
  await expect(us.getByText(/^Показани 1 от/)).toBeVisible();
  await checkThemes(us, context, {
    'panel-offices': `/panel?q=${encodeURIComponent(officeName)}`,
  });
  await us.getByRole('link', { name: officeName }).press('Enter');
  await expect(us.getByRole('heading', { name: officeName })).toBeVisible();

  // A payment, with the keyboard.
  const pay = us.getByRole('region', { name: 'Запиши плащане' });
  await pay.getByRole('button', { name: 'Запиши плащането' }).press('Enter');
  await expect(pay.getByRole('alert')).toHaveText('Въведете дата на плащането.');
  await pay.getByLabel('Платено на').fill('д');
  await pay.getByLabel('Сума, EUR').fill('1234,5');
  await pay.getByLabel(/Платено до/).fill('31.12.2030');
  await pay.getByLabel('Бележка').fill('Фактура 7');
  await pay.getByLabel('Бележка').press('Enter');
  await expect(pay.getByRole('status')).toHaveText('Плащането е записано и срокът е удължен.');
  await expect(us.getByRole('cell', { name: '1 234,50', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Платен', { exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Фактура 7' })).toBeVisible();

  // Stopped: read-only at once, whatever the screen.
  const stop = us.getByRole('region', { name: 'Спри кантората' });
  await stop.getByLabel('Причина').fill('Проба на спирането');
  await stop.getByRole('button', { name: 'Спри…' }).press('Enter');
  const dialog = us.getByRole('dialog');
  await dialog.getByLabel('Вашата парола').fill('грешна-парола');
  await dialog.getByLabel('Вашата парола').press('Enter');
  await expect(us.getByText('Паролата не е вярна.')).toBeVisible();
  await stop.getByRole('button', { name: 'Спри…' }).press('Enter');
  await dialog.getByLabel('Вашата парола').fill(who.password);
  await dialog.getByLabel('Вашата парола').press('Enter');
  await expect(us.getByRole('heading', { name: 'Пусни отново' })).toBeVisible();
  await checkThemes(us, context, { 'panel-office': new URL(us.url()).pathname });
  await page.goto('/companies');
  await expect(page.getByText('Кантората е само за четене.')).toBeVisible();
  await page.getByLabel('Наименование').fill('Нова ООД');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/абонаментът ѝ е изтекъл или спрян/)).toBeVisible();
  await checkThemes(page, page.context(), { 'subscription-stopped': '/subscription' });

  const start = us.getByRole('region', { name: 'Пусни отново' });
  await start.getByLabel('Причина').fill('Край на пробата');
  await start.getByRole('button', { name: 'Пусни отново…' }).press('Enter');
  await dialog.getByLabel('Вашата парола').fill(who.password);
  await dialog.getByLabel('Вашата парола').press('Enter');
  await expect(us.getByRole('heading', { name: 'Спри кантората' })).toBeVisible();

  // Over, but in the 14 days.
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query(`SELECT set_config('app.system_actor', 'support', false)`);
  await db.query(
    `UPDATE app.office SET subscription_until = (now() AT TIME ZONE 'Europe/Sofia')::date - 1 WHERE name = $1`,
    [officeName],
  );
  await db.end();
  await page.goto('/companies');
  await expect(page.getByText(/Всичко работи, но от/)).toBeVisible();
  await page.getByLabel('Наименование').fill('Още може ООД');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: 'Още може ООД' })).toBeVisible();

  // A colleague joins and loses the phone; the owner resets the protection.
  const colleague = newIdentity('colleague');
  await page.goto('/team');
  await page.getByLabel('Имейл').fill(colleague.email);
  await page.keyboard.press('Enter');
  const link = (await page.getByTestId('invite-link').textContent())?.trim() ?? '';
  const theirs = await browser.newContext(baseURL ? { baseURL } : {});
  const them = await theirs.newPage();
  await them.goto(link);
  await them.getByRole('link', { name: 'Нямам профил: регистрация' }).press('Enter');
  await them.getByLabel('Вашето име').fill(colleague.name);
  await them.getByLabel('Парола', { exact: true }).fill(colleague.password);
  await them.getByLabel(/Повторете/).fill(colleague.password);
  const sent = Date.now() - 1000;
  await them.keyboard.press('Enter');
  await expect(them.getByRole('status')).toContainText('Изпратихме връзка');
  await openMailLink(them, colleague.email, 'Потвърдете имейла', sent);
  await enableTwoFactor(them, colleague.password);
  await them.getByRole('button', { name: 'Приеми поканата' }).press('Enter');
  await expect(them.locator('header')).toContainText(officeName);

  await page.reload();
  const resetAt = Date.now() - 1000;
  await page.getByRole('button', { name: 'Нулирай защитата…' }).press('Enter');
  await page.getByRole('dialog').getByLabel('Вашата парола').fill(owner.password);
  await page.screenshot({ path: 'test-results/screens/team-reset.png' });
  await page.getByRole('dialog').getByLabel('Вашата парола').press('Enter');
  await expect(page.getByText(/Връзката за нова парола е изпратена/)).toBeVisible();

  /** Out everywhere, the old password is useless, the link in the mail leads back in. */
  const comeBack = async (
    p: typeof page,
    person: { email: string; password: string },
    at: number,
  ) => {
    await p.goto('/');
    await expect(p).toHaveURL(/\/login/);
    await p.getByLabel('Имейл').fill(person.email);
    await p.getByLabel('Парола').fill(person.password);
    await p.keyboard.press('Enter');
    await expect(p.getByText('Грешен имейл или парола.')).toBeVisible();
    const fresh = newIdentity('x').password;
    await p.goto(await latestLink(person.email, 'Смяна на парола', { after: at }));
    await p.getByLabel('Нова парола', { exact: true }).fill(fresh);
    await p.getByLabel(/Повторете/).fill(fresh);
    await p.keyboard.press('Enter');
    await expect(p.getByRole('status')).toContainText('Паролата е сменена.');
    await p.goto('/login');
    await p.getByLabel('Имейл').fill(person.email);
    await p.getByLabel('Парола').fill(fresh);
    await p.keyboard.press('Enter');
    await expect(p).toHaveURL(/\/2fa\/setup/);
    const secret = await enableTwoFactor(p, fresh);
    await expect(p.locator('header')).toContainText(officeName);
    return { password: fresh, secret };
  };
  await comeBack(them, colleague, resetAt);

  // The owner lost theirs: only we can help.
  await us.reload();
  const reset = us.getByRole('region', { name: /Собственик без телефон/ });
  const ask = async (email: string) => {
    await reset.getByLabel('Имейл, с който влиза').fill(email);
    await reset.getByLabel('Как е проверена самоличността').fill('Проба: видео разговор');
    await reset.getByRole('button', { name: 'Нулирай защитата…' }).press('Enter');
    await dialog.getByLabel('Вашата парола').fill(who.password);
    await dialog.getByLabel('Вашата парола').press('Enter');
  };
  await ask(colleague.email);
  await expect(reset.getByRole('alert')).toContainText('от „Екип“');
  const ownerAt = Date.now() - 1000;
  await ask(owner.email);
  await expect(reset.getByRole('status')).toContainText('връзката за нова парола е изпратена');
  const again = await comeBack(page, owner, ownerAt);
  await page.goto('/audit/sign-ins');
  await expect(page.getByText('Защитата е нулирана от поддръжката')).toBeVisible();
  await expect(page.getByText('Защитата е нулирана от собственика')).toBeVisible();
  await page.goto('/audit');
  await expect(page.getByText('поддръжката на програмата').first()).toBeVisible();

  await checkThemes(us, context, { 'panel-log': '/panel/log' });
  await expect(us.getByText('Проба: видео разговор').first()).toBeVisible();
  await us.goto('/panel/account');
  await expect(us.getByRole('heading', { name: 'Профил' })).toBeVisible();

  // Removed: signed out at once, and no panel after that.
  execFileSync(process.execPath, ['scripts/panel-operator.mjs', 'remove', who.email]);
  await us.goto('/panel');
  await expect(us).toHaveURL(/\/login/);
  await context.close();
  await theirs.close();
  await page.context().clearCookies();
  await signIn(page, { ...owner, ...again });
  await expect(page.locator('header')).toContainText(officeName);
});
