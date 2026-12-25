/** Account → SAF-T mapping and readiness (phase 8 step 3, ADR-0055). */
import { randomUUID } from 'node:crypto';
import { SAFT_VAT_TAX_CODE } from '@kantora/domain';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applySaftSuggestions,
  saftMapping,
  saftReadinessFor,
  setAccountSaft,
} from './saft-mapping';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

const YEAR = new Date().getFullYear();
type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
let other: Ctx;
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
      (await c.query<{ id: string }>(`SELECT app.register_office($1) AS id`, [name])).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company($1) AS id`, [name])).rows[0]!.id,
  );
  return { userId, officeId, companyId };
}

beforeAll(async () => {
  owner = await company('SAF-T съпоставяне');
  other = await company('Друга фирма');
  await withTenant(app, owner, async (c) => {
    for (const [code, postable] of [
      ['411', true],
      ['4532', true],
      ['602', true],
      ['60', false],
      ['1110', true],
    ] as const) {
      const r = await c.query<{ id: string }>(
        `INSERT INTO app.account (office_id, company_id, code, name, is_postable)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [owner.officeId, owner.companyId, code, `Сметка ${code}`, postable],
      );
      acc[code] = r.rows[0]!.id;
    }
  });
});

describe('SAF-T account mapping', () => {
  it('suggests codes by number and lets the accountant choose for 602', async () => {
    const { rows } = await withTenant(app, owner, (c) => saftMapping(c, '1.0.3'));
    const by = Object.fromEntries(rows.map((r) => [r.code, r]));
    expect(by['411']!.suggestion).toEqual({ kind: 'match', code: '411' });
    expect(by['4532']!.suggestion).toEqual({ kind: 'match', code: '4532' });
    expect(by['602']!.suggestion.kind).toBe('choose');
    expect(by['602']!.suggestion.kind === 'choose' && by['602']!.suggestion.options).toContain(
      '60201',
    );
    // 1110 starts with NRA 111 (законови резерви): only a suggestion, shown for review.
    expect(by['1110']!.suggestion).toEqual({ kind: 'match', code: '111' });
    expect(by['411']!.suggestedType).toBe('Bifunctional');
  });

  it('fills only single matches and leaves choices and mapped accounts alone', async () => {
    await withTenant(app, owner, (c) => setAccountSaft(c, acc['1110']!, '101', 'Passive'));
    const n = await withTenant(app, owner, (c) => applySaftSuggestions(c, '1.0.3'));
    expect(n).toBe(2); // 411 and 4532
    const { rows } = await withTenant(app, owner, (c) => saftMapping(c, '1.0.3'));
    const by = Object.fromEntries(rows.map((r) => [r.code, r]));
    expect(by['411']).toMatchObject({ saftCode: '411', saftType: 'Bifunctional' });
    expect(by['4532']).toMatchObject({
      saftCode: '4532',
      saftCodeName: expect.stringMatching(/продажбите/),
    });
    expect(by['1110']).toMatchObject({ saftCode: '101', saftType: 'Passive' });
    expect(by['602']!.saftCode).toBeNull();
  });

  it('the database refuses a code that is not in the nomenclature (602)', async () => {
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`UPDATE app.account SET saft_account_code = '602' WHERE id = $1`, [acc['602']]),
      ),
    ).rejects.toThrow(/няма в номенклатурата/);
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`UPDATE app.account SET saft_account_type = 'Activ' WHERE id = $1`, [acc['602']]),
      ),
    ).rejects.toThrow(/check constraint/);
  });

  it('another company cannot see or change these accounts', async () => {
    const changed = await withTenant(app, other, (c) =>
      setAccountSaft(c, acc['602']!, '60201', 'Active'),
    );
    expect(changed).toBe(false);
    const { rows } = await withTenant(app, other, (c) => saftMapping(c, '1.0.3'));
    expect(rows).toEqual([]);
  });

  it('readiness lists what is missing, then nothing once mapped', async () => {
    const from = `${YEAR}-12-01`;
    const to = `${YEAR}-12-31`;
    const before = await withTenant(app, owner, (c) => saftReadinessFor(c, from, to));
    expect(before.version).toBe(YEAR >= 2026 ? '1.0.3' : null);
    const codes = before.issues.map((i) => `${i.severity}:${i.code}`);
    expect(codes).toContain('error:company_eik');
    expect(codes).toContain('error:account_code_missing'); // 602
    expect(codes).toContain('warning:account_code_missing'); // group 60

    await withTenant(app, owner, async (c) => {
      await c.query(`UPDATE app.company SET eik = '999900011' WHERE id = $1`, [owner.companyId]);
      await setAccountSaft(c, acc['602']!, '60201', 'Active');
      await setAccountSaft(c, acc['60']!, '60201', 'Active');
    });
    const after = await withTenant(app, owner, (c) => saftReadinessFor(c, from, to));
    // The chart is ready; the header data of the file (ADR-0057) is still missing.
    expect(after.issues.map((i) => i.code)).toEqual(['company_profile', 'company_bank']);
  });

  it('every VAT treatment maps to a TAX-IMP code of the loaded version', async () => {
    const r = await app.query<{ code: string }>(
      `SELECT code FROM app.saft_nomenclature WHERE version = '1.0.3' AND kind = 'tax' AND code = ANY($1)`,
      [Object.values(SAFT_VAT_TAX_CODE)],
    );
    expect(r.rows.map((x) => x.code).sort()).toEqual(Object.values(SAFT_VAT_TAX_CODE).sort());
  });
});
