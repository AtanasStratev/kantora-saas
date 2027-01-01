/**
 * Пренос на салдата в новата година (ADR-0042): the opening balances of 2027 equal the
 * closing balances of 2026 per account and per position (counterparty, currency); the year
 * must be closed and opened first; a correction of 2026 makes the carry-forward stale and
 * it is done again (reversal + new entry); no carry-forward across leva → euro; locked
 * January; rights and isolation. Names and numbers are fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carryForwardState, runCarryForward, undoCarryForward } from './carry-forward';
import { trialBalance } from './reports';
import { withTenant, withUser, type TenantContext } from './tenant';
import { closeYear, openNextYear } from './year-end';
import { startCompanyIn } from './test-year';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
let other: Ctx;
const acc: Record<string, string> = {};
const cps: string[] = [];
const CODES = ['101', '123', '401', '411', '501', '502', '602', '702'];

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

type Line = [string, 'D' | 'C', string, { cp?: string | undefined; usd?: string }?];

async function post(date: string, lines: Line[]) {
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
    for (const [code, side, amount, o] of lines) {
      await c.query(
        `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount,
                                       counterparty_id, doc_currency, doc_amount)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          owner.officeId,
          owner.companyId,
          e,
          ++n,
          acc[code],
          side,
          amount,
          o?.cp ?? null,
          o?.usd ? 'USD' : null,
          o?.usd ?? null,
        ],
      );
    }
    await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [e]);
  });
}

/** Opening lines of 2027 summed per position, as "code|counterparty|currency": [balance, currency]. */
async function openings(ctx: Ctx) {
  return withTenant(app, ctx, async (c) =>
    Object.fromEntries(
      (
        await c.query<{ k: string; b: string; cur: string | null }>(
          `SELECT a.code || '|' || coalesce(l.counterparty_id::text, '') || '|' || coalesce(l.doc_currency, '') AS k,
                  sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END)::text AS b,
                  sum(CASE l.side WHEN 'D' THEN l.doc_amount ELSE -l.doc_amount END)::text AS cur
           FROM app.journal_line l
           JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
           JOIN app.period p ON p.id = e.period_id
           JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id AND fy.year = 2027
           JOIN app.account a ON a.id = l.account_id
           WHERE l.is_opening
           GROUP BY 1 HAVING sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END) <> 0`,
        )
      ).rows.map((r) => [r.k, [r.b, r.cur]]),
    ),
  );
}

/** The 2027 opening of the trial balance must equal the 2026 closing, account by account. */
async function expectOpeningEqualsClosing() {
  const dec = await period(owner, 2026, 12);
  const jan = await period(owner, 2027, 1);
  const closing = await trialBalance(app, owner, dec, 1, 12);
  const opening = await trialBalance(app, owner, jan, 1, 1);
  const pick = (rows: typeof closing.rows, d: 'cd' | 'od', c: 'cc' | 'oc') =>
    Object.fromEntries(
      rows
        .filter((r) => Number(r[d]) !== 0 || Number(r[c]) !== 0)
        .map((r) => [r.code, [Number(r[d]).toFixed(2), Number(r[c]).toFixed(2)]]),
    );
  expect(pick(opening.rows, 'od', 'oc')).toEqual(pick(closing.rows, 'cd', 'cc'));
  expect(opening.reconciled).toBe(true);
}

let dec: string;

