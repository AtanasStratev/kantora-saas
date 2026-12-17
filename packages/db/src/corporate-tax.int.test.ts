/**
 * Корпоративен данък (ADR-0039): accounting result from the accounts closed at year end
 * (without the closing and the tax entries), manual adjustments, losses of earlier years
 * (opening ones in leva, converted), the tax entry, revocation in order, roles and
 * isolation. Names and amounts are fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addOpeningLoss,
  addTaxAdjustment,
  corporateTaxState,
  postCorporateTax,
  revokeCorporateTax,
} from './corporate-tax';
import { trialBalance } from './reports';
import { withTenant, withUser, type TenantContext } from './tenant';
import { closeYear, openNextYear, setClosingAccounts, yearEndState } from './year-end';
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
const acc: Record<string, string> = {};
async function company(name: string): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Данък') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company($1) AS id`, [name])).rows[0]!.id,
  );
  const ctx = { userId, officeId, companyId };
  // Books for 2025 (leva) and 2026 (euro), whatever year the company was created in.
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
  return ctx;
}

async function member(role: string): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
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
async function post(date: string, lines: [string, 'D' | 'C', string, (string | undefined)?][]) {
  await withTenant(app, owner, async (c) => {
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
        [owner.officeId, owner.companyId, p, date, owner.userId],
      )
    ).rows[0]!.id;
    let n = 0;
    for (const [code, side, amount, cp] of lines) {
      await c.query(
        `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount, counterparty_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [owner.officeId, owner.companyId, e, ++n, acc[code], side, amount, cp ?? null],
      );
    }
    await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [e]);
  });
}

let dec26: string;
let dec27: string;

beforeAll(async () => {
  owner = await company('Данък ООД');
  await withTenant(app, owner, async (c) => {
    for (const code of ['123', '453', '503', '602', '609', '691', '703']) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`],
        )
      ).rows[0]!.id;
    }
  });
  dec26 = await period(owner, 2026, 12);
  await openNextYear(app, owner, dec26);
  dec27 = await period(owner, 2027, 12);
  await setClosingAccounts(app, owner, { prefixes: ['6', '7'], closes: true });
  await post('2026-03-10', [
    ['503', 'D', '10000.00'],
    ['703', 'C', '10000.00'],
  ]);
  await post('2026-06-30', [
    ['602', 'D', '4000.00'],
    ['503', 'C', '4000.00'],
  ]);
  await post('2026-09-30', [
    ['609', 'D', '500.00'],
    ['503', 'C', '500.00'],
  ]);
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('corporate tax (ADR-0039)', () => {
  it('opening losses: a 2020 one is past its term in 2026, a 2021 one is deducted in euro', async () => {
    expect(
      await addOpeningLoss(app, owner, { year: 2020, amount: '500.00', usedBefore: '0', note: '' }),
    ).toMatchObject({ ok: true });
    expect(
      await addOpeningLoss(app, owner, {
        year: 2021,
        amount: '1200.00',
        usedBefore: '200.00',
        note: 'ГДД 2022',
      }),
    ).toMatchObject({ ok: true });
    expect(
      await addOpeningLoss(app, owner, { year: 2021, amount: '1.00', usedBefore: '0', note: '' }),
    ).toEqual({ ok: false, error: 'За тази година вече има загуба.' });
    expect(
      await addTaxAdjustment(app, owner, dec26, {
        direction: 'increase',
        difference: 'permanent',
        amount: '500.00',
        legalBasis: 'ЗКПО, чл. 26, т. 1',
        description: 'Разходи, които не са свързани с дейността',
      }),
    ).toMatchObject({ ok: true });

    const st = (await corporateTaxState(app, owner, dec26))!;
    expect([st.revenue, st.expense, st.accountingResult]).toEqual([
      '10000.00',
      '4500.00',
      '5500.00',
    ]);
    expect(st.params).toEqual({ ratePercent: '10', offsetPercent: '100', carryYears: 5 });
    // 1000 лв. left → 511,29 €.
    expect(st.losses.map((l) => [l.year, l.currency, l.remaining])).toEqual([
      [2020, 'BGN', '255.65'],
      [2021, 'BGN', '511.29'],
    ]);
    const c = st.calc!;
    expect(c.expired).toEqual([{ year: 2020, remaining: '255.65' }]);
    expect([c.beforeLoss, c.lossDeductedTotal, c.taxResult, c.tax]).toEqual([
      '6000.00',
      '511.29',
      '5488.71',
      '548.87',
    ]);
  });

  it('posts the tax; the accounting result does not change; the inputs are fixed', async () => {
    expect(
      await postCorporateTax(app, owner, dec26, {
        expenseAccountId: acc['691']!,
        payableAccountId: acc['453']!,
      }),
    ).toMatchObject({ ok: true, tax: '548.87', taxResult: '5488.71' });
    const tb = await trialBalance(app, owner, dec26, 1, 12);
    expect(tb.rows.find((r) => r.code === '453')?.cc).toBe('548.87');
    expect(tb.reconciled).toBe(true);
    const st = (await corporateTaxState(app, owner, dec26))!;
    expect(st.accountingResult).toBe('5500.00');
    expect(st.live).toMatchObject({ taxAmount: '548.87', stale: false });
    expect(
      await addTaxAdjustment(app, owner, dec26, {
        direction: 'decrease',
        difference: 'other',
        amount: '1.00',
        legalBasis: 'ЗКПО',
        description: '',
      }),
    ).toEqual({ ok: false, error: 'Данъчният резултат за годината е записан: първо го отменете.' });
    expect(
      await addOpeningLoss(app, owner, { year: 2023, amount: '1.00', usedBefore: '0', note: '' }),
    ).toEqual({
      ok: false,
      error: 'Има записан данъчен резултат след 2023 г.: първо го отменете.',
    });
    expect(
      await postCorporateTax(app, owner, dec26, {
        expenseAccountId: acc['691']!,
        payableAccountId: acc['453']!,
      }),
    ).toEqual({
      ok: false,
      error: 'Данъчният резултат за 2026 г. вече е записан: първо го отменете.',
    });
  });

  it('closing after the tax: profit after tax on 123; the tax result stays current', async () => {
    expect(await closeYear(app, owner, dec26, acc['123']!)).toMatchObject({
      ok: true,
      profit: '4951.13',
    });
    expect((await yearEndState(app, owner, dec26))?.close?.stale).toBe(false);
    const st = (await corporateTaxState(app, owner, dec26))!;
    expect([st.accountingResult, st.live?.stale]).toEqual(['5500.00', false]);
  });

  it('2027: the 2021 loss is used up; a loss year records no entry', async () => {
    await post('2027-05-05', [
      ['602', 'D', '300.00'],
      ['503', 'C', '300.00'],
    ]);
    const st = (await corporateTaxState(app, owner, dec27))!;
    expect(st.params).toEqual({ ratePercent: '10', offsetPercent: '70', carryYears: 10 });
    expect(st.losses.map((l) => [l.year, l.remaining])).toEqual([
      [2020, '255.65'],
      [2021, '0.00'],
    ]);
    expect([st.calc?.taxResult, st.calc?.tax, st.calc?.newLoss]).toEqual([
      '-300.00',
      '0.00',
      '300.00',
    ]);
    expect(
      await postCorporateTax(app, owner, dec27, {
        expenseAccountId: acc['691']!,
        payableAccountId: acc['453']!,
      }),
    ).toEqual({ ok: true, number: null, tax: '0.00', taxResult: '-300.00' });
  });

  it('revocation in order: 2027 first, then 2026 by storno', async () => {
    expect(await revokeCorporateTax(app, owner, dec26)).toEqual({
      ok: false,
      error: 'Има записан данъчен резултат за 2027 г.: първо отменете него.',
    });
    expect(await revokeCorporateTax(app, owner, dec27)).toEqual({ ok: true, number: null });
    const r = await revokeCorporateTax(app, owner, dec26);
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.number).toBeGreaterThan(0);
    expect((await corporateTaxState(app, owner, dec26))?.live).toBeNull();
    const tb = await trialBalance(app, owner, dec26, 1, 12);
    expect(tb.rows.find((x) => x.code === '453')?.cc ?? '0.00').toBe('0.00');
  });

  it('a locked December refuses the tax; read-only cannot add; another company sees nothing', async () => {
    await withTenant(app, owner, (c) =>
      c.query('UPDATE app.period SET locked_at = now(), locked_by = $2 WHERE id = $1', [
        dec26,
        owner.userId,
      ]),
    );
    expect(
      await postCorporateTax(app, owner, dec26, {
        expenseAccountId: acc['691']!,
        payableAccountId: acc['453']!,
      }),
    ).toEqual({ ok: false, error: 'Декември 2026 е заключен: данъкът не се записва.' });
    await withTenant(app, owner, (c) =>
      c.query('UPDATE app.period SET locked_at = NULL, locked_by = NULL WHERE id = $1', [dec26]),
    );
    const viewer = await member('read_only');
    expect(
      await addTaxAdjustment(app, viewer, dec26, {
        direction: 'increase',
        difference: 'other',
        amount: '1.00',
        legalBasis: 'ЗКПО',
        description: '',
      }),
    ).toEqual({ ok: false, error: 'Нямате право за това действие.' });
    const other = await company('Друга ООД');
    const seen = await withTenant(app, other, async (c) => ({
      returns: (await c.query('SELECT 1 FROM app.tax_return')).rowCount,
      adjustments: (await c.query('SELECT 1 FROM app.tax_adjustment')).rowCount,
      losses: (await c.query('SELECT 1 FROM app.tax_loss_opening')).rowCount,
    }));
    expect(seen).toEqual({ returns: 0, adjustments: 0, losses: 0 });
  });
});
