/**
 * The fixed asset register in the DATABASE (migration 20261218100000, ADR-0031): the
 * group's accounts copied by the database and kept when the group changes, the currency by
 * the acquisition year, the ЗКПО value threshold for a tax category, the checks, the audit
 * trail, roles and isolation. Names and numbers are fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAssetGroup,
  saveAssetSettings,
  updateAssetGroup,
  type AssetGroupInput,
} from './assets';
import {
  createFixedAsset,
  fixedAsset,
  fixedAssets,
  nextInventoryNo,
  updateFixedAsset,
  type FixedAssetInput,
} from './fixed-assets';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
let computers: string;
let cars: string;
let groupInput: AssetGroupInput;

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
const acc: Record<string, string> = {};

async function company(): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Регистър') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company('Регистър ООД') AS id`)).rows[0]!
        .id,
  );
  return { userId, officeId, companyId };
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

beforeAll(async () => {
  owner = await company();
  await withTenant(app, owner, async (c) => {
    for (const code of ['204', '2414', '603', '205', '2415', '2049']) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`],
        )
      ).rows[0]!.id;
    }
  });
  groupInput = {
    name: 'Компютри',
    kind: 'tangible',
    assetAccountId: acc['204']!,
    depreciationAccountId: acc['2414']!,
    expenseAccountId: acc['603']!,
    taxCategory: 4,
    usefulLifeMonths: 36,
  };
  const g = await createAssetGroup(app, owner, groupInput);
  const h = await createAssetGroup(app, owner, {
    ...groupInput,
    name: 'Автомобили',
    assetAccountId: acc['205']!,
    depreciationAccountId: acc['2415']!,
    taxCategory: 5,
  });
  if (!g.ok || !h.ok) throw new Error('groups');
  computers = g.id;
  cars = h.id;
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

const asset = (over: Partial<FixedAssetInput> = {}): FixedAssetInput => ({
  inventoryNo: '1',
  name: 'Лаптоп',
  groupId: computers,
  acquisitionDate: '2026-03-10',
  putInUseDate: '2026-03-15',
  cost: '1200.00',
  residualValue: '0',
  usefulLifeMonths: 36,
  taxCategory: 4,
  document: 'Фактура 100/10.03.2026',
  counterpartyId: null,
  ...over,
});

describe('fixed asset register (ADR-0031)', () => {
  it('registers an asset with its group accounts, in euro for 2026', async () => {
    expect(await nextInventoryNo(app, owner)).toBe('1');
    const r = await createFixedAsset(app, owner, asset());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(await fixedAsset(app, owner, r.id)).toMatchObject({
      inventoryNo: '1',
      currency: 'EUR',
      cost: '1200.00',
      groupName: 'Компютри',
      kind: 'tangible',
      assetAccountLabel: '204 Сметка 204',
      depreciationAccountLabel: '2414 Сметка 2414',
      expenseAccountLabel: '603 Сметка 603',
    });
    expect(await nextInventoryNo(app, owner)).toBe('2');
    const audit = await admin.query(
      `SELECT action FROM app.audit_log WHERE table_name = 'fixed_asset' AND row_pk->>'id' = $1`,
      [r.id],
    );
    expect(audit.rows).toHaveLength(1);
  });

  it('a 2025 asset is in leva; the database refuses a currency of the wrong era', async () => {
    const r = await createFixedAsset(
      app,
      owner,
      asset({
        inventoryNo: '2',
        acquisitionDate: '2025-06-01',
        putInUseDate: '2025-06-01',
        cost: '2000.00',
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((await fixedAsset(app, owner, r.id))?.currency).toBe('BGN');
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`UPDATE app.fixed_asset SET currency = 'EUR' WHERE id = $1`, [r.id]),
      ),
    ).rejects.toThrow(/fixed_asset_currency_by_era/);
  });

  it('keeps its accounts when the group changes; takes the new ones when moved to another group', async () => {
    const r = await createFixedAsset(app, owner, asset({ inventoryNo: '3', name: 'Монитор' }));
    if (!r.ok) throw new Error(r.error);
    expect(
      (
        await updateAssetGroup(app, owner, computers, {
          ...groupInput,
          assetAccountId: acc['2049']!,
          isActive: true,
        })
      ).ok,
    ).toBe(true);
    expect((await fixedAsset(app, owner, r.id))?.assetAccountLabel).toBe('204 Сметка 204');
    // The client cannot set the accounts directly.
    await withTenant(app, owner, (c) =>
      c.query(`UPDATE app.fixed_asset SET asset_account_id = $2 WHERE id = $1`, [r.id, acc['603']]),
    );
    expect((await fixedAsset(app, owner, r.id))?.assetAccountLabel).toBe('204 Сметка 204');
    const moved = await updateFixedAsset(
      app,
      owner,
      r.id,
      asset({ inventoryNo: '3', name: 'Монитор', groupId: cars, taxCategory: 5 }),
    );
    expect(moved.ok).toBe(true);
    expect((await fixedAsset(app, owner, r.id))?.assetAccountLabel).toBe('205 Сметка 205');
    // A new asset takes the group's current accounts.
    const n = await createFixedAsset(app, owner, asset({ inventoryNo: '4' }));
    if (!n.ok) throw new Error(n.error);
    expect((await fixedAsset(app, owner, n.id))?.assetAccountLabel).toBe('2049 Сметка 2049');
    await updateAssetGroup(app, owner, computers, { ...groupInput, isActive: true });
  });

  it('ЗКПО чл. 50: a tax category needs the value threshold; the lower policy threshold counts', async () => {
    // 2026: 700 лв. = 357,90 €.
    expect(
      await createFixedAsset(app, owner, asset({ inventoryNo: '5', cost: '357.89' })),
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/под прага/),
    });
    expect(
      (await createFixedAsset(app, owner, asset({ inventoryNo: '5', cost: '357.90' }))).ok,
    ).toBe(true);
    expect(
      (
        await createFixedAsset(
          app,
          owner,
          asset({ inventoryNo: '6', cost: '300.00', taxCategory: null }),
        )
      ).ok,
    ).toBe(true);
    // 2027: 1000 €, unless the policy threshold is lower.
    const y27 = { acquisitionDate: '2027-02-01', putInUseDate: '2027-02-01' };
    expect(
      (await createFixedAsset(app, owner, asset({ inventoryNo: '7', cost: '800.00', ...y27 }))).ok,
    ).toBe(false);
    expect(
      (
        await saveAssetSettings(app, owner, {
          materialityThreshold: '500.00',
          taxStart: 'same_month',
          disposalAccountId: null,
        })
      ).ok,
    ).toBe(true);
    expect(
      (await createFixedAsset(app, owner, asset({ inventoryNo: '7', cost: '800.00', ...y27 }))).ok,
    ).toBe(true);
  });

  it('refuses a taken number, a residual value over the cost, use before acquisition, an inactive group', async () => {
    expect(await createFixedAsset(app, owner, asset())).toEqual({
      ok: false,
      error: 'Този инвентарен номер вече е зает.',
    });
    expect(
      (await createFixedAsset(app, owner, asset({ inventoryNo: '8', residualValue: '1200.00' })))
        .ok,
    ).toBe(false);
    expect(
      (await createFixedAsset(app, owner, asset({ inventoryNo: '8', putInUseDate: '2026-03-01' })))
        .ok,
    ).toBe(false);
    expect(
      (await createFixedAsset(app, owner, asset({ inventoryNo: '8', cost: '1200.005' }))).ok,
    ).toBe(false);
    await updateAssetGroup(app, owner, computers, { ...groupInput, isActive: false });
    expect(await createFixedAsset(app, owner, asset({ inventoryNo: '8' }))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/неактивна/),
    });
    await updateAssetGroup(app, owner, computers, { ...groupInput, isActive: true });
  });

  it('lists the register by number and by group', async () => {
    const all = await fixedAssets(app, owner);
    expect(all.map((a) => a.inventoryNo)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    expect((await fixedAssets(app, owner, { groupId: cars })).map((a) => a.inventoryNo)).toEqual([
      '3',
    ]);
  });

  it('roles and isolation: an accountant registers, read-only cannot, payroll and another office see nothing', async () => {
    expect(
      (await createFixedAsset(app, await member('accountant'), asset({ inventoryNo: '20' }))).ok,
    ).toBe(true);
    expect(
      (await createFixedAsset(app, await member('read_only'), asset({ inventoryNo: '21' }))).ok,
    ).toBe(false);
    expect(await fixedAssets(app, await member('payroll'))).toEqual([]);
    const other = await company();
    expect(await fixedAssets(app, { ...other, companyId: owner.companyId })).toEqual([]);
    await expect(
      withTenant(app, owner, (c) => c.query('DELETE FROM app.fixed_asset')),
    ).rejects.toThrow(/permission denied/);
  });
});
