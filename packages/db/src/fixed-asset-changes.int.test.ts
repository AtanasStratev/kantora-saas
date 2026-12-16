/**
 * Changes of an asset in the DATABASE (migration 20261219110000, ADR-0034): the plans and
 * the monthly accrual take them in; no change reaches back into an accrued month; the
 * order of suspensions and returns; the tax norm per year up to the maximum; removal only
 * while nothing was accrued after; audit, roles and isolation. Names and numbers are
 * fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAssetGroup, saveAssetSettings } from './assets';
import { depreciationPreview, postDepreciation } from './depreciation';
import {
  addAssetChange,
  assetPlans,
  createFixedAsset,
  removeAssetChange,
  type ChangeInput,
} from './fixed-assets';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
let laptop: string;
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

const add = (input: ChangeInput) => addAssetChange(app, owner, laptop, input);
const doc = { document: null };

beforeAll(async () => {
  owner = await company('Промени ООД');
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
  await saveAssetSettings(app, owner, {
    materialityThreshold: null,
    taxStart: 'next_month',
    disposalAccountId: null,
  });
  // 1200 € from 04.2026 over 36 months: 33,33 € a month; tax 50 %.
  const a = await createFixedAsset(app, owner, {
    inventoryNo: '1',
    name: 'Лаптоп',
    groupId: g.id,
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
  });
  if (!a.ok) throw new Error('asset');
  laptop = a.id;
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('changes of an asset (ADR-0034)', () => {
  it('an improvement changes both plans and the monthly accrual', async () => {
    expect(
      await add({
        kind: 'improvement',
        date: '2026-09-20',
        amount: '300.00',
        usefulLifeMonths: null,
        document: 'Фактура 7/20.09.2026',
      }),
    ).toMatchObject({ ok: true });
    const p = await assetPlans(app, owner, laptop);
    expect(p?.accounting.months.find((m) => m.year === 2026 && m.month === 10)?.amount).toBe(
      '43.33',
    );
    expect(p?.tax.ok && p.tax.plan.years.map((y) => [y.year, y.amount])).toEqual([
      [2026, '500.00'],
      [2027, '750.00'],
      [2028, '250.00'],
    ]);
    // December 2026: 6 × 33,33 + 3 × 43,33 = 329,97 € in one catching-up accrual.
    const dec = await period(owner, 2026, 12);
    expect((await depreciationPreview(app, owner, dec))?.lines).toEqual([
      expect.objectContaining({ amount: '329.97', months: 9 }),
    ]);
    expect(await postDepreciation(app, owner, dec)).toMatchObject({ ok: true, total: '329.97' });
    const audit = await admin.query(
      `SELECT count(*)::int AS n FROM app.audit_log WHERE table_name = 'fixed_asset_change' AND company_id = $1`,
      [owner.companyId],
    );
    expect(audit.rows[0].n).toBe(1);
  });

  it('nothing reaches back into an accrued month; the change before it stays', async () => {
    expect(await add({ kind: 'suspend', date: '2026-11-30', ...doc })).toEqual({
      ok: false,
      error: 'Амортизацията е начислена до 12.2026: промяната е за напред, от този месец нататък.',
    });
    const improvement = (await assetPlans(app, owner, laptop))!.changes[0]!;
    expect(improvement.removable).toBe(false);
    expect(await removeAssetChange(app, owner, improvement.id)).toEqual({
      ok: false,
      error: 'Амортизацията е начислена до 12.2026: промяната е за напред, от този месец нататък.',
    });
  });

  it('a new useful life: more than the months gone; residual value under the cost', async () => {
    expect(
      await add({
        kind: 'revision',
        date: '2026-12-20',
        usefulLifeMonths: 9,
        residualValue: null,
        ...doc,
      }),
    ).toEqual({
      ok: false,
      error: 'Новият полезен живот трябва да е повече от изминалите 9 месеца.',
    });
    expect(
      await add({
        kind: 'revision',
        date: '2026-12-20',
        usefulLifeMonths: null,
        residualValue: '1500.00',
        ...doc,
      }),
    ).toEqual({ ok: false, error: 'Остатъчната стойност трябва да е по-малка от отчетната.' });
    // 24 months in all from January 2027: 1500 − 329,97 = 1170,03 € over 15 months = 78,00 €.
    expect(
      await add({
        kind: 'revision',
        date: '2026-12-20',
        usefulLifeMonths: 24,
        residualValue: null,
        ...doc,
      }),
    ).toMatchObject({ ok: true });
    const p = await assetPlans(app, owner, laptop);
    expect(p?.accounting.months).toHaveLength(24);
    expect(p?.accounting.months.find((m) => m.year === 2027 && m.month === 1)?.amount).toBe(
      '78.00',
    );
    expect(p?.changes.map((c) => [c.kind, c.removable])).toEqual([
      ['improvement', false],
      ['revision', true],
    ]);
  });

  it('suspensions and returns alternate in date order; the latest is removed first', async () => {
    expect(await add({ kind: 'resume', date: '2027-01-05', ...doc })).toEqual({
      ok: false,
      error: 'Начисляването не е спряно.',
    });
    expect(await add({ kind: 'suspend', date: '2027-01-10', ...doc })).toMatchObject({ ok: true });
    expect(await add({ kind: 'suspend', date: '2027-02-10', ...doc })).toEqual({
      ok: false,
      error: 'Начисляването вече е спряно.',
    });
    expect(await add({ kind: 'resume', date: '2026-12-31', ...doc })).toEqual({
      ok: false,
      error: 'Спиране и възобновяване се въвеждат по реда на датите.',
    });
    expect(await add({ kind: 'resume', date: '2027-04-01', ...doc })).toMatchObject({ ok: true });
    const p = (await assetPlans(app, owner, laptop))!;
    // January only, then nothing for February to April, back in May.
    const y2027 = p.accounting.months.filter((m) => m.year === 2027).map((m) => m.month);
    expect(y2027.slice(0, 2)).toEqual([1, 5]);
    const [suspend, resume] = p.changes.filter((c) => c.kind === 'suspend' || c.kind === 'resume');
    expect([suspend?.removable, resume?.removable]).toEqual([false, true]);
    expect(await removeAssetChange(app, owner, suspend!.id)).toEqual({
      ok: false,
      error: 'Първо премахнете по-късното спиране или възобновяване.',
    });
    expect(await removeAssetChange(app, owner, resume!.id)).toMatchObject({ ok: true });
  });

  it('a tax norm for a year: up to the maximum, once a year', async () => {
    expect(await add({ kind: 'tax_rate', year: 2027, taxRate: '60', ...doc })).toEqual({
      ok: false,
      error: 'Нормата е над максималната по ЗКПО, чл. 55 (50 %).',
    });
    expect(await add({ kind: 'tax_rate', year: 2027, taxRate: '30', ...doc })).toMatchObject({
      ok: true,
    });
    expect(await add({ kind: 'tax_rate', year: 2027, taxRate: '25', ...doc })).toEqual({
      ok: false,
      error: 'За тази година вече има данъчна норма.',
    });
    const p = await assetPlans(app, owner, laptop);
    expect(p?.tax.ok && p.tax.plan.years.find((y) => y.year === 2027)?.ratePercent).toBe('30');
  });

  it('roles and isolation', async () => {
    const ro = await member('read_only');
    expect(
      await addAssetChange(app, ro, laptop, {
        kind: 'tax_rate',
        year: 2028,
        taxRate: '20',
        ...doc,
      }),
    ).toEqual({ ok: false, error: 'Нямате право да въвеждате промени.' });
    const other = await company('Чужда ООД');
    const n = await withTenant(
      app,
      other,
      async (c) =>
        (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM app.fixed_asset_change'))
          .rows[0]!.n,
    );
    expect(n).toBe(0);
    expect(await assetPlans(app, other, laptop)).toBeNull();
  });
});
