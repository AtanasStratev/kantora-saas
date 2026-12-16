/**
 * Fixed asset settings in the DATABASE (migration 20261217120000, ADR-0030): asset groups
 * with their accounts and defaults, the company's asset policy, the checks, the audit trail,
 * roles and isolation. Names are fictitious.
 */
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assetGroups,
  assetSettings,
  createAssetGroup,
  saveAssetSettings,
  updateAssetGroup,
  type AssetGroupInput,
} from './assets';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });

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
      (await c.query<{ id: string }>(`SELECT app.register_office('ДМА') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company('ДМА ООД') AS id`)).rows[0]!.id,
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
    for (const code of ['204', '2414', '603', '699', '205']) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`],
        )
      ).rows[0]!.id;
    }
  });
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

const group = (over: Partial<AssetGroupInput> = {}): AssetGroupInput => ({
  name: 'Компютри',
  kind: 'tangible',
  assetAccountId: acc['204']!,
  depreciationAccountId: acc['2414']!,
  expenseAccountId: acc['603']!,
  taxCategory: 4,
  usefulLifeMonths: 36,
  ...over,
});

describe('fixed asset settings (ADR-0030)', () => {
  it('creates a group, lists it with its accounts, and changes it', async () => {
    const r = await createAssetGroup(app, owner, group());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    let [g] = await assetGroups(app, owner);
    expect(g).toMatchObject({
      name: 'Компютри',
      kind: 'tangible',
      assetAccountLabel: '204 Сметка 204',
      depreciationAccountLabel: '2414 Сметка 2414',
      expenseAccountLabel: '603 Сметка 603',
      taxCategory: 4,
      usefulLifeMonths: 36,
      isActive: true,
    });
    const u = await updateAssetGroup(app, owner, r.id, {
      ...group({ usefulLifeMonths: 48, taxCategory: null }),
      isActive: false,
    });
    expect(u.ok).toBe(true);
    [g] = await assetGroups(app, owner);
    expect(g).toMatchObject({ usefulLifeMonths: 48, taxCategory: null, isActive: false });
    const audit = await admin.query(
      `SELECT action FROM app.audit_log WHERE table_name = 'asset_group' AND row_pk->>'id' = $1 ORDER BY id`,
      [r.id],
    );
    expect(audit.rows.map((a: { action: string }) => a.action)).toEqual(['INSERT', 'UPDATE']);
  });

  it('refuses a duplicate name, the same account twice, and a category outside I–VII', async () => {
    expect(await createAssetGroup(app, owner, group())).toEqual({
      ok: false,
      error: 'Вече има група с това наименование.',
    });
    expect(
      await createAssetGroup(app, owner, group({ name: 'Х', expenseAccountId: acc['2414']! })),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/различни/) });
    await expect(
      createAssetGroup(app, owner, group({ name: 'Y', taxCategory: 8 as never })),
    ).resolves.toMatchObject({ ok: false });
  });

  it('refuses an account of another company', async () => {
    const other = await company();
    const foreign = await withTenant(
      app,
      other,
      async (c) =>
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, '204', 'Чужда') RETURNING id`,
            [other.officeId, other.companyId],
          )
        ).rows[0]!.id,
    );
    expect(
      await createAssetGroup(app, owner, group({ name: 'Чужда', assetAccountId: foreign })),
    ).toMatchObject({ ok: false, error: 'Сметката не е от сметкоплана на фирмата.' });
  });

  it('keeps the asset policy: threshold, start of tax depreciation, disposal account', async () => {
    expect(await assetSettings(app, owner)).toEqual({
      materialityThreshold: null,
      taxStart: null,
      disposalAccountId: null,
    });
    const s = {
      materialityThreshold: '500.00',
      taxStart: 'next_month' as const,
      disposalAccountId: acc['699']!,
    };
    expect(await saveAssetSettings(app, owner, s)).toEqual({ ok: true });
    expect(await assetSettings(app, owner)).toEqual(s);
    expect(
      await saveAssetSettings(app, owner, { ...s, materialityThreshold: '500.005' }),
    ).toMatchObject({
      ok: false,
    });
    expect(await saveAssetSettings(app, owner, { ...s, materialityThreshold: '0' })).toMatchObject({
      ok: false,
    });
    expect((await assetSettings(app, owner)).materialityThreshold).toBe('500.00');
  });

  it('roles and isolation: an accountant cannot change, payroll and another office see nothing', async () => {
    const accountant = await member('accountant');
    expect((await assetGroups(app, accountant)).length).toBeGreaterThan(0);
    expect((await createAssetGroup(app, accountant, group({ name: 'Счетоводител' }))).ok).toBe(
      false,
    );
    expect(
      (
        await saveAssetSettings(app, accountant, {
          materialityThreshold: null,
          taxStart: null,
          disposalAccountId: null,
        })
      ).ok,
    ).toBe(false);
    expect(await assetGroups(app, await member('payroll'))).toEqual([]);
    const other = await company();
    expect(await assetGroups(app, { ...other, companyId: owner.companyId })).toEqual([]);
    expect(await assetSettings(app, { ...other, companyId: owner.companyId })).toEqual({
      materialityThreshold: null,
      taxStart: null,
      disposalAccountId: null,
    });
  });
});
