/**
 * Annual tax equalisation (migration 20261224170000, ADR-0051): the year from the approved
 * registers, what each person gave, versions, the ledger on 31 January and its reconciliation
 * (CLAUDE.md rule 5). All identifiers fictitious; account codes are test data.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMPTY_EQUALISATION_INPUT } from '@kantora/domain';
import { createContract, createEmployee } from './employees';
import { parseFieldKeys } from './field-crypto';
import { savePayrollPostingSettings } from './payroll-posting';
import { savePayrollSetting } from './payroll-preview';
import { approvePayrollRun, calculatePayrollRun, payrollRun } from './payroll-runs';
import { trialBalance } from './reports';
import {
  approveTaxEqualisation,
  calculateTaxEqualisation,
  equalisationPeople,
  postTaxEqualisation,
  saveEqualisationInput,
  taxEqualisation,
  taxEqualisationPostingQueue,
  taxEqualisations,
} from './tax-equalisation';
import { withTenant, withUser, type TenantContext } from './tenant';
import { startCompanyIn } from './test-year';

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
  await startCompanyIn(admin, companyId, 2026);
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

const acc: Record<string, string> = {};
let anna = '';
let chief: Ctx;

const person = async (fullName: string, personId: string) => {
  const e = await createEmployee(
    app,
    owner,
    keys,
    { fullName, idKind: 'egn', personId, birthDate: '1985-03-01', address: '', iban: '' },
    TODAY,
  );
  if (!e.ok) throw new Error(e.error);
  return e.id;
};
const labour = async (employeeId: string, number: string, start: string, end: string | null) => {
  const k = await createContract(app, owner, keys, employeeId, {
    kind: 'labor',
    number,
    signedOn: start,
    startDate: start,
    endDate: end,
    term: {
      positionName: 'Счетоводител',
      positionCode: '24111001',
      salary: '2000',
      hoursPerDay: '8',
    },
  });
  if (!k.ok) throw new Error(k.error);
};
const runMonth = async (month: number) => {
  const r = await calculatePayrollRun(app, owner, keys, 2026, month, '');
  if (!r.ok) throw new Error(JSON.stringify(r));
  expect(await approvePayrollRun(app, owner, keys, r.id)).toEqual({ ok: true });
  return r.id;
};
/** Sum of a line code over Anna's approved labour slips. */
const own = async (runs: string[]) => {
  let base = new Decimal(0);
  let tax = new Decimal(0);
  for (const id of runs) {
    const run = await payrollRun(app, owner, keys, id);
    for (const s of run?.slips ?? []) {
      if (s.employeeId !== anna || s.kind !== 'labor') continue;
      base = base.plus(s.lines.find((l) => l.code === 'tax_base')?.amount ?? 0);
      tax = tax.plus(s.tax);
    }
  }
  return { base, tax };
};
const turnover = async (code: string) => {
  const period = await withTenant(
    app,
    owner,
    async (c) =>
      (
        await c.query<{ id: string }>(
          `SELECT p.id FROM app.period p JOIN app.fiscal_year y ON y.id = p.fiscal_year_id
         WHERE y.year = 2027 AND p.month = 1`,
        )
      ).rows[0]!.id,
  );
  const tb = await trialBalance(app, chief, period, 1, 1);
  expect(tb.reconciled).toBe(true);
  const r = tb.rows.find((x) => x.code === code);
  return { d: r?.td ?? '0', c: r?.tc ?? '0' };
};

