/**
 * Advance relief for children (migration 20261224190000, ADR-0052): the declaration, the
 * monthly tax and who sees it. All identifiers fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  childReliefDeclarations,
  deleteChildReliefDeclaration,
  saveChildReliefDeclaration,
} from './child-relief';
import { createContract, createEmployee } from './employees';
import { parseFieldKeys } from './field-crypto';
import { payPreview, savePayrollSetting } from './payroll-preview';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const key = () => randomBytes(32).toString('base64');
const keys = parseFieldKeys(`v1:${key()}`, 'v1', key());
const TODAY = '2026-12-18';

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;

async function newUser() {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  return userId;
}

async function company(): Promise<Ctx> {
  const userId = await newUser();
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('ТРЗ') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company('Заплати ООД') AS id`)).rows[0]!.id,
  );
  return { userId, officeId, companyId };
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

beforeAll(async () => {
  owner = await company();
  await withTenant(app, owner, async (c) => {
    for (;;) {
      const y = (
        await c.query<{ max: number | null }>('SELECT max(year) AS max FROM app.fiscal_year')
      ).rows[0]!;
      if ((y.max ?? 9999) < 2026)
        await c.query('SELECT app.add_fiscal_year($1)', [(y.max ?? 0) + 1]);
      else break;
    }
  });
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('advance relief for children (ADR-0052)', () => {
  let anna = '';
  let contract = '';
  const tax = async (month: number) => {
    const r = await payPreview(app, owner, keys, anna, contract, 2026, month);
    if (!r.ok) throw new Error(r.error);
    return {
      tax: r.result.tax,
      base: r.result.taxBase,
      relief: r.result.lines.find((l) => l.code === 'child_relief')?.amount,
    };
  };

  it('from the month of the declaration the tax is lower; the tax base stays', async () => {
    await savePayrollSetting(app, owner, { activityRow: '70', kidDivision: '69' });
    const e = await createEmployee(
      app,
      owner,
      keys,
      {
        fullName: 'Анна Майка',
        idKind: 'egn',
        personId: '9999000071',
        birthDate: '1985-03-01',
        address: '',
        iban: '',
      },
      TODAY,
    );
    if (!e.ok) throw new Error(e.error);
    anna = e.id;
    const k = await createContract(app, owner, keys, anna, {
      kind: 'labor',
      number: '1/2026',
      signedOn: '2026-01-02',
      startDate: '2026-01-05',
      endDate: null,
      term: {
        positionName: 'Счетоводител',
        positionCode: '24111001',
        salary: '2000',
        hoursPerDay: '8',
      },
    });
    if (!k.ok) throw new Error(k.error);
    contract = k.id;
    expect(
      await saveChildReliefDeclaration(app, owner, anna, {
        declaredOn: '2026-03-10',
        children: 0,
        disabledChildren: 0,
      }),
    ).toEqual({
      ok: false,
      error: 'Посочете поне едно дете; датата е в годината на декларацията.',
    });
    expect(
      (
        await saveChildReliefDeclaration(app, owner, anna, {
          declaredOn: '2025-12-10',
          children: 1,
          disabledChildren: 0,
        })
      ).ok,
    ).toBe(false);
    expect(
      await saveChildReliefDeclaration(app, owner, anna, {
        declaredOn: '2026-03-10',
        children: 1,
        disabledChildren: 0,
      }),
    ).toEqual({ ok: true });

    const feb = await tax(2);
    expect(feb.relief).toBeUndefined();
    const mar = await tax(3);
    expect(mar.base).toBe(feb.base);
    expect(mar.relief).toBe('255.65');
    // 10 % of 255.65 = 25.565 → the tax is lower by about 25.57 (rounding of the month)
    const diff = Number(feb.tax) * 100 - Number(mar.tax) * 100;
    expect(Math.round(diff)).toBeGreaterThanOrEqual(2556);
    expect(Math.round(diff)).toBeLessThanOrEqual(2557);
  });

  it('2027: a new declaration, the amounts and the article of ЗДДФЛ', async () => {
    const jan = async () => {
      const r = await payPreview(app, owner, keys, anna, contract, 2027, 1);
      if (!r.ok) throw new Error(r.error);
      return r.result;
    };
    // The declaration of 2026 does not go over to the next year.
    expect((await jan()).lines.some((l) => l.code === 'child_relief')).toBe(false);
    const declare = (children: number, disabledChildren: number) =>
      saveChildReliefDeclaration(app, owner, anna, {
        declaredOn: '2027-01-04',
        children,
        disabledChildren,
      });
    expect(await declare(1, 0)).toEqual({ ok: true });
    const one = await jan();
    expect(one.taxBase).toBe('1724.40');
    const line = one.lines.find((l) => l.code === 'child_relief');
    expect(line?.amount).toBe('416.66');
    expect(line?.basis).toContain('ЗДДФЛ, чл. 22г¹, ал. 1, т. 1: 1 дете');
    // 1724.40 − 416.66 = 1307.74 → 130.774 → 130.77
    expect(one.tax).toBe('130.77');
    // 1250 + 1000 = 2250, more than the base: the whole base and no tax.
    expect(await declare(3, 1)).toEqual({ ok: true });
    const three = await jan();
    expect(three.lines.find((l) => l.code === 'child_relief')?.amount).toBe('1724.40');
    expect(three.tax).toBe('0.00');
    expect(await deleteChildReliefDeclaration(app, owner, anna, 2027)).toEqual({ ok: true });
  });

  it('only payroll sees and changes it; withdrawing it removes the relief', async () => {
    const chief = await member('chief_accountant');
    expect(await childReliefDeclarations(app, chief, anna)).toEqual([]);
    expect(
      (
        await saveChildReliefDeclaration(app, chief, anna, {
          declaredOn: '2026-04-01',
          children: 2,
          disabledChildren: 0,
        })
      ).ok,
    ).toBe(false);
    expect(await childReliefDeclarations(app, owner, anna)).toEqual([
      { year: 2026, declaredOn: '2026-03-10', children: 1, disabledChildren: 0 },
    ]);
    expect(await deleteChildReliefDeclaration(app, owner, anna, 2026)).toEqual({ ok: true });
    expect((await tax(3)).relief).toBeUndefined();
  });
});
