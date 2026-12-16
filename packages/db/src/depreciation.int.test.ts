/**
 * The monthly accrual of depreciation in the DATABASE (migration 20261219100000, ADR-0033):
 * one entry per month by groups, the amounts stored per asset, a second accrual of the same
 * month refused, the order of months, reversal from the latest month back, locked periods,
 * the asset locked after an accrual, the ledger agreeing with the stored amounts, roles and
 * isolation. Names and numbers are fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAssetGroup } from './assets';
import {
  depreciationPreview,
  depreciationRuns,
  postDepreciation,
  reverseDepreciation,
} from './depreciation';
import {
  createFixedAsset,
  fixedAsset,
  updateFixedAsset,
  type FixedAssetInput,
} from './fixed-assets';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
let group: string;
const acc: Record<string, string> = {};
const assets: Record<string, string> = {};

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
      (await c.query<{ id: string }>(`SELECT app.register_office('Амортизации') AS id`)).rows[0]!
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

/** Credit minus debit on an account in a year's posted entries. */
async function credit(code: string, year: number): Promise<string> {
  const r = await admin.query<{ s: string }>(
    `SELECT coalesce(sum(CASE l.side WHEN 'C' THEN l.amount ELSE -l.amount END), 0)::numeric(19,2)::text AS s
     FROM app.journal_line l
     JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
     JOIN app.period p ON p.id = e.period_id
     JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id
     JOIN app.account a ON a.id = l.account_id
     WHERE l.company_id = $1 AND a.code = $2 AND fy.year = $3`,
    [owner.companyId, code, year],
  );
  return r.rows[0]!.s;
}

/** The live stored amounts of a year (what the register will report). */
async function stored(year: number): Promise<string> {
  const r = await admin.query<{ s: string }>(
    `SELECT coalesce(sum(l.amount), 0)::numeric(19,2)::text AS s
     FROM app.depreciation_line l
     JOIN app.depreciation_run r ON r.id = l.run_id
     JOIN app.period p ON p.id = r.period_id
     JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id
     WHERE l.company_id = $1 AND fy.year = $2
       AND NOT EXISTS (SELECT 1 FROM app.journal_entry x WHERE x.reverses_entry_id = r.entry_id)`,
    [owner.companyId, year],
  );
  return r.rows[0]!.s;
}

const asset = (over: Partial<FixedAssetInput>): FixedAssetInput => ({
  inventoryNo: '1',
  name: 'Лаптоп',
  groupId: group,
  acquisitionDate: '2026-03-10',
  putInUseDate: '2026-03-15',
  cost: '1200.00',
  residualValue: '0',
  usefulLifeMonths: 36,
  taxCategory: 4,
  taxBasis: 'standard',
  taxRate: null,
  document: null,
  counterpartyId: null,
  ...over,
});

