/**
 * The register reconciled with the ledger (ADR-0037, PROMPT.md 3.5): an asset bought, one
 * taken over with its accumulated depreciation (ADR-0036) and one written off (ADR-0035),
 * with monthly accruals; the register's cost and depreciation equal the balances of 204
 * and 2414 at every month end, and the accounting depreciation of the year equals the
 * turnover of 603. Names and numbers are fictitious.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAssetGroup, saveAssetSettings } from './assets';
import { assetRegister, assetTaxYear } from './asset-reports';
import { importFixedAssets } from './asset-import';
import { postDepreciation } from './depreciation';
import { disposeAsset } from './disposals';
import { createFixedAsset } from './fixed-assets';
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

/** Posts an entry of lines [code, side, amount] on a date. */
async function post(date: string, lines: [string, 'D' | 'C', string][]) {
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
    for (const [code, side, amount] of lines) {
      await c.query(
        `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [owner.officeId, owner.companyId, e, ++n, acc[code], side, amount],
      );
    }
    await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [e]);
  });
}

let scrapped: string;

beforeAll(async () => {
  owner = await company('Равняване ДМА ООД');
  await withTenant(app, owner, async (c) => {
    for (const code of ['101', '204', '2414', '401', '603', '699']) {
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
    disposalAccountId: acc['699']!,
  });
  const base = {
    groupId: g.id,
    residualValue: '0',
    taxCategory: 4 as const,
    taxBasis: 'standard' as const,
    taxRate: null,
    document: null,
    counterpartyId: null,
  };
  // Taken over: 12 000 лв., 6000 лв. charged by 31.12.2025; in 2026 the opening balances
  // in euro (each value converted): 6135,50 and 3067,75.
  const imp = await importFixedAssets(
    app,
    owner,
    [
      {
        row: 2,
        inventoryNo: '1',
        name: 'Сървър',
        group: 'Компютри',
        acquisitionDate: '2023-01-05',
        putInUseDate: '2023-01-10',
        cost: '12000.00',
        residualValue: '0.00',
        usefulLifeMonths: 60,
        taxCategory: 'group',
        taxRate: '10',
        document: null,
        accumulated: '6000.00',
        taxAccumulated: '3500.00',
      },
    ],
    { openingDate: '2025-12-31', commit: true },
  );
  if (!imp.ok) throw new Error('import');
  await post('2026-01-01', [
    ['204', 'D', '6135.50'],
    ['2414', 'C', '3067.75'],
    ['101', 'C', '3067.75'],
  ]);
  // Bought: a laptop for 1200 € (33,33 € a month from April) and a printer for 600 €
  // (50 € a month from March), scrapped on 15.06.2026.
  const laptop = await createFixedAsset(app, owner, {
    ...base,
    inventoryNo: '2',
    name: 'Лаптоп',
    acquisitionDate: '2026-03-10',
    putInUseDate: '2026-03-15',
    cost: '1200.00',
    usefulLifeMonths: 36,
  });
  const printer = await createFixedAsset(app, owner, {
    ...base,
    inventoryNo: '3',
    name: 'Принтер',
    acquisitionDate: '2026-02-01',
    putInUseDate: '2026-02-05',
    cost: '600.00',
    usefulLifeMonths: 12,
  });
  if (!laptop.ok || !printer.ok) throw new Error('assets');
  scrapped = printer.id;
  await post('2026-02-01', [
    ['204', 'D', '600.00'],
    ['401', 'C', '600.00'],
  ]);
  await post('2026-03-10', [
    ['204', 'D', '1200.00'],
    ['401', 'C', '1200.00'],
  ]);
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

const zeros = (r: Awaited<ReturnType<typeof assetRegister>>) =>
  r?.reconciliation.map((x) => [x.code, x.difference]);

describe('the register reconciled with the ledger (ADR-0037)', () => {
  it('before any accrual: equal, and the plan months not yet posted are shown', async () => {
    const may = await assetRegister(app, owner, await period(owner, 2026, 5));
    expect(zeros(may)).toEqual([
      ['204', '0.00'],
      ['2414', '0.00'],
    ]);
    expect(may?.rows.map((r) => [r.inventoryNo, r.cost, r.accumulated, r.unposted])).toEqual([
      // 122,71 € a month from January: 5 months not posted.
      ['1', '6135.50', '3067.75', '613.55'],
      ['2', '1200.00', '0.00', '66.66'],
      ['3', '600.00', '0.00', '150.00'],
    ]);
  });

  it('after a write-off and the accruals: equal at every month end', async () => {
    const d = await disposeAsset(app, owner, scrapped, {
      kind: 'scrap',
      date: '2026-06-15',
      accountId: null,
      document: 'Протокол 1',
    });
    expect(d).toMatchObject({ ok: true, values: { end: { accumulated: '200.00' } } });
    for (const month of [6, 7]) {
      expect(await postDepreciation(app, owner, await period(owner, 2026, month))).toMatchObject({
        ok: true,
      });
    }
    for (const month of [6, 7, 12]) {
      const r = await assetRegister(app, owner, await period(owner, 2026, month));
      expect(zeros(r)).toEqual([
        ['204', '0.00'],
        ['2414', '0.00'],
      ]);
    }
    const jul = await assetRegister(app, owner, await period(owner, 2026, 7));
    // The printer is no longer in the register; its accounts are cleared.
    expect(jul?.rows.map((r) => [r.inventoryNo, r.accumulated, r.unposted])).toEqual([
      ['1', '3926.72', null],
      ['2', '133.32', null],
    ]);
    expect(jul?.total).toEqual({
      cost: '7335.50',
      accumulated: '4060.04',
      bookValue: '3275.46',
    });
    expect(jul?.reconciliation.find((x) => x.code === '204')?.ledger).toBe('7335.50');
  });

  it('the year: accounting depreciation equals the turnover of 603; tax by ЗКПО', async () => {
    const y = await assetTaxYear(app, owner, await period(owner, 2026, 12));
    const turnover = await withTenant(
      app,
      owner,
      async (c) =>
        (
          await c.query<{ d: string }>(
            `SELECT coalesce(sum(l.amount), 0)::text AS d FROM app.journal_line l
             JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
             WHERE l.account_id = $1 AND l.side = 'D'`,
            [acc['603']],
          )
        ).rows[0]!.d,
    );
    expect(y?.total.accounting).toBe(turnover);
    expect(
      y?.rows.map((r) => [
        r.inventoryNo,
        r.tax,
        r.disposalIncrease,
        r.disposalDecrease,
        r.planDifference,
      ]),
    ).toEqual([
      // 6135,50 × 10 %; 5 months of the plan (08–12) not yet posted.
      ['1', '613.55', null, null, '613.55'],
      // 04–12: 9 × 50 €.
      ['2', '450.00', null, null, '166.65'],
      // 03–05 (out of the tax plan from 01.06): 3 × 25 €; book value 400, tax value 525.
      ['3', '75.00', '400.00', '525.00', null],
    ]);
  });
});
