import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { registerOwner, signIn } from '../e2e/helpers';

if (existsSync('.env')) process.loadEnvFile('.env');

// Fictitious values (ADR-0044): no one's ЕГН, IBAN or name.
const EGN = `99${String(Date.now()).slice(-8)}`;
const EGN2 = `98${EGN.slice(2)}`;
const IBAN = 'BG11TEST99998877665544';
const NAME = 'Калинка Пробна Лозева';
const ADDRESS = 'гр. Измислен, ул. Никоя 17';
const WAGE = '7391.46';
const DB = 'kantora_prod_check';

type Line = Record<string, unknown> & { event?: string };
const raw = () => readFileSync('test-results-prod/server.log', 'utf8');
const lines = (): Line[] =>
  raw()
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as Line);

function connect(database: string) {
  const url = new URL(process.env.DATABASE_URL ?? '');
  url.pathname = `/${database}`;
  return new pg.Client({ connectionString: url.toString() });
}

/** axe and a screenshot in the three themes, by the cookie every visitor has. */
async function look(page: Page, name: string, setTheme: (theme: string) => Promise<void>) {
  for (const theme of ['light', 'dark', 'black']) {
    await setTheme(theme);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(axe.violations.map((v) => `${name} ${theme}: ${v.id}: ${v.help}`)).toEqual([]);
    await page.screenshot({ path: `test-results-prod/screens/${name}-${theme}.png` });
  }
}

