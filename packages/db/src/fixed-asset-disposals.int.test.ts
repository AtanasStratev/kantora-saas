/**
 * Disposal of an asset in the DATABASE (migration 20261220100000, ADR-0035): the entry at
 * the plan's values up to the month of the disposal; the month itself is accrued as usual
 * and the asset's accounts come to zero; the asset is locked; no accrual after the month;
 * undo by reversal; locked periods, roles and isolation. Names and numbers are fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAssetGroup, saveAssetSettings } from './assets';
import { depreciationPreview, postDepreciation } from './depreciation';
import { assetDisposals, disposalPreview, disposeAsset, undoDisposal } from './disposals';
import {
  addAssetChange,
  assetPlans,
  createFixedAsset,
  updateFixedAsset,
  type FixedAssetInput,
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

/** Debit minus credit on an account in the posted entries. */
async function balance(code: string): Promise<string> {
  return withTenant(
    app,
    owner,
    async (c) =>
      (
        await c.query<{ b: string }>(
          `SELECT coalesce(sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END), 0)::numeric(19,2)::text AS b
           FROM app.journal_line l JOIN app.journal_entry e ON e.id = l.entry_id
           WHERE e.status = 'posted' AND l.account_id = $1`,
          [acc[code]],
        )
      ).rows[0]!.b,
  );
}

async function lock(id: string, on: boolean) {
  await withTenant(app, owner, (c) =>
    on
      ? c.query('UPDATE app.period SET locked_at = now(), locked_by = $2 WHERE id = $1', [
          id,
          owner.userId,
        ])
      : c.query('UPDATE app.period SET locked_at = NULL, locked_by = NULL WHERE id = $1', [id]),
  );
}

let base: FixedAssetInput;
const sale = { kind: 'sale' as const, accountId: null, document: 'Фактура 12/10.09.2026' };