describe('annual tax equalisation (ADR-0051)', () => {
  let runs: string[] = [];
  let v1 = '';
  let v2 = '';

  it('needs the approved December register; only people employed on 31 December', async () => {
    chief = await member('chief_accountant');
    await savePayrollSetting(app, owner, { activityRow: '70', kidDivision: '69' });
    anna = await person('Анна Трудова', '9999000061');
    await labour(anna, '1/2026', '2026-11-02', null);
    const boris = await person('Борис Напуснал', '9999000062');
    await labour(boris, '2/2026', '2026-11-02', '2026-11-30');
    runs = [await runMonth(11)];
    expect(await calculateTaxEqualisation(app, owner, keys, 2026, '')).toEqual({
      ok: false,
      error: 'Първо одобрете ведомостта за декември 2026 г.',
    });
    runs.push(await runMonth(12));
    const people = await equalisationPeople(app, owner, keys, 2026);
    expect(people.map((p) => p.fullName)).toEqual(['Анна Трудова']);
  });

  it('the year with another employer and reliefs; the draft is recalculated; encrypted', async () => {
    const base = {
      ...EMPTY_EQUALISATION_INPUT,
      otherEmployerBase: '1000',
      otherEmployerTax: '100',
      voluntaryPension: '100',
      documentsOn: '2026-12-05',
      publicDebtsDeclared: true,
    };
    expect(
      (await saveEqualisationInput(app, owner, keys, 2026, anna, { ...base, children: 1 })).ok,
    ).toBe(true);
    // 2026 amounts from ЗДБРБ 2026, § 3 (migration 20261224180000): one child 3067.75 €.
    const kids = await calculateTaxEqualisation(app, owner, keys, 2026, '');
    if (!kids.ok) throw new Error(JSON.stringify(kids));
    const k = (await taxEqualisation(app, owner, keys, kids.id))?.lines[0];
    expect(k?.lines.find((l) => l.code === 'relief_children')?.amount).toBe('3067.75');
    expect(k?.reliefs).toBe('3167.75');

    expect((await saveEqualisationInput(app, owner, keys, 2026, anna, base)).ok).toBe(true);
    const r = await calculateTaxEqualisation(app, owner, keys, 2026, '');
    if (!r.ok) throw new Error(JSON.stringify(r));
    v1 = r.id;
    const d = await taxEqualisation(app, owner, keys, v1);
    const line = d?.lines[0];
    if (!line) throw new Error('no line');
    const o = await own(runs);
    const annualBase = o.base.plus(1000);
    expect(line.annualBase).toBe(annualBase.toFixed(2));
    expect(line.reliefs).toBe('100.00');
    const tax = annualBase.minus(100).times('0.1').toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    expect(line.annualTax).toBe(tax.toFixed(2));
    expect(line.difference).toBe(tax.minus(o.tax).minus(100).toFixed(2));
    // Below the base the person gets the tax on the relief back: 100 × 10 % = 10.
    expect(d?.totals.refund).toBe('10.00');
    const raw = await admin.query<{ data_enc: string }>(
      'SELECT data_enc FROM app.tax_equalisation_line WHERE equalisation_id = $1',
      [v1],
    );
    expect(raw.rows[0]?.data_enc).not.toContain('Анна');
    const inputs = await admin.query<{ data_enc: string }>(
      'SELECT data_enc FROM app.tax_equalisation_input WHERE employee_id = $1',
      [anna],
    );
    expect(inputs.rows[0]?.data_enc).not.toContain('1000');
  });

  it('roles: accountants see versions, not people; payroll does not post', async () => {
    expect(await approveTaxEqualisation(app, owner, keys, v1)).toEqual({ ok: true });
    expect(await taxEqualisations(app, chief, 2026)).toHaveLength(1);
    expect((await taxEqualisation(app, chief, keys, v1))?.lines).toEqual([]);
    // Without payroll rights the people and their data are not visible.
    expect(await equalisationPeople(app, chief, keys, 2026)).toEqual([]);
    const reader = await member('read_only');
    expect(await taxEqualisations(app, reader, 2026)).toEqual([]);
    const payroll = await member('payroll');
    expect((await postTaxEqualisation(app, payroll, v1)).ok).toBe(false);
    // Approved lines do not change.
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`DELETE FROM app.tax_equalisation_line WHERE equalisation_id = $1`, [v1]),
      ),
    ).rejects.toThrow('Одобрено изравняване не се променя');
  });

  it('posted on 31 January; the ledger reconciles', async () => {
    expect(await postTaxEqualisation(app, chief, v1)).toEqual({
      ok: false,
      error: 'Няма счетоводен период за януари 2027 г. Първо открийте годината.',
    });
    await withTenant(app, owner, async (c) => {
      await c.query('SELECT app.add_fiscal_year(2027)');
      for (const code of ['421', '454']) {
        acc[code] = (
          await c.query<{ id: string }>(
            `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id`,
            [owner.officeId, owner.companyId, code, `Сметка ${code}`],
          )
        ).rows[0]!.id;
      }
    });
    const none = await postTaxEqualisation(app, chief, v1);
    expect(!none.ok && none.error).toContain('Изберете сметки');
    const settings = {
      laborExpense: '',
      sickExpense: '',
      civilExpense: '',
      contributionExpense: '',
      personnelPayable: acc['421'] ?? '',
      civilPayable: '',
      dooPayable: '',
      upfPayable: '',
      healthPayable: '',
      taxPayable: acc['454'] ?? '',
    };
    expect(await savePayrollPostingSettings(app, chief, settings)).toEqual({ ok: true });
    const p = await postTaxEqualisation(app, chief, v1);
    if (!p.ok) throw new Error(p.error);
    const d = await taxEqualisation(app, owner, keys, v1);
    expect(d?.posted).toBe(true);
    // Refund: Дт tax / Кт personnel, equal to the register's total.
    expect(await turnover('454')).toEqual({ d: d?.totals.refund, c: '0' });
    expect(await turnover('421')).toEqual({ d: '0', c: d?.totals.refund });
  });

  it('a correction reverses the old entry and posts the new one', async () => {
    await saveEqualisationInput(app, owner, keys, 2026, anna, {
      ...EMPTY_EQUALISATION_INPUT,
      otherEmployerBase: '1000',
      otherEmployerTax: '90',
    });
    expect((await calculateTaxEqualisation(app, owner, keys, 2026, '')).ok).toBe(false);
    const r = await calculateTaxEqualisation(app, owner, keys, 2026, 'Поправена служебна бележка');
    if (!r.ok) throw new Error(JSON.stringify(r));
    v2 = r.id;
    expect(r.version).toBe(2);
    expect(await approveTaxEqualisation(app, owner, keys, v2)).toEqual({ ok: true });
    const q = await taxEqualisationPostingQueue(app, chief);
    expect(q.map((x) => [x.version, x.todo])).toEqual([
      [2, 'post'],
      [1, 'reverse'],
    ]);
    const p = await postTaxEqualisation(app, chief, v2);
    if (!p.ok) throw new Error(p.error);
    expect(p.reversed).toHaveLength(1);
    const d = await taxEqualisation(app, owner, keys, v2);
    // 10 % of the other employer's 1000 is 100; 90 withheld there → 10 to withhold.
    expect(d?.totals.withhold).toBe('10.00');
    const t421 = await turnover('421');
    const t454 = await turnover('454');
    // Net effect = version 2 only.
    expect(new Decimal(t454.c).minus(t454.d).toFixed(2)).toBe('10.00');
    expect(new Decimal(t421.d).minus(t421.c).toFixed(2)).toBe('10.00');
    expect((await taxEqualisationPostingQueue(app, chief)).every((x) => x.todo === null)).toBe(
      true,
    );
  });

  it('a locked January refuses changes', async () => {
    await withTenant(app, owner, (c) =>
      c.query(
        `UPDATE app.period p SET locked_at = now(), locked_by = $1
         FROM app.fiscal_year y WHERE y.id = p.fiscal_year_id AND y.year = 2027 AND p.month = 1`,
        [owner.userId],
      ),
    );
    const r = await calculateTaxEqualisation(app, owner, keys, 2026, 'Още една');
    expect(r).toEqual({
      ok: false,
      error: 'Периодът е заключен: изравняването не може да се променя.',
    });
    expect(
      await saveEqualisationInput(app, owner, keys, 2026, anna, EMPTY_EQUALISATION_INPUT),
    ).toEqual({
      ok: false,
      error: 'Периодът е заключен: данните за изравняването не се променят.',
    });
  });
});