beforeAll(async () => {
  const userId = await newUser();
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Пренос') AS id`)).rows[0]!.id,
  );
  owner = await company(userId, officeId, 'Пренос ООД');
  const otherUser = await newUser();
  const otherOffice = await withUser(
    app,
    otherUser,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Чужда') AS id`)).rows[0]!.id,
  );
  other = await company(otherUser, otherOffice, 'Чужда ООД');
  await withTenant(app, owner, async (c) => {
    for (const code of CODES) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name, closes_at_year_end, is_currency)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [
            owner.officeId,
            owner.companyId,
            code,
            `Сметка ${code}`,
            ['602', '702'].includes(code),
            code === '502',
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
  await post('2026-01-02', [
    ['501', 'D', '2000.00'],
    ['101', 'C', '2000.00'],
  ]);
  await post('2026-03-10', [
    ['411', 'D', '1200.00', { cp: cps[0] }],
    ['411', 'D', '300.00', { cp: cps[1] }],
    ['702', 'C', '1500.00'],
  ]);
  await post('2026-05-10', [
    ['502', 'D', '920.10', { usd: '1000.00' }],
    ['501', 'C', '920.10'],
  ]);
  // A sale in dollars on accounts that are not currency accounts: one position each.
  await post('2026-04-01', [
    ['411', 'D', '92.01', { cp: cps[0], usd: '100.00' }],
    ['702', 'C', '92.01', { usd: '100.00' }],
  ]);
  await post('2026-07-15', [
    ['602', 'D', '500.00'],
    ['401', 'C', '500.00', { cp: cps[1] }],
  ]);
  dec = await period(owner, 2026, 12);
});

afterAll(async () => {
  await admin.end();
  await app.end();
});

describe('carry-forward of balances into the new year', () => {
  it('needs the next year open and the revenue and expense accounts closed', async () => {
    let st = await carryForwardState(app, owner, dec);
    expect(st?.blockers.join(' ')).toMatch(/2027 г\. не е открита/);
    expect((await runCarryForward(app, owner, dec)).ok).toBe(false);
    expect((await openNextYear(app, owner, dec)).ok).toBe(true);
    st = await carryForwardState(app, owner, dec);
    expect(st?.blockers).toEqual([
      'Сметките за приходи и разходи имат салда (602, 702): първо приключете 2026 г.',
    ]);
    expect((await closeYear(app, owner, dec, acc['123']!)).ok).toBe(true);
    st = await carryForwardState(app, owner, dec);
    expect(st?.blockers).toEqual([]);
    expect(st?.preview.debit).toBe(st?.preview.credit);
  });

  it('posts one opening entry: the opening balances equal the closing ones, per position', async () => {
    const r = await runCarryForward(app, owner, dec);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.reversed).toBeNull();
    await expectOpeningEqualsClosing();
    const o = await openings(owner);
    expect(o).toEqual({
      '101||': ['-2000.00', null],
      '123||': ['-1092.01', null],
      [`401|${cps[1]}|`]: ['-500.00', null],
      [`411|${cps[0]}|`]: ['1292.01', null],
      [`411|${cps[1]}|`]: ['300.00', null],
      '501||': ['1079.90', null],
      '502||USD': ['920.10', '1000.00'],
    });
    const again = await runCarryForward(app, owner, dec);
    expect(again).toEqual({
      ok: false,
      error: `Салдата вече са пренесени (статия № ${r.number}). За нов пренос първо сторнирайте стария.`,
    });
    expect((await carryForwardState(app, owner, dec))?.run?.stale).toBe(false);
  });

  it('a correction of the old year makes it stale; redo = reversal + new entry', async () => {
    await post('2026-12-20', [
      ['501', 'D', '100.00'],
      ['411', 'C', '100.00', { cp: cps[0] }],
    ]);
    const st = await carryForwardState(app, owner, dec);
    expect(st?.run?.stale).toBe(true);
    const r = await runCarryForward(app, owner, dec, { redo: true });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.reversed).not.toBeNull();
    await expectOpeningEqualsClosing();
    expect((await openings(owner))[`411|${cps[0]}|`]).toEqual(['1192.01', null]);
    expect((await carryForwardState(app, owner, dec))?.run?.stale).toBe(false);
  });

  it('a locked January takes nothing; undo reverses the entry', async () => {
    const jan = await period(owner, 2027, 1);
    await withTenant(app, owner, (c) =>
      c.query('UPDATE app.period SET locked_at = now(), locked_by = $2 WHERE id = $1', [
        jan,
        owner.userId,
      ]),
    );
    expect((await carryForwardState(app, owner, dec))?.blockers).toContain(
      'Януари 2027 е заключен.',
    );
    expect(await undoCarryForward(app, owner, dec)).toEqual({
      ok: false,
      error: 'Януари 2027 е заключен.',
    });
    await withTenant(app, owner, (c) =>
      c.query('UPDATE app.period SET locked_at = NULL, locked_by = NULL WHERE id = $1', [jan]),
    );
    expect((await undoCarryForward(app, owner, dec)).ok).toBe(true);
    expect(await openings(owner)).toEqual({});
    expect((await carryForwardState(app, owner, dec))?.run).toBeNull();
  });

  it('leva → euro is the conversion, not a carry-forward', async () => {
    const st = await carryForwardState(app, owner, await period(owner, 2025, 12));
    expect(st?.blockers.join(' ')).toMatch(/превалутират/);
  });

  it('rights and isolation', async () => {
    const viewer = await member('read_only');
    expect(await runCarryForward(app, viewer, dec)).toEqual({
      ok: false,
      error: 'Нямате право да осчетоводявате в тази фирма.',
    });
    expect((await runCarryForward(app, owner, dec)).ok).toBe(true);
    const seen = await withTenant(
      app,
      other,
      async (c) => (await c.query('SELECT 1 FROM app.carry_forward_run')).rowCount,
    );
    expect(seen).toBe(0);
    const mine = await withTenant(
      app,
      owner,
      async (c) => (await c.query('SELECT 1 FROM app.carry_forward_run')).rowCount,
    );
    expect(mine).toBe(3);
  });
});
