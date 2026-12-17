/**
 * Import of assets taken over from another program (migration 20261220110000, ADR-0036):
 * the preview writes nothing; any issue stops the whole file; the plans go on from the
 * opening values and the monthly accrual does not charge the months before them; changes
 * come after the opening date; roles. Names and numbers are fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { ImportedAsset } from '@kantora/domain';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAssetGroup, saveAssetSettings } from './assets';
import { importFixedAssets } from './asset-import';
import { depreciationPreview } from './depreciation';
import { addAssetChange, assetPlans } from './fixed-assets';
import { withTenant, withUser, type TenantContext } from './tenant';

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

const server: ImportedAsset = {
  row: 2,
  inventoryNo: '10',
  name: 'Сървър',
  group: 'компютри',
  acquisitionDate: '2023-01-05',
  putInUseDate: '2023-01-10',
  cost: '12000.00',
  residualValue: '0.00',
  usefulLifeMonths: 60,
  taxCategory: 'group',
  taxRate: '10',
  document: 'Ф-1/05.01.2023',
  accumulated: '6000.00',
  taxAccumulated: '3500.00',
};
const desk: ImportedAsset = {
  ...server,
  row: 3,
  inventoryNo: '11',
  name: 'Бюро',
  acquisitionDate: '2025-11-20',
  putInUseDate: null,
  cost: '900.00',
  usefulLifeMonths: null,
  taxCategory: null,
  taxRate: null,
  accumulated: null,
  taxAccumulated: null,
};
const opening = { openingDate: '2025-12-31' };
const count = () =>
  withTenant(
    app,
    owner,
    async (c) =>
      (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM app.fixed_asset')).rows[0]!.n,
  );

beforeAll(async () => {
  owner = await company('Внос ДМА ООД');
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
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('import of assets (ADR-0036)', () => {
  it('the preview writes nothing; any issue stops the whole file', async () => {
    expect(
      await importFixedAssets(app, owner, [server, desk], { ...opening, commit: false }),
    ).toEqual({
      ok: true,
      committed: false,
      summary: {
        assets: 2,
        totals: [{ currency: 'BGN', cost: '12900.00', accumulated: '6000.00' }],
      },
    });
    expect(await count()).toBe(0);
    const r = await importFixedAssets(
      app,
      owner,
      [
        server,
        { ...desk, group: 'Мебели' },
        { ...server, row: 4, inventoryNo: '12', accumulated: '13000.00' },
        { ...server, row: 5, inventoryNo: '13', accumulated: null },
        { ...server, row: 6, inventoryNo: '14', taxRate: '60' },
        { ...desk, row: 7, inventoryNo: '15', acquisitionDate: '2026-02-01' },
      ],
      { ...opening, commit: true },
    );
    expect(r.ok).toBe(false);
    expect(!r.ok && r.issues.map((i) => [i.row, i.message])).toEqual([
      [3, 'Няма група „Мебели“ в „ДМА: настройки“.'],
      [4, 'Натрупаната амортизация е над отчетната стойност без остатъчната.'],
      [5, 'Въведете натрупаната амортизация към датата на вноса (може 0).'],
      [6, 'Нормата е над максималната по ЗКПО, чл. 55 (50 %).'],
      [7, 'Активът е придобит след датата на вноса: въведете го в регистъра.'],
    ]);
    expect(await count()).toBe(0);
    expect(
      await importFixedAssets(app, owner, [server], { openingDate: '2025-12-30', commit: false }),
    ).toMatchObject({
      ok: false,
      issues: [{ message: 'Датата на вноса е последният ден на месец.' }],
    });
  });

  it('imports; the plans go on from the opening values', async () => {
    expect(
      await importFixedAssets(app, owner, [server, desk], { ...opening, commit: true }),
    ).toMatchObject({ ok: true, committed: true });
    expect(await count()).toBe(2);
    // The same file again: the inventory numbers are taken.
    const again = await importFixedAssets(app, owner, [server], { ...opening, commit: true });
    expect(!again.ok && again.issues[0]?.message).toBe(
      'Инвентарният номер „10“ вече е зает в регистъра.',
    );
    const id = await withTenant(
      app,
      owner,
      async (c) =>
        (await c.query<{ id: string }>(`SELECT id FROM app.fixed_asset WHERE inventory_no = '10'`))
          .rows[0]!.id,
    );
    const p = await assetPlans(app, owner, id);
    expect(p?.asset.opening).toEqual({
      date: '2025-12-31',
      currency: 'BGN',
      accumulated: '6000.00',
      taxAccumulated: '3500.00',
    });
    expect(p?.asset.taxCategory).toBe(4);
    expect(p?.accounting.conversion).toMatchObject({ cost: '6135.50', accumulated: '3067.75' });
    expect(p?.accounting.months[0]).toMatchObject({ year: 2026, month: 1, amount: '122.71' });
    expect(p?.tax.ok && p.tax.plan.years[0]).toMatchObject({ year: 2026, amount: '613.55' });

    // January 2026 charges one month: 2025 and before are in the opening balances.
    const jan = await period(owner, 2026, 1);
    expect((await depreciationPreview(app, owner, jan))?.lines).toEqual([
      expect.objectContaining({ inventoryNo: '10', amount: '122.71', months: 1 }),
    ]);

    expect(
      await addAssetChange(app, owner, id, {
        kind: 'improvement',
        date: '2025-06-01',
        amount: '500.00',
        usefulLifeMonths: null,
        document: null,
      }),
    ).toEqual({
      ok: false,
      error:
        'Активът е поет с натрупаната амортизация към 31.12.2025: промените са след тази дата.',
    });
    // A new life must exceed the 35 months the old program used plus the plan's months.
    expect(
      await addAssetChange(app, owner, id, {
        kind: 'revision',
        date: '2026-02-10',
        usefulLifeMonths: 37,
        residualValue: null,
        document: null,
      }),
    ).toEqual({
      ok: false,
      error: 'Новият полезен живот трябва да е повече от изминалите 37 месеца.',
    });
  });

  it('roles', async () => {
    const ro = await member('read_only');
    expect(
      await importFixedAssets(app, ro, [{ ...server, inventoryNo: '99' }], {
        ...opening,
        commit: true,
      }),
    ).toMatchObject({ ok: false, issues: [{ message: 'Нямате право да въвеждате активи.' }] });
  });
});