test('a known ЕГН never reaches the log, and a failure can be found by its code', async ({
  page,
  context,
}) => {
  const db = connect(DB);
  await db.connect();
  const admin = connect('postgres');
  await admin.connect();
  const cookieTheme = async (theme: string) => {
    await context.addCookies([
      {
        name: '__Host-kantora-theme',
        value: theme,
        url: 'https://localhost:3100',
        secure: true,
      },
    ]);
  };
  try {
    // --- Ordinary work with personal data.
    const owner = await registerOwner(page, 'Кантора Дневник');
    const company = `Тайна ${randomBytes(3).toString('hex')} ООД`;
    await page.goto('/companies');
    await page.getByLabel('Наименование').fill(company);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
    await page.goto('/payroll/employees');
    await page.getByLabel('Име, презиме, фамилия').fill(NAME);
    await page.getByLabel('ЕГН / ЛНЧ').fill(EGN);
    await page.getByLabel('Дата на раждане').fill('1985-04-12');
    await page.getByLabel('Адрес').fill(ADDRESS);
    await page.getByLabel('Адрес').press('Enter');
    await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
    const employeeUrl = page.url();
    await page.getByLabel('Номер', { exact: true }).fill('12/2026');
    await page.getByLabel('Сключен на').fill('2026-01-05');
    await page.getByLabel('Начало').fill('2026-01-06');
    await page.getByLabel('Длъжност').fill('Счетоводител');
    await page.getByLabel('Код по НКПД').fill('24111001');
    await page.getByLabel('Основна месечна заплата (€)').fill(WAGE.replace('.', ','));
    await page.getByLabel('Основна месечна заплата (€)').press('Enter');
    await expect(page.getByRole('cell', { name: '7 391,46' })).toBeVisible();

    // --- Values where they do not belong: the address, a wrong password, a used-up link.
    const lost = await page.goto(`/payroll/${EGN}?egn=${EGN}&iban=${IBAN}`);
    expect(lost?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Няма такава страница' })).toBeVisible();
    const inviteToken = randomBytes(32).toString('base64url');
    await page.goto(`/invite/${inviteToken}`);

    // --- The worst case: every read of employees fails with a message that quotes the row.
    const setStoredTheme = async (theme: string) => {
      await cookieTheme(theme);
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.system_actor', 'prod-check', true)`);
      await db.query(
        `INSERT INTO app.user_preference (user_id, theme)
         SELECT id, $2 FROM auth."user" WHERE email = $1
         ON CONFLICT (user_id) DO UPDATE SET theme = EXCLUDED.theme`,
        [owner.email, theme],
      );
      await db.query('COMMIT');
    };
    const form = await context.newPage();
    await form.goto('/payroll/employees');
    await form.getByLabel('Име, презиме, фамилия').fill(NAME);
    await form.getByLabel('ЕГН / ЛНЧ').fill(EGN2);
    await form.getByLabel('Дата на раждане').fill('1985-04-12');
    await form.getByLabel('Адрес').fill(ADDRESS);
    const quoted = [EGN, IBAN, NAME, ADDRESS, WAGE].join(', ');
    await db.query(`
      CREATE FUNCTION app.prod_check_boom() RETURNS boolean LANGUAGE plpgsql AS $f$
      BEGIN
        RAISE EXCEPTION USING ERRCODE = '22000', MESSAGE = ${pg.escapeLiteral(`bad row (${quoted})\n    at ${quoted}`)},
          DETAIL = ${pg.escapeLiteral(`Failing row contains (${quoted}).`)};
      END $f$;
      CREATE POLICY prod_check_boom ON app.employee AS RESTRICTIVE USING (app.prod_check_boom());`);
    // The error does carry the values: otherwise the test would prove nothing.
    await expect(db.query('SELECT app.prod_check_boom()')).rejects.toThrow(EGN);

    await form.getByLabel('Адрес').press('Enter');
    // Not a button that says „Запис…“ for ever: a message with a code, the typed text kept.
    const dialog = form.getByRole('alertdialog', { name: 'Действието не завърши' });
    await expect(dialog).toBeVisible();
    const actionCode = await dialog.locator('code').textContent();
    for (const theme of ['light', 'dark', 'black']) {
      await form.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      const axe = await new AxeBuilder({ page: form }).include('[role=alertdialog]').analyze();
      expect(axe.violations.map((v) => `${theme}: ${v.id}: ${v.help}`)).toEqual([]);
      await form.screenshot({ path: `test-results-prod/screens/failed-action-${theme}.png` });
    }
    await form.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(form.getByLabel('Име, презиме, фамилия')).toHaveValue(NAME);
    await form.close();

    const failed = await page.goto(employeeUrl);
    await expect(
      page.getByRole('heading', { name: 'Страницата не можа да се отвори' }),
    ).toBeFocused();
    const code = await page.locator('main code').textContent();
    const requestId = failed?.headers()['x-request-id'];
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.locator('body')).not.toContainText(EGN);
    // The menu stays, so the person can go on with something else.
    await expect(page.getByRole('link', { name: 'Статии' }).first()).toBeVisible();
    await look(page, 'error-page', setStoredTheme);

    await db.query('DROP POLICY prod_check_boom ON app.employee');
    await page.getByRole('button', { name: 'Опитай отново' }).press('Enter');
    await expect(page.getByRole('heading', { name: NAME })).toBeVisible();

    await page.goto('/journal/няма');
    await look(page, 'not-found', setStoredTheme);

    // --- A number sent by the caller is not used.
    const forged = await page.request.get('/health', { headers: { 'x-request-id': `x${EGN}` } });
    expect(forged.headers()['x-request-id']).not.toContain(EGN);
    expect(await forged.json()).toEqual({ status: 'ok' });

    // --- The database goes away, and comes back.
    await admin.query(`ALTER DATABASE ${DB} WITH ALLOW_CONNECTIONS false`);
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE datname = $1 AND usename IN ('kantora_app', 'kantora_auth')`,
      [DB],
    );
    try {
      await expect
        .poll(async () => (await page.request.get('/health')).status(), { timeout: 20_000 })
        .toBe(503);
      expect((await page.request.get('/health/live')).status()).toBe(200);
      const down = await page.goto('/');
      expect(down?.status()).toBe(500);
      await expect(
        page.getByRole('heading', { name: 'Страницата не можа да се отвори' }),
      ).toBeVisible();
      await look(page, 'database-down', cookieTheme);
    } finally {
      await admin.query(`ALTER DATABASE ${DB} WITH ALLOW_CONNECTIONS true`);
    }
    await expect
      .poll(async () => (await page.request.get('/health')).status(), { timeout: 20_000 })
      .toBe(200);
    await page.goto('/companies');
    await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();

    // --- Signing in, with a wrong password first.
    await context.clearCookies();
    await page.goto('/login');
    await page.getByLabel('Имейл').fill(owner.email);
    await page.getByLabel('Парола').fill(`Wrong-${EGN}`);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert').first()).toBeVisible();
    await signIn(page, owner);
    await expect(page.locator('header')).toContainText('Кантора Дневник');

    // --- What the role does not have is refused, and the log says so without saying who.
    // Only here, in the database of this test: an office must keep an owner.
    const as = async (role: string) => {
      await db.query('SET session_replication_role = replica');
      await db.query(
        `UPDATE app.office_membership SET role = $1::app.office_role
         WHERE user_id = (SELECT id FROM auth."user" WHERE email = $2)`,
        [role, owner.email],
      );
      await db.query('SET session_replication_role = origin');
    };
    await as('payroll');
    await page.goto('/audit');
    await expect(page.getByText('Одитният журнал е за собственика на кантората')).toBeVisible();
    await as('owner');
    expect(lines().find((l) => l.event === 'access.refused')).toMatchObject({
      level: 'warn',
      permission: 'audit.view',
      role: 'payroll',
    });

    // --- The log.
    const entry = lines().find((l) => l.event === 'request.error' && l.requestId === requestId);
    expect(entry).toMatchObject({ code: '22000', digest: code, method: 'GET', kind: 'render' });
    expect(entry?.route).toBe('/payroll/employees/[id]');
    expect(entry?.at).toBeTruthy();
    const action = lines().find((l) => l.event === 'request.error' && l.kind === 'action');
    expect(action).toMatchObject({ code: '22000', method: 'POST', digest: actionCode });
    const request = lines().find((l) => l.event === 'request' && l.requestId === requestId);
    expect(request).toMatchObject({ method: 'GET' });
    expect(typeof request?.ms).toBe('number');
    expect(lines().some((l) => l.event === 'health.failed')).toBe(true);
    // Nothing is written past the filter: every line after the start is ours.
    const first = raw().indexOf('{"at"');
    const strange = raw()
      .slice(first)
      .split('\n')
      .filter((l) => l && !l.startsWith('{"at"'));
    expect(strange).toEqual([]);

    const secrets = {
      EGN,
      EGN2,
      IBAN,
      WAGE,
      wage: '7391',
      name: 'Калинка',
      family: 'Лозева',
      address: 'Измислен',
      company: 'Тайна',
      office: 'Дневник',
      email: owner.email,
      user: owner.name,
      password: owner.password,
      totp: owner.secret,
      inviteToken,
    };
    // Four digits of the wage can be part of a random id or of an error code.
    const text = raw()
      .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<id>')
      .replace(/"digest":"\d+"/g, '')
      .replace(/:\d+:\d+/g, '');
    const found = Object.entries(secrets)
      .filter(([, v]) => text.includes(v) || text.includes(encodeURIComponent(v)))
      .map(([k]) => k);
    expect(found).toEqual([]);
  } finally {
    await db.end();
    await admin.end();
  }
});
