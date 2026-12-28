import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import pg from 'pg';
import AxeBuilder from '@axe-core/playwright';
import { signIn, type TestUser } from '../e2e/helpers';

if (existsSync('.env')) process.loadEnvFile('.env');

/**
 * Measures the production build with 300 companies and 1 000 000 entries (ADR-0070), in the
 * biggest company. Prints a table; the limits of docs/PRD.md 5 are asserted at the end.
 */
const PAGES = [
  '/',
  '/companies',
  '/accounts',
  '/counterparties',
  '/journal',
  '/journal/new',
  '/vat',
  '/vat/new',
  '/vat/ledger',
  '/vat/ledger?book=purchases',
  '/vat/return',
  '/vat/reconciliation',
  '/vat/vies',
  '/bank',
  '/cash',
  '/stock',
  '/assets',
  '/saft',
  '/accounts/saft',
  '/audit',
  '/data',
  '/team',
  '/reports/trial-balance',
  '/reports/trial-balance?from=1&to=12',
  '/reports/general-ledger',
  '/reports/general-ledger?from=1&to=12',
  '/reports/register',
  '/reports/register?from=1&to=12',
  '/reports/analytic',
  '/journal/revaluation',
  '/year-end',
  '/year-end/statements',
  '/year-end/tax',
];
const COMMON = ['/', '/journal', '/reports/trial-balance', '/journal/new', '/vat', '/accounts'];

type Row = { what: string; ms: number; worst: number; kb: number; status: number };
const rows: Row[] = [];
const quantile = (v: number[], q: number) =>
  [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.ceil(q * v.length) - 1)] ?? NaN;

async function time(request: APIRequestContext, url: string, times: number): Promise<Row> {
  const ms: number[] = [];
  let kb = 0;
  let status = 0;
  for (let i = 0; i < times; i++) {
    const t = performance.now();
    const r = await request.get(url, { timeout: 280_000 });
    kb = Math.round((await r.body()).length / 1024);
    ms.push(Math.round(performance.now() - t));
    status = r.status();
    await r.dispose();
  }
  const row = { what: url, ms: quantile(ms, 0.5), worst: Math.max(...ms), kb, status };
  rows.push(row);
  return row;
}

/** Posts `times` entries with the keyboard; the time is from Ctrl+Enter to the message. */
async function post(page: Page, times: number): Promise<number[]> {
  const ms: number[] = [];
  await page.goto('/journal/new');
  for (let i = 0; i < times; i++) {
    const cells = page.getByRole('combobox', { name: /, сметка/i });
    for (const [n, code] of ['602', '503'].entries()) {
      await cells.nth(n).click();
      await page.keyboard.type(code);
      await expect(page.getByRole('option').first()).toBeVisible();
      await page.keyboard.press('Enter');
      if (n === 1) await page.keyboard.press('Enter');
      await page.keyboard.type(`${i + 1},17`);
      await page.keyboard.press('Enter');
    }
    const t = performance.now();
    const answer = page.waitForResponse((r) => r.request().method() === 'POST');
    await page.keyboard.press('Control+Enter');
    await answer;
    ms.push(Math.round(performance.now() - t));
    await expect(page.getByText(/Статия № .* е осчетоводена/)).toBeVisible();
    await page.goto('/journal/new');
  }
  return ms;
}

/** An invented IBAN with valid check digits (ISO 13616). */
const IBAN = (() => {
  const bban = 'TEST99990000000070';
  const digits = `${bban}BG00`.replace(/[A-Z]/g, (x) => String(x.charCodeAt(0) - 55));
  return `BG${String(98n - (BigInt(digits) % 97n)).padStart(2, '0')}${bban}`;
})();

async function bankAccount(page: Page) {
  await page.goto('/bank');
  const row = page.getByRole('row', { name: /Разплащателна Тест банка/ });
  if ((await row.count()) > 0) return;
  await page.getByLabel('Наименование').fill('Разплащателна');
  await page.getByLabel('Банка', { exact: true }).fill('Тест банка');
  await page.getByLabel('IBAN').fill(IBAN);
  await page
    .getByLabel('Сметка от сметкоплана')
    .selectOption({ label: '503 Разплащателна сметка' });
  await page.getByLabel('Наименование').press('Enter');
  await expect(row).toBeVisible();
}

/** Signs in as the owner, in November of the biggest company. */
async function open(page: Page, context: BrowserContext) {
  const url = new URL(process.env.DATABASE_URL ?? '');
  url.pathname = '/kantora_load';
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  const big = (
    await db.query<{ id: string; period: string; account: string }>(
      `SELECT c.id, p.id AS period, a.id AS account FROM app.company c
         JOIN app.period p ON p.company_id = c.id AND p.month = 11
         JOIN app.account a ON a.company_id = c.id AND a.code = '411'
        WHERE c.name = 'Голяма Търговия АД'`,
    )
  ).rows[0];
  await db.end();
  if (!big) throw new Error('Load the data first (scripts/load-data.mjs).');
  await signIn(
    page,
    JSON.parse(readFileSync('test-results-prod/load-owner.json', 'utf8')) as TestUser,
  );
  await expect(page.locator('header')).toContainText('Кантора Товар');
  await context.addCookies(
    [
      ['kantora-company', big.id],
      ['kantora-period', big.period],
    ].map(([name = '', value = '']) => ({ name, value, url: 'http://localhost:3100' })),
  );
  return big;
}