beforeAll(async () => {
  owner = await company('Отписване ООД');
  await withTenant(app, owner, async (c) => {
    for (const code of ['204', '2414', '603', '699', '609']) {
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
  // 1200 € from 04.2026 over 36 months: 33,33 € a month; tax 50 % from 04.2026.
  base = {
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
  };
  const a = await createFixedAsset(app, owner, base);
  if (!a.ok) throw new Error('asset');
  laptop = a.id;
  // The purchase, as the invoice would post it: Дт 204 / Кт 609 (a stand-in account).
  await withTenant(app, owner, async (c) => {
    const p = await period(owner, 2026, 3);
    const e = (
      await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, '2026-03-10', 'Покупка', $4) RETURNING id`,
        [owner.officeId, owner.companyId, p, owner.userId],
      )
    ).rows[0]!.id;
    let n = 0;
    for (const [code, side] of [
      ['204', 'D'],
      ['609', 'C'],
    ] as const) {
      await c.query(
        `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount)
         VALUES ($1, $2, $3, $4, $5, $6, '1200.00')`,
        [owner.officeId, owner.companyId, e, ++n, acc[code], side],
      );
    }
    await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [e]);
  });
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('disposal of an asset (ADR-0035)', () => {
  it('previews the values up to the month of the disposal and the tax side', async () => {
    const p = await disposalPreview(app, owner, laptop, 'sale', '2026-09-10');
    expect(p).toMatchObject({
      ok: true,
      values: {
        currency: 'EUR',
        end: { cost: '1200.00', accumulated: '199.98', bookValue: '1000.02' },
        fullyDepreciated: false,
        // Tax: 04–08.2026, 5 × 50 €; out of the tax plan from the start of 09.2026.
        tax: {
          writeOff: { year: 2026, month: 9, taxValue: '950.00' },
          increase: '1000.02',
          decrease: '950.00',
          shortageException: false,
        },
      },
    });
  });

  it('posts the write-off; the month is accrued as usual and the accounts come to zero', async () => {
    const jun = await period(owner, 2026, 6);
    expect(await postDepreciation(app, owner, jun)).toMatchObject({ ok: true, total: '99.99' });
    const may = await period(owner, 2026, 5);
    await lock(may, true);
    expect(await disposeAsset(app, owner, laptop, { ...sale, date: '2026-05-10' })).toEqual({
      ok: false,
      error: 'Периодът е заключен: отписване в него не се записва.',
    });
    await lock(may, false);

    const r = await disposeAsset(app, owner, laptop, { ...sale, date: '2026-09-10' });
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    const lines = await withTenant(
      app,
      owner,
      async (c) =>
        (
          await c.query<{ code: string; side: string; amount: string }>(
            `SELECT a.code, l.side, l.amount::text FROM app.journal_line l
             JOIN app.account a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.line_no`,
            [r.entryId],
          )
        ).rows,
    );
    expect(lines).toEqual([
      { code: '2414', side: 'D', amount: '199.98' },
      { code: '699', side: 'D', amount: '1000.02' },
      { code: '204', side: 'C', amount: '1200.00' },
    ]);
    expect(await disposeAsset(app, owner, laptop, { ...sale, date: '2026-09-11' })).toEqual({
      ok: false,
      error: 'Активът вече е отписан.',
    });

    // September is still charged (07–09.2026, caught up); October has nothing.
    const sep = await period(owner, 2026, 9);
    expect((await depreciationPreview(app, owner, sep))?.lines).toEqual([
      expect.objectContaining({ amount: '99.99', months: 3 }),
    ]);
    expect(await postDepreciation(app, owner, sep)).toMatchObject({ ok: true });
    const oct = await period(owner, 2026, 10);
    expect((await depreciationPreview(app, owner, oct))?.lines).toEqual([]);
    expect(await balance('204')).toBe('0.00');
    expect(await balance('2414')).toBe('0.00');
    expect(await balance('699')).toBe('1000.02');

    const plans = await assetPlans(app, owner, laptop);
    expect(plans?.asset.disposedOn).toBe('2026-09-10');
    expect(plans?.accounting.months.at(-1)).toMatchObject({ year: 2026, month: 9 });
    expect(plans?.tax.ok && plans.tax.plan.years.map((y) => [y.year, y.amount])).toEqual([
      [2026, '250.00'],
    ]);
  });

  it('a disposed asset is locked: no corrections, no changes', async () => {
    expect(await updateFixedAsset(app, owner, laptop, { ...base, name: 'Лаптоп 2' })).toEqual({
      ok: false,
      error: 'Активът е отписан: за поправка първо отменете отписването.',
    });
    expect(
      await addAssetChange(app, owner, laptop, {
        kind: 'suspend',
        date: '2026-10-01',
        document: null,
      }),
    ).toEqual({ ok: false, error: 'Активът е отписан: за промяна първо отменете отписването.' });
  });

  it('undo by reversal; no disposal before an accrued month', async () => {
    const [d] = await assetDisposals(app, owner, laptop);
    expect(d).toMatchObject({ kind: 'sale', date: '2026-09-10', reversedBy: null });
    const u = await undoDisposal(app, owner, d!.id);
    expect(u).toMatchObject({ ok: true });
    expect(await undoDisposal(app, owner, d!.id)).toEqual({
      ok: false,
      error: 'Отписването вече е отменено.',
    });
    expect(await balance('204')).toBe('1200.00');
    expect((await assetPlans(app, owner, laptop))?.asset.disposedOn).toBeNull();
    // September is accrued: a disposal in August would leave it charged.
    expect(await disposeAsset(app, owner, laptop, { ...sale, date: '2026-08-20' })).toEqual({
      ok: false,
      error:
        'Амортизацията на актива е начислена до 09.2026: първо отменете начисленията след месеца на отписването.',
    });
    // Scrapped in October against another account: 10 months charged by then.
    const s = await disposeAsset(app, owner, laptop, {
      kind: 'scrap',
      date: '2026-10-31',
      accountId: acc['609']!,
      document: 'Протокол за брак 3',
    });
    expect(s).toMatchObject({
      ok: true,
      values: { end: { accumulated: '233.31', bookValue: '966.69' } },
    });
    expect((await assetDisposals(app, owner, laptop)).map((x) => x.reversedBy !== null)).toEqual([
      false,
      true,
    ]);
  });

  it('roles and isolation', async () => {
    const ro = await member('read_only');
    const live = (await assetDisposals(app, owner, laptop)).find((d) => d.reversedBy === null)!;
    expect(await undoDisposal(app, ro, live.id)).toMatchObject({ ok: false });
    expect(await undoDisposal(app, owner, live.id)).toMatchObject({ ok: true });
    expect(await disposeAsset(app, ro, laptop, { ...sale, date: '2026-11-10' })).toEqual({
      ok: false,
      error: 'Нямате право да отписвате активи.',
    });
    const other = await company('Чужда ООД');
    const n = await withTenant(
      app,
      other,
      async (c) =>
        (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM app.fixed_asset_disposal'))
          .rows[0]!.n,
    );
    expect(n).toBe(0);
    expect(await disposalPreview(app, other, laptop, 'sale', '2026-11-10')).toEqual({
      ok: false,
      error: 'Активът не е намерен.',
    });
  });
});
