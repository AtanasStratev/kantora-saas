/**
 * ГФО и данни за ГОД (ADR-0040): accounts on the lines of the НСИ forms, the opposite
 * balance of a position on its reverse line, the comparative year converted from leva, the
 * reconciliation with the trial balance (PROMPT.md 3.5), thousands, the abbreviated forms,
 * the statements before and after the year-end close, rights and isolation. Names and
 * numbers are fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  copyFsMapping,
  financialStatements,
  fsMappingState,
  importPriorStatements,
  removePriorStatements,
  setCompanyFramework,
  setCompanySizeCategory,
  setFsMapping,
  type FsState,
} from './financial-statements';
import { trialBalance } from './reports';
import { withTenant, withUser, type TenantContext } from './tenant';
import { closeYear, openNextYear, undoYearClose } from './year-end';
import { startCompanyIn } from './test-year';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
let other: Ctx;
const acc: Record<string, string> = {};
const cps: string[] = [];
const CODES = ['101', '123', '401', '411', '453', '501', '602', '691', '702'];

async function newUser(): Promise<string> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  return userId;
}

async function years(ctx: Ctx) {
  await withTenant(app, ctx, async (c) => {
    for (;;) {
      const y = (
        await c.query<{ min: number; max: number }>(
          'SELECT min(year) AS min, max(year) AS max FROM app.fiscal_year',
        )
      ).rows[0]!;
      if (y.min > 2025) await c.query('SELECT app.add_fiscal_year($1)', [y.min - 1]);
      else if (y.max < 2026) await c.query('SELECT app.add_fiscal_year($1)', [y.max + 1]);
      else break;
    }
  });
}

async function company(userId: string, officeId: string, name: string): Promise<Ctx> {
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company($1) AS id`, [name])).rows[0]!.id,
  );
  await startCompanyIn(admin, companyId, 2026);
  const ctx = { userId, officeId, companyId };
  await years(ctx);
  return ctx;
}

async function member(role: string): Promise<Ctx> {
  const userId = await newUser();
  const token = randomBytes(16).toString('hex');
  await withTenant(app, owner, (c) =>
    c.query(
      'INSERT INTO app.invitation (office_id, email, role, token_hash, invited_by) VALUES ($1, $2, $3, $4, $5)',
      [
        owner.officeId,
        `${userId}@test.local`,
        role,
        createHash('sha256').update(token).digest(),
        owner.userId,
      ],
    ),
  );
  await withUser(app, userId, (c) => c.query('SELECT app.accept_invitation($1)', [token]));
  await withTenant(app, owner, (c) =>
    c.query('INSERT INTO app.company_access VALUES ($1, $2, $3)', [
      owner.officeId,
      userId,
      owner.companyId,
    ]),
  );
  return { userId, officeId: owner.officeId, companyId: owner.companyId };
}

async function period(ctx: Ctx, year: number, month: number): Promise<string> {
  return withTenant(
    app,
    ctx,
    async (c) =>
      (
        await c.query<{ id: string }>(
          `SELECT p.id FROM app.period p JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id
           WHERE fy.year = $1 AND p.month = $2`,
          [year, month],
        )
      ).rows[0]!.id,
  );
}

/** Posts an entry of lines [code, side, amount, counterparty?] on a date. */
async function post(
  date: string,
  lines: [string, 'D' | 'C', string, (string | undefined)?][],
  ctx: Ctx = owner,
  ids: Record<string, string> = acc,
) {
  await withTenant(app, ctx, async (c) => {
    const p = (
      await c.query<{ id: string }>(
        'SELECT id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
        [date],
      )
    ).rows[0]!.id;
    const e = (
      await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, $4, 'Тест', $5) RETURNING id`,
        [ctx.officeId, ctx.companyId, p, date, ctx.userId],
      )
    ).rows[0]!.id;
    let n = 0;
    for (const [code, side, amount, cp] of lines) {
      await c.query(
        `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount, counterparty_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [ctx.officeId, ctx.companyId, e, ++n, ids[code], side, amount, cp ?? null],
      );
    }
    await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [e]);
  });
}

const row = (st: FsState | null, statement: 'balance' | 'income', code: string) =>
  st?.[statement].find((r) => r.code === code);
