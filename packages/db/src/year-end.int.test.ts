/**
 * Годишно приключване (ADR-0038): the next year, marking the accounts, the closing entry
 * per position against the result account, its reconciliation with the trial balance, undo
 * by storno, and the roles. Names and numbers are fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { trialBalance } from './reports';
import { withTenant, withUser, type TenantContext } from './tenant';
import {
  closeYear,
  openNextYear,
  setClosingAccounts,
  undoYearClose,
  yearEndState,
} from './year-end';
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
      (await c.query<{ id: string }>(`SELECT app.register_office('Приключване') AS id`)).rows[0]!
        .id,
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

const cps: string[] = [];
let dec: string;

beforeAll(async () => {
  owner = await company('Приключване ООД');
  await withTenant(app, owner, async (c) => {
    for (const code of ['101', '123', '401', '602', '603', '702', '703']) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`, code === '702'],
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
  // Sales on 702 per customer, other revenue on 703, expenses on 602 and 603.
  await post('2026-03-10', [
    ['101', 'D', '6000.00'],
    ['702', 'C', '6000.00', cps[0]],
  ]);
  await post('2026-05-20', [
    ['101', 'D', '2500.50'],
    ['702', 'C', '2500.50', cps[1]],
  ]);
  await post('2026-06-30', [
    ['101', 'D', '99.99'],
    ['703', 'C', '99.99'],
  ]);
  await post('2026-07-15', [
    ['602', 'D', '3000.00'],
    ['401', 'C', '3000.00'],
  ]);
  await post('2026-11-30', [
    ['603', 'D', '1200.49'],
    ['101', 'C', '1200.49'],
  ]);
  dec = await period(owner, 2026, 12);
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('year-end closing (ADR-0038)', () => {
  it('opens the next year once', async () => {
    const st = await yearEndState(app, owner, dec);
    expect(st?.nextYear).toBe(2027);
    if (!st?.nextYearExists) {
      expect(await openNextYear(app, owner, dec)).toEqual({ ok: true, year: 2027 });
    }
    expect(await openNextYear(app, owner, dec)).toEqual({
      ok: false,
      error: '2027 г. вече е открита.',
    });
    expect(await period(owner, 2027, 12)).toBeTruthy();
  });

  it('refuses without marked accounts; marks by code prefix', async () => {
    expect(await closeYear(app, owner, dec, acc['123']!)).toEqual({
      ok: false,
      error: 'Отбележете сметките за приходи и разходи, които се приключват.',
    });
    expect(await setClosingAccounts(app, owner, { prefixes: ['6', '7'], closes: true })).toEqual({
      ok: true,
      changed: 4,
    });
    expect(await closeYear(app, owner, dec, acc['702']!)).toEqual({
      ok: false,
      error: 'Сметката за финансовия резултат е сред приключваните сметки.',
    });
    const st = await yearEndState(app, owner, dec);
    // 8600,49 revenue − 4200,49 expenses = 4400,00 profit.
    expect([st?.preview.revenue, st?.preview.expense, st?.preview.profit]).toEqual([
      '8600.49',
      '4200.49',
      '4400.00',
    ]);
    expect(
      st?.preview.lines.map((l) => [l.key.code, l.key.counterpartyName, l.side, l.amount]),
    ).toEqual([
      ['602', null, 'C', '3000.00'],
      ['603', null, 'C', '1200.49'],
      ['702', 'Клиент А', 'D', '6000.00'],
      ['702', 'Клиент Б', 'D', '2500.50'],
      ['703', null, 'D', '99.99'],
    ]);
  });

  it('posts the close: the marked accounts are zero, the result is on 123, Dt = Кт', async () => {
    const r = await closeYear(app, owner, dec, acc['123']!);
    expect(r).toMatchObject({ ok: true, profit: '4400.00' });
    const tb = await trialBalance(app, owner, dec, 1, 12);
    const row = (code: string) => tb.rows.find((x) => x.code === code);
    for (const code of ['602', '603', '702', '703']) {
      expect([code, row(code)?.cd, row(code)?.cc]).toEqual([code, '0.00', '0.00']);
    }
    expect(row('123')?.cc).toBe('4400.00');
    expect(tb.reconciled).toBe(true);
    const st = await yearEndState(app, owner, dec);
    expect(st?.close).toMatchObject({ resultAccount: '123 Сметка 123', stale: false });
    expect(await closeYear(app, owner, dec, acc['123']!)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^2026 г. вече е приключена/),
    });
  });

  it('an entry after the close makes it stale; undo by storno, close again', async () => {
    await post('2026-12-31', [
      ['603', 'D', '100.00'],
      ['101', 'C', '100.00'],
    ]);
    expect((await yearEndState(app, owner, dec))?.close?.stale).toBe(true);
    expect(await undoYearClose(app, owner, dec)).toMatchObject({ ok: true });
    expect((await yearEndState(app, owner, dec))?.close).toBeNull();
    expect(await closeYear(app, owner, dec, acc['123']!)).toMatchObject({
      ok: true,
      profit: '4300.00',
    });
  });

  it('a locked December takes no undo; roles', async () => {
    await withTenant(app, owner, (c) =>
      c.query('UPDATE app.period SET locked_at = now(), locked_by = $2 WHERE id = $1', [
        dec,
        owner.userId,
      ]),
    );
    expect(await undoYearClose(app, owner, dec)).toEqual({
      ok: false,
      error: 'Декември 2026 е заключен: отмяната не се записва.',
    });
    await withTenant(app, owner, (c) =>
      c.query('UPDATE app.period SET locked_at = NULL, locked_by = NULL WHERE id = $1', [dec]),
    );
    const viewer = await member('read_only');
    expect(await undoYearClose(app, viewer, dec)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Нямате право/),
    });
    expect(await setClosingAccounts(app, viewer, { prefixes: ['1'], closes: true })).toEqual({
      ok: true,
      changed: 0,
    });
    expect((await yearEndState(app, viewer, dec))?.close).toBeTruthy();
  });

  it('another company sees neither the close nor its entry', async () => {
    const other = await company('Друга ООД');
    const rows = await withTenant(app, other, async (c) => ({
      closes: (await c.query('SELECT 1 FROM app.year_end_close')).rowCount,
      marked: (await c.query('SELECT 1 FROM app.account WHERE closes_at_year_end')).rowCount,
    }));
    expect(rows).toEqual({ closes: 0, marked: 0 });
    expect((await yearEndState(app, other, await period(other, 2026, 12)))?.close).toBeNull();
    expect(await undoYearClose(app, other, dec)).toEqual({
      ok: false,
      error: 'Периодът не е намерен.',
    });
  });
});