beforeAll(async () => {
  owner = await company('Амортизации ООД');
  await withTenant(app, owner, async (c) => {
    for (const code of ['204', '2414', '603']) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`],
        )
      ).rows[0]!.id;
    }
  });
  const g = await createAssetGroup(app, owner, {
    name: 'Компютри',
    kind: 'tangible',
    assetAccountId: acc['204']!,
    depreciationAccountId: acc['2414']!,
    expenseAccountId: acc['603']!,
    taxCategory: 4,
    usefulLifeMonths: 36,
  });
  if (!g.ok) throw new Error('group');
  group = g.id;
  // 1200 € from 04.2026: 33,33 € a month.
  const a = await createFixedAsset(app, owner, asset({}));
  // 1200 лв. from 09.2025 over 12 months: 100 лв. a month, then 51,13 € a month in 2026.
  const b = await createFixedAsset(
    app,
    owner,
    asset({
      inventoryNo: '2',
      name: 'Сървър',
      acquisitionDate: '2025-08-01',
      putInUseDate: '2025-08-10',
      usefulLifeMonths: 12,
    }),
  );
  // Not in use yet: never charged.
  const c = await createFixedAsset(app, owner, asset({ inventoryNo: '3', putInUseDate: null }));
  if (!a.ok || !b.ok || !c.ok) throw new Error('assets');
  assets.laptop = a.id;
  assets.server = b.id;
  assets.idle = c.id;
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('monthly depreciation (ADR-0033)', () => {
  it('posts one entry by groups; the first accrual catches up the missed months', async () => {
    const dec = await period(owner, 2025, 12);
    const pv = await depreciationPreview(app, owner, dec);
    expect(pv?.period).toMatchObject({ currency: 'BGN', endDate: '2025-12-31', locked: false });
    expect(pv?.lines).toEqual([
      expect.objectContaining({ inventoryNo: '2', amount: '400.00', months: 4 }),
    ]);
    const r = await postDepreciation(app, owner, dec);
    expect(r).toMatchObject({ ok: true, total: '400.00', assets: 1 });
    if (!r.ok) return;
    const lines = await admin.query(
      `SELECT a.code, l.side, l.amount::text, l.description
       FROM app.journal_line l JOIN app.account a ON a.id = l.account_id
       WHERE l.entry_id = $1 ORDER BY l.line_no`,
      [r.entryId],
    );
    expect(lines.rows).toEqual([
      { code: '603', side: 'D', amount: '400.00', description: 'Амортизация: Компютри' },
      { code: '2414', side: 'C', amount: '400.00', description: 'Амортизация: Компютри' },
    ]);
    const e = await admin.query(
      `SELECT entry_date::text, description FROM app.journal_entry WHERE id = $1`,
      [r.entryId],
    );
    expect(e.rows[0]).toEqual({
      entry_date: '2025-12-31',
      description: 'Амортизации за декември 2025',
    });
    expect((await depreciationPreview(app, owner, dec))?.run).toMatchObject({ total: '400.00' });
    const audit = await admin.query(
      `SELECT count(*)::int AS n FROM app.audit_log WHERE table_name = 'depreciation_line' AND company_id = $1`,
      [owner.companyId],
    );
    expect(audit.rows[0].n).toBe(1);
  });

  it('refuses a second accrual of the same month, also straight in the database', async () => {
    const dec = await period(owner, 2025, 12);
    expect(await postDepreciation(app, owner, dec)).toEqual({
      ok: false,
      error:
        'Амортизациите за този месец вече са начислени. За ново начисляване първо отменете старото.',
    });
    const entry = (
      await admin.query<{ entry_id: string }>(
        'SELECT entry_id FROM app.depreciation_run WHERE company_id = $1',
        [owner.companyId],
      )
    ).rows[0]!.entry_id;
    await expect(
      withTenant(app, owner, (c) =>
        c.query(
          'INSERT INTO app.depreciation_run (office_id, company_id, period_id, entry_id) VALUES ($1, $2, $3, $4)',
          [owner.officeId, owner.companyId, dec, entry],
        ),
      ),
    ).rejects.toThrow();
  });

  it('January 2026 is in euro: the lev asset continues on its converted plan', async () => {
    const r = await postDepreciation(app, owner, await period(owner, 2026, 1));
    expect(r).toMatchObject({ ok: true, total: '51.13', assets: 1 });
  });

  it('an earlier month is refused after a later one', async () => {
    const r = await postDepreciation(app, owner, await period(owner, 2025, 11));
    expect(r).toEqual({
      ok: false,
      error: 'Вече има начисляване за януари 2026: по-ранен месец не може да се начисли след него.',
    });
  });

  it('locks the values of an accrued asset; the tax norm stays editable', async () => {
    const server = (await fixedAsset(app, owner, assets.server!))!;
    const base = { ...server, inventoryNo: '2' };
    expect(
      await updateFixedAsset(app, owner, assets.server!, { ...base, cost: '1300.00' }),
    ).toEqual({
      ok: false,
      error:
        'Активът има начислена амортизация: групата, датите, стойностите и полезният живот вече не се променят.',
    });
    expect(
      await updateFixedAsset(app, owner, assets.server!, { ...base, name: 'Сървър Б' }),
    ).toMatchObject({ ok: true });
    // Not yet accrued: still editable.
    const laptop = (await fixedAsset(app, owner, assets.laptop!))!;
    expect(
      await updateFixedAsset(app, owner, assets.laptop!, { ...laptop, residualValue: '0.00' }),
    ).toMatchObject({ ok: true });
  });

  it('reverses from the latest month back, from this screen and from the journal', async () => {
    const runs = await depreciationRuns(app, owner);
    expect(runs.map((r) => [r.year, r.month, r.total, r.currency])).toEqual([
      [2026, 1, '51.13', 'EUR'],
      [2025, 12, '400.00', 'BGN'],
    ]);
    const [jan, dec] = runs;
    expect(await reverseDepreciation(app, owner, dec!.id)).toEqual({
      ok: false,
      error:
        'Първо отменете начисляването за 01/2026: амортизациите се отменят от последния месец назад.',
    });
    const decEntry = (
      await admin.query<{ entry_id: string }>(
        'SELECT entry_id FROM app.depreciation_run WHERE id = $1',
        [dec!.id],
      )
    ).rows[0]!.entry_id;
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`SELECT app.reverse_entry($1, '2025-12-31')`, [decEntry]),
      ),
    ).rejects.toThrow('Първо отменете начисляването за 01/2026');
    expect(await reverseDepreciation(app, owner, jan!.id)).toMatchObject({ ok: true });
    expect(await reverseDepreciation(app, owner, jan!.id)).toEqual({
      ok: false,
      error: 'Начисляването вече е отменено.',
    });
    const after = await depreciationRuns(app, owner);
    expect(after[0]?.reversedBy).not.toBeNull();
    expect(await credit('2414', 2026)).toBe('0.00');
  });

  it('after the reversal the next month catches up and charges both assets', async () => {
    const apr = await period(owner, 2026, 4);
    const pv = await depreciationPreview(app, owner, apr);
    expect(pv?.lines.map((l) => [l.inventoryNo, l.amount, l.months])).toEqual([
      ['1', '33.33', 1],
      // 204,52 € on 01.01.2026 + 4 × 51,13 €, less the 400 лв. (204,52 €) posted.
      ['2', '204.52', 4],
    ]);
    expect(pv?.groups).toEqual([
      expect.objectContaining({
        groupName: 'Компютри',
        expenseCode: '603',
        depreciationCode: '2414',
        amount: '237.85',
      }),
    ]);
    expect(await postDepreciation(app, owner, apr)).toMatchObject({ ok: true, total: '237.85' });
  });

  it('the ledger agrees with the stored amounts in each year', async () => {
    expect(await credit('2414', 2025)).toBe(await stored(2025));
    expect(await credit('2414', 2026)).toBe(await stored(2026));
    expect(await stored(2026)).toBe('237.85');
  });

  it('a locked period takes no accrual and no reversal', async () => {
    const may = await period(owner, 2026, 5);
    const apr = await period(owner, 2026, 4);
    const lock = (id: string, on: boolean) =>
      withTenant(app, owner, (c) =>
        on
          ? c.query('UPDATE app.period SET locked_at = now(), locked_by = $2 WHERE id = $1', [
              id,
              owner.userId,
            ])
          : c.query('UPDATE app.period SET locked_at = NULL, locked_by = NULL WHERE id = $1', [id]),
      );
    await lock(may, true);
    expect(await postDepreciation(app, owner, may)).toEqual({
      ok: false,
      error: 'Периодът е заключен: амортизации в него не се начисляват.',
    });
    await lock(may, false);
    await lock(apr, true);
    const run = (await depreciationRuns(app, owner))[0]!;
    const r = await reverseDepreciation(app, owner, run.id);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('заключен');
    await lock(apr, false);
  });

  it('roles: an accountant posts, read-only and payroll do not; other companies see nothing', async () => {
    const ro = await member('read_only');
    const r = await postDepreciation(app, ro, await period(owner, 2026, 5));
    expect(r.ok).toBe(false);
    expect((await depreciationRuns(app, await member('payroll'))).length).toBe(0);
    expect((await depreciationRuns(app, ro)).length).toBeGreaterThan(0);
    const accountant = await member('accountant');
    expect(await postDepreciation(app, accountant, await period(owner, 2026, 5))).toMatchObject({
      ok: true,
      total: '84.46',
    });
    const other = await company('Друга ООД');
    expect(await depreciationRuns(app, other)).toEqual([]);
    const n = await withTenant(
      app,
      other,
      async (c) =>
        (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM app.depreciation_line'))
          .rows[0]!.n,
    );
    expect(n).toBe(0);
  });
});