const cur = (st: FsState | null, statement: 'balance' | 'income', code: string) =>
  row(st, statement, code)?.current;
const prev = (st: FsState | null, statement: 'balance' | 'income', code: string) =>
  row(st, statement, code)?.previous;

let dec: string;

beforeAll(async () => {
  const userId = await newUser();
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('ГФО') AS id`)).rows[0]!.id,
  );
  owner = await company(userId, officeId, 'Отчети ООД');
  other = await company(userId, officeId, 'Втора ООД');
  await withTenant(app, owner, async (c) => {
    for (const code of CODES) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name, closes_at_year_end)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [
            owner.officeId,
            owner.companyId,
            code,
            `Сметка ${code}`,
            ['602', '691', '702'].includes(code),
          ],
        )
      ).rows[0]!.id;
    }
    for (const name of ['Клиент А', 'Клиент Б']) {
      cps.push(
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.counterparty (office_id, company_id, name) VALUES ($1, $2, $3) RETURNING id`,
            [owner.officeId, owner.companyId, name],
          )
        ).rows[0]!.id,
      );
    }
  });
  await withTenant(app, other, async (c) => {
    for (const code of ['411', '501', '702', '999']) {
      await c.query(
        `INSERT INTO app.account (office_id, company_id, code, name, closes_at_year_end)
         VALUES ($1, $2, $3, $4, $5)`,
        [other.officeId, other.companyId, code, `Сметка ${code}`, code === '702'],
      );
    }
  });
  // 2025, in leva: capital 2000 €, a sale of 1000 €, a service of 500 €.
  await post('2025-01-10', [
    ['501', 'D', '3911.66'],
    ['101', 'C', '3911.66'],
  ]);
  await post('2025-04-10', [
    ['411', 'D', '1955.83', cps[0]],
    ['702', 'C', '1955.83'],
  ]);
  await post('2025-06-10', [
    ['602', 'D', '977.92'],
    ['401', 'C', '977.92'],
  ]);
  // 2026, in euro.
  await post('2026-01-02', [
    ['501', 'D', '2000.00'],
    ['101', 'C', '2000.00'],
  ]);
  await post('2026-03-10', [
    ['411', 'D', '1200.00', cps[0]],
    ['702', 'C', '1200.00'],
  ]);
  await post('2026-05-20', [
    ['501', 'D', '300.00'],
    ['411', 'C', '300.00', cps[1]], // Клиент Б paid in advance
  ]);
  await post('2026-07-15', [
    ['602', 'D', '500.00'],
    ['401', 'C', '500.00'],
  ]);
  await post('2026-12-31', [
    ['691', 'D', '70.00'],
    ['453', 'C', '70.00'],
  ]);
  dec = await period(owner, 2026, 12);
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('financial statements (ADR-0040)', () => {
  it('lists the accounts without a line and refuses lines that are not articles', async () => {
    const st = await financialStatements(app, owner, dec);
    expect(st?.templates?.balance.code).toBe('nsi-2025-balance');
    expect(st?.form).toBe('full');
    expect(st?.previous).toEqual({ year: 2025, converted: true, source: 'ledger', filed: null });
    expect(new Set(st?.checks.unmapped.map((u) => u.code))).toEqual(
      new Set(['101', '401', '411', '453', '501', '602', '691', '702']),
    );
    expect(
      await setFsMapping(app, owner, dec, {
        statement: 'balance',
        prefixes: ['501'],
        line: '03400',
      }),
    ).toEqual({
      ok: false,
      error: 'Ред 03400 е сбор или заглавие: сметките се съпоставят само със статии.',
    });
    expect(
      await setFsMapping(app, owner, dec, {
        statement: 'balance',
        prefixes: ['411'],
        line: '03210',
        reverse: '03240',
      }),
    ).toEqual({
      ok: false,
      error: 'Редът при обратно салдо трябва да е статия от другата страна.',
    });
    // "6" for the balance finds nothing: 602 is closed at the year end.
    expect(
      await setFsMapping(app, owner, dec, { statement: 'balance', prefixes: ['6'], line: '03240' }),
    ).toEqual({
      ok: false,
      error: 'Няма такива балансови сметки.',
    });
  });

  it('maps the accounts and reconciles both years with the trial balance', async () => {
    const map = async (
      statement: 'balance' | 'income',
      prefix: string,
      line: string,
      reverse: string | null = null,
    ) =>
      expect(
        (await setFsMapping(app, owner, dec, { statement, prefixes: [prefix], line, reverse })).ok,
      ).toBe(true);
    await map('balance', '501', '03413');
    await map('balance', '101', '05120');
    await map('balance', '123', '05510', '03240');
    await map('balance', '411', '03210', '07301');
    await map('balance', '401', '07401', '03240');
    await map('balance', '45', '07831', '03240');
    await map('income', '602', '10220');
    await map('income', '691', '14200');
    await map('income', '702', '15130');

    const st = await financialStatements(app, owner, dec);
    expect(st?.checks.unmapped).toEqual([]);
    expect(st?.checks.unequal).toEqual([]);
    // Assets: cash 2300, Клиент А 1200; Клиент Б's advance is a liability.
    expect(cur(st, 'balance', '03413')).toBe('2300.00');
    expect(cur(st, 'balance', '03210')).toBe('1200.00');
    expect(cur(st, 'balance', '07301')).toBe('300.00');
    expect(cur(st, 'balance', '07300')).toBe('300.00');
    expect(cur(st, 'balance', '07001')).toBe('870.00');
    expect(cur(st, 'balance', '04500')).toBe('3500.00');
    expect(cur(st, 'balance', '05600')).toBe('630.00');
    expect(cur(st, 'balance', '08500')).toBe('3500.00');
    expect(cur(st, 'income', '14100')).toBe('700.00');
    expect(cur(st, 'income', '14400')).toBe('630.00');
    expect(cur(st, 'income', '19200')).toBe('0.00');
    expect(st?.checks.statementResult).toBe('630.00');
    expect(st?.checks.ledgerResult).toBe('630.00');
    // 2025 in euro, article by article: 3911.66 лв. = 2000.00 €, 977.92 лв. = 500.00 €.
    expect(prev(st, 'balance', '03413')).toBe('2000.00');
    expect(prev(st, 'balance', '07401')).toBe('500.00');
    expect(prev(st, 'balance', '05600')).toBe('500.00');
    expect(prev(st, 'balance', '04500')).toBe('3000.00');
    expect(prev(st, 'balance', '08500')).toBe('3000.00');

    // PROMPT.md 3.5: the balance sheet reconciles with the trial balance.
    const tb = await trialBalance(app, owner, dec, 1, 12);
    const net = (pl: boolean) =>
      tb.rows
        .filter((r) => ['602', '691', '702'].includes(r.code) === pl)
        .reduce((s, r) => s.plus(r.cd).minus(r.cc), new Decimal(0));
    const assets = new Decimal(cur(st, 'balance', '04500')!);
    const liabilitiesWithoutResult = new Decimal(cur(st, 'balance', '08500')!).minus(
      cur(st, 'balance', '05600')!,
    );
    expect(assets.minus(liabilitiesWithoutResult).toFixed(2)).toBe(net(false).toFixed(2));
    expect(net(true).negated().toFixed(2)).toBe(st?.checks.statementResult);
  });

  it('shows thousands and the abbreviated forms', async () => {
    const k = await financialStatements(app, owner, dec, { unit: 'thousands' });
    expect(cur(k, 'balance', '04500')).toBe('3');
    expect(cur(k, 'balance', '08500')).toBe('3');
    expect(prev(k, 'balance', '04500')).toBe('3');

    expect(await setCompanySizeCategory(app, owner, 'micro')).toEqual({ ok: true });
    const micro = await financialStatements(app, owner, dec);
    expect(micro?.form).toBe('micro');
    expect(micro?.balance.filter((r) => r.kind !== 'heading').map((r) => r.code)).toEqual([
      '01000',
      '02000',
      '03000',
      '04000',
      '04500',
      '05000',
      '06000',
      '07000',
      '08000',
      '08500',
    ]);
    expect(row(micro, 'balance', '05000')?.label).toBe('А. Собствен капитал');
    expect(micro?.income.map((r) => [r.code, r.current])).toEqual([
      ['M1', '1200.00'],
      ['M2', '0.00'],
      ['M3', '500.00'],
      ['M4', '0.00'],
      ['M5', '0.00'],
      ['M6', '0.00'],
      ['M7', '70.00'],
      ['M8', '630.00'],
    ]);
    const small = await financialStatements(app, owner, dec, { form: 'small' });
    expect(cur(small, 'income', 'S1001')).toBe('700.00');
    expect(row(small, 'balance', '03200')?.label).toBe('II. Вземания');
    expect(cur(small, 'balance', 'S0320')).toBe('0.00');
    expect(await setCompanySizeCategory(app, owner, null)).toEqual({ ok: true });
  });

  it('gives the same statements after the year-end close', async () => {
    const before = await financialStatements(app, owner, dec);
    const closed = await closeYear(app, owner, dec, acc['123']!);
    expect(closed.ok).toBe(true);
    const after = await financialStatements(app, owner, dec);
    expect(after?.checks.closed).toBe(true);
    expect(after?.balance).toEqual(before?.balance);
    expect(after?.income).toEqual(before?.income);
    expect((await undoYearClose(app, owner, dec)).ok).toBe(true);
  });

  it('copies the mapping to another company by account number, without overwriting', async () => {
    const otherDec = await period(other, 2026, 12);
    await withTenant(app, other, async (c) => {
      const id = (await c.query<{ id: string }>(`SELECT id FROM app.account WHERE code = '501'`))
        .rows[0]!.id;
      await c.query(
        `INSERT INTO app.fs_mapping (office_id, company_id, template_code, account_id, line_code)
         VALUES ($1, $2, 'nsi-2025-balance', $3, '03411')`,
        [other.officeId, other.companyId, id],
      );
    });
    expect(await copyFsMapping(app, owner, other)).toEqual({ ok: true, copied: 2 }); // 411, 702
    const m = await fsMappingState(app, other, otherDec);
    const line = (code: string) => m?.accounts.find((a) => a.code === code);
    expect(line('501')?.line).toBe('03411');
    expect([line('411')?.line, line('411')?.reverse]).toEqual(['03210', '07301']);
    expect(line('702')?.line).toBe('15130');
    expect(line('999')).toBeUndefined();
  });

  it('lets only the owner and the chief accountant change the mapping', async () => {
    const accountant = await member('accountant');
    expect(
      await setFsMapping(app, accountant, dec, {
        statement: 'balance',
        prefixes: ['501'],
        line: '03411',
      }),
    ).toEqual({ ok: false, error: 'Нямате право да променяте съпоставянето за ГФО.' });
    expect(await setCompanyFramework(app, accountant, 'ifrs')).toEqual({
      ok: false,
      error: 'Нямате право да променяте данните на фирмата.',
    });
    expect(await setCompanySizeCategory(app, accountant, 'small')).toEqual({
      ok: false,
      error: 'Нямате право да променяте данните на фирмата.',
    });
    const readOnly = await member('read_only');
    expect(cur(await financialStatements(app, readOnly, dec), 'balance', '04500')).toBe('3500.00');
  });

  it('keeps the mapping inside the company and the forms read-only', async () => {
    const stranger = await newUser();
    const office = await withUser(
      app,
      stranger,
      async (c) =>
        (await c.query<{ id: string }>(`SELECT app.register_office('Друга') AS id`)).rows[0]!.id,
    );
    const outsider = await company(stranger, office, 'Чужда ООД');
    const n = await withTenant(
      app,
      outsider,
      async (c) =>
        (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM app.fs_mapping')).rows[0]!.n,
    );
    expect(n).toBe(0);
    // Somebody else's company through a forged context: no company, no statements.
    expect(
      await financialStatements(app, { ...outsider, companyId: owner.companyId }, dec),
    ).toBeNull();
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`UPDATE app.fs_line SET label = 'x' WHERE code = '04500'`),
      ),
    ).rejects.toThrow(/permission denied/);
    // Everybody reads the forms.
    const lines = await withTenant(
      app,
      outsider,
      async (c) =>
        (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM app.fs_line')).rows[0]!.n,
    );
    expect(lines).toBeGreaterThan(200);
  });

  it('IFRS: the МСС 1 statements until 2026, the НСИ forms beside them, none by МСС 1 for 2027', async () => {
    const ifrs = await company(owner.userId, owner.officeId, 'МСФО АД');
    const ids: Record<string, string> = {};
    await withTenant(app, ifrs, async (c) => {
      for (const code of CODES) {
        ids[code] = (
          await c.query<{ id: string }>(
            `INSERT INTO app.account (office_id, company_id, code, name, closes_at_year_end)
             VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [
              ifrs.officeId,
              ifrs.companyId,
              code,
              `Сметка ${code}`,
              ['602', '691', '702'].includes(code),
            ],
          )
        ).rows[0]!.id;
      }
    });
    expect(await setCompanyFramework(app, ifrs, 'ifrs')).toEqual({ ok: true });
    const p = (d: string, l: [string, 'D' | 'C', string][]) => post(d, l, ifrs, ids);
    await p('2026-01-02', [
      ['501', 'D', '2000.00'],
      ['101', 'C', '2000.00'],
    ]);
    await p('2026-03-10', [
      ['411', 'D', '1200.00'],
      ['702', 'C', '1200.00'],
    ]);
    await p('2026-07-15', [
      ['602', 'D', '500.00'],
      ['401', 'C', '500.00'],
    ]);
    await p('2026-12-31', [
      ['691', 'D', '70.00'],
      ['453', 'C', '70.00'],
    ]);
    const dec26 = await period(ifrs, 2026, 12);
    const map = async (
      statement: 'balance' | 'income',
      prefix: string,
      line: string,
      reverse: string | null = null,
    ) =>
      expect(
        (
          await setFsMapping(app, ifrs, dec26, {
            statement,
            prefixes: [prefix],
            line,
            reverse,
            set: 'ifrs',
          })
        ).ok,
      ).toBe(true);
    await map('balance', '501', 'A16');
    await map('balance', '101', 'E01');
    await map('balance', '411', 'A13', 'L11');
    await map('balance', '401', 'L11', 'A13');
    await map('balance', '453', 'L13', 'A14');
    await map('income', '602', 'X03');
    await map('income', '691', 'P20');
    await map('income', '702', 'R01');

    const st = await financialStatements(app, ifrs, dec26);
    expect(st?.set).toBe('ifrs');
    expect(st?.sets).toEqual(['ifrs', 'nas']);
    expect(st?.form).toBe('full');
    expect(st?.templates?.balance.reviewNote).toMatch(/чака проверка от експерт/);
    expect(st?.checks.unmapped).toEqual([]);
    expect(st?.checks.unequal).toEqual([]);
    expect(cur(st, 'balance', 'A30')).toBe('3200.00');
    expect(cur(st, 'balance', 'E05')).toBe('630.00');
    expect(cur(st, 'balance', 'L30')).toBe('3200.00');
    expect(cur(st, 'income', 'P10')).toBe('700.00');
    expect(cur(st, 'income', 'P30')).toBe('630.00');
    expect(st?.checks.statementResult).toBe('630.00');
    expect(st?.checks.ledgerResult).toBe('630.00');

    // The НСИ forms for the same company: their own mapping, nothing mapped yet.
    const nsi = await financialStatements(app, ifrs, dec26, { set: 'nas' });
    expect(nsi?.templates?.balance.code).toBe('nsi-2025-balance');
    expect(nsi?.checks.unmapped.length).toBe(8);
    // A company under НСС cannot ask for the IFRS statements.
    expect((await financialStatements(app, owner, dec, { set: 'ifrs' }))?.set).toBe('nas');

    // 2027: МСФО 18 replaces МСС 1 (Регламент (ЕС) 2026/338); the НСИ form still applies.
    const opened = await openNextYear(app, ifrs, dec26);
    expect(opened.ok).toBe(true);
    const dec27 = await period(ifrs, 2027, 12);
    expect((await financialStatements(app, ifrs, dec27))?.templates).toBeNull();
    expect(
      (await financialStatements(app, ifrs, dec27, { set: 'nas' }))?.templates?.balance.code,
    ).toBe('nsi-2025-balance');
  });

  it('the filed statements of 2025 as the comparative year of a company new in the system', async () => {
    const fresh = await company(owner.userId, owner.officeId, 'Нова ЕООД');
    const dec26 = await period(fresh, 2026, 12);
    const t = (value: string) => ({ type: 'text' as const, value });
    const n = (value: string) => ({ type: 'number' as const, value });
    const sheet = (rows: [string, string][]) => [
      {
        name: 'ГФО 2025',
        rows: [
          [t('Статия'), t('Код на реда'), t('2025 г.')],
          ...rows.map(([code, amount]) => [t('ред'), t(code), n(amount)]),
        ],
      },
    ];
    // Only the balance: refused, nothing stored.
    const half = await importPriorStatements(app, fresh, dec26, {
      sheets: sheet([['03413', '4']]),
      unit: 'thousands',
      fileName: 'gfo-2025.xlsx',
    });
    expect(half).toEqual({
      ok: false,
      error: 'Файлът не е внесен.',
      issues: ['Във файла няма статии от отчета за приходите и разходите (код на реда и сума).'],
    });
    // In thousands of leva, as filed; one total of the file differs from its articles.
    const r = await importPriorStatements(app, fresh, dec26, {
      sheets: sheet([
        ['03413', '4'],
        ['05120', '3'],
        ['15130', '2'],
        ['10220', '1'],
        ['04500', '4'],
        ['08500', '5'],
      ]),
      unit: 'thousands',
      fileName: 'gfo-2025.xlsx',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.year).toBe(2025);
    expect(r.items).toBe(4);
    expect(r.differences.map((d) => [d.code, d.file, d.computed])).toEqual([
      ['08500', '5.00', '4.00'],
    ]);

    // Converted to euro article by article (ЗВЕРБ, чл. 12–13); totals from the articles.
    const st = await financialStatements(app, fresh, dec26);
    expect(st?.previous).toEqual({
      year: 2025,
      converted: true,
      source: 'filed',
      filed: {
        fileName: 'gfo-2025.xlsx',
        unit: 'thousands',
        createdAt: expect.any(String),
        ledgerToo: false,
      },
    });
    expect(prev(st, 'balance', '03413')).toBe('2045.17');
    expect(prev(st, 'balance', '05120')).toBe('1533.88');
    expect(prev(st, 'income', '15130')).toBe('1022.58');
    expect(prev(st, 'income', '10220')).toBe('511.29');
    expect(prev(st, 'balance', '05600')).toBe('511.29');
    expect(prev(st, 'balance', '04500')).toBe('2045.17');
    expect(prev(st, 'balance', '08500')).toBe('2045.17');
    expect(st?.checks.unequal).toEqual([]);
    const k = await financialStatements(app, fresh, dec26, { unit: 'thousands' });
    expect(prev(k, 'balance', '04500')).toBe('2');

    // Another import replaces it; removing it gives the ledger back (empty 2025).
    expect(
      (
        await importPriorStatements(app, fresh, dec26, {
          sheets: sheet([
            ['03413', '5000'],
            ['05120', '5000'],
            ['15130', '0'],
            ['10220', '0'],
          ]),
          unit: 'units',
          fileName: 'gfo-2025-v2.xlsx',
        })
      ).ok,
    ).toBe(true);
    expect(prev(await financialStatements(app, fresh, dec26), 'balance', '03413')).toBe('2556.46');
    expect(await removePriorStatements(app, fresh, dec26)).toEqual({ ok: true, removed: 1 });
    const back = await financialStatements(app, fresh, dec26);
    expect(back?.previous?.source).toBe('ledger');
    expect(prev(back, 'balance', '03413')).toBe('0.00');

    // Rights and isolation.
    const readOnly = await member('read_only');
    expect(
      await importPriorStatements(app, readOnly, dec, {
        sheets: sheet([
          ['03413', '1'],
          ['15130', '1'],
        ]),
        unit: 'units',
        fileName: 'x.xlsx',
      }),
    ).toEqual({ ok: false, error: 'Нямате право да внасяте данни за отчетите.' });
    await importPriorStatements(app, fresh, dec26, {
      sheets: sheet([
        ['03413', '1'],
        ['15130', '1'],
      ]),
      unit: 'units',
      fileName: 'x.xlsx',
    });
    const seen = async (ctx: Ctx) =>
      withTenant(app, ctx, async (c) => (await c.query('SELECT 1 FROM app.fs_prior')).rowCount);
    expect(await seen(fresh)).toBe(1);
    expect(await seen(owner)).toBe(0);
  });
});