test('measure', async ({ page, context }) => {
  test.setTimeout(1_500_000);
  const big = await open(page, context);
  const only = process.env.LOAD_ONLY?.split(',');
  const wanted = (part: string) => !only || only.includes(part);
  const print = () => {
    writeFileSync('test-results-prod/load-results.json', JSON.stringify(rows, null, 1));
    console.log(
      rows
        .map(
          (r) =>
            `${String(r.ms).padStart(7)} ${String(r.worst).padStart(7)} ms ${String(r.kb).padStart(7)} KB ${r.status} ${r.what}`,
        )
        .join('\n'),
    );
  };
  try {
    if (wanted('pages')) {
      for (const p of [
        ...PAGES,
        `/reports/account/${big.account}`,
        `/reports/account/${big.account}?from=1&to=12`,
        // The oldest records of the log, and a search that finds nothing.
        `/audit?company=${big.id}`,
        '/audit?action=DELETE',
        `/audit?company=${big.id}&action=DELETE`,
      ]) {
        await time(page.request, p, 3);
      }
    }
    if (wanted('post')) {
      const alone = await post(page, 40);
      rows.push({
        what: 'запис на статия, p95',
        ms: quantile(alone, 0.95),
        worst: Math.max(...alone),
        kb: 0,
        status: 0,
      });
      // 30 people who open a page every 2 to 8 seconds, then 10 who never pause.
      for (const [who, people, pause] of [
        ['30 души', 30, (n: number) => 2000 + ((n * 7919) % 6000)],
        ['10 без пауза', 10, () => 0],
      ] as const) {
        let stop = false;
        const seen: number[] = [];
        const crowd = Array.from({ length: people }, async (_, i) => {
          // They do not all begin at the same moment.
          await new Promise((resolve) => setTimeout(resolve, pause(i)));
          for (let n = i; !stop; n++) {
            const t = performance.now();
            await (await page.request.get(COMMON[n % COMMON.length] ?? '/')).dispose();
            seen.push(Math.round(performance.now() - t));
            for (let left = pause(n * people + i); left > 0 && !stop; left -= 100) {
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
          }
        });
        await new Promise((resolve) => setTimeout(resolve, pause(0) + 3000));
        const busy = await post(page, 40);
        stop = true;
        await Promise.all(crowd);
        for (const [what, ms] of [
          ['запис на статия', busy],
          ['страница', seen],
        ] as const) {
          rows.push({
            what: `${what} при ${who} (${ms.length}), p95`,
            ms: quantile(ms, 0.95),
            worst: Math.max(...ms),
            kb: 0,
            status: 0,
          });
        }
      }
    }
    if (wanted('files')) {
      await bankAccount(page); // the SAF-T file wants one
      for (const f of [
        '/export/trial-balance?format=xlsx&from=1&to=12',
        '/export/general-ledger?format=xlsx&from=1&to=12',
        '/export/register?format=xlsx&from=1&to=12',
        '/export/register?format=pdf&from=11&to=11',
        '/saft-export?year=2026&month=11',
      ]) {
        // How long the others wait while the server makes the file.
        let making = true;
        let wait = 0;
        const others = (async () => {
          while (making) {
            const t = performance.now();
            await (await page.request.get('/health/live')).dispose();
            wait = Math.max(wait, Math.round(performance.now() - t));
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        })();
        await time(page.request, f, 1);
        making = false;
        await others;
        rows.push({ what: `  другите чакат най-много`, ms: wait, worst: wait, kb: 0, status: 0 });
      }
    }
  } finally {
    print();
  }
  for (const r of rows) expect(r.status, r.what).toBeLessThan(400);
  // docs/PRD.md 5.
  const of = (what: string) => rows.find((r) => r.what === what)?.ms ?? 0;
  expect(of('/reports/trial-balance?from=1&to=12')).toBeLessThan(2000);
  expect(of('запис на статия, p95')).toBeLessThan(300);
  expect(of('запис на статия при 30 души (40), p95')).toBeLessThan(300);
});

test('every row of a long account card can be reached', async ({ page, context }) => {
  test.setTimeout(240_000);
  await open(page, context);
  await page.goto('/reports/trial-balance?from=1&to=12');
  await page.getByRole('link', { name: /^411/ }).click();
  const pages = page.getByRole('navigation', { name: 'Страници', exact: true });
  await expect(pages).toContainText(/^Първа← Предишна1–500 от/);
  await pages.getByRole('link', { name: 'Следваща →' }).focus();
  await page.keyboard.press('Enter');
  await expect(pages).toContainText('501–1000 от');
  await pages.getByRole('link', { name: 'Последна' }).click();
  await expect(pages.getByRole('link', { name: 'Следваща →' })).toHaveCount(0);
  const card = page.url();
  // The balance after the last movement is the closing balance of the account.
  const last = await page.locator('tbody tr').last().locator('td').last().textContent();
  await expect(page.getByText(/крайно салдо:/)).toContainText(`крайно салдо: ${last}`);

  // The long tables in the three themes, with the same check of accessibility as the e2e tests.
  for (let i = 0; i < 4; i++) {
    const theme = await page.locator('html').getAttribute('data-theme');
    for (const [name, url] of Object.entries({
      card,
      journal: '/journal',
      'general-ledger': '/reports/general-ledger?from=1&to=12',
      'vat-ledger': '/vat/ledger',
    })) {
      await page.goto(url);
      await page.screenshot({ path: `test-results-prod/screens/load-${name}-${theme}.png` });
      const axe = await new AxeBuilder({ page })
        .include('main')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(axe.violations, `${name} ${theme}`).toEqual([]);
    }
    const saved = page.waitForResponse((r) => r.request().method() === 'POST');
    await page.locator('body').press('Alt+T');
    await saved;
  }
});
