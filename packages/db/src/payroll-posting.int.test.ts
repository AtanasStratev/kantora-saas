/**
 * Posting the payroll register (migration 20261224160000, ADR-0050): the accounts are data;
 * an accountant posts the approved version as one entry; a correction reverses the old entry
 * and posts the new one; the general ledger reconciles with the register (CLAUDE.md rule 5).
 * All identifiers fictitious; account codes are test data, not defaults.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addCivilPayment } from './civil-payments';
import { createContract, createEmployee } from './employees';
import { parseFieldKeys } from './field-crypto';
import {
  payrollPostingQueue,
  payrollPostingSettings,
  postPayrollRun,
  savePayrollPostingSettings,
} from './payroll-posting';
import { savePayrollSetting } from './payroll-preview';
import { approvePayrollRun, calculatePayrollRun, payrollRun } from './payroll-runs';
import { trialBalance } from './reports';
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

const ROLES = {
  laborExpense: '604',
  sickExpense: '6049',
  civilExpense: '6041',
  contributionExpense: '605',
  personnelPayable: '421',
  civilPayable: '422',
  dooPayable: '4611',
  upfPayable: '4612',
  healthPayable: '4613',
  taxPayable: '454',
} as const;
const acc: Record<string, string> = {};
let chief: Ctx;
let marchPeriod = '';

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
let borisCivil = '';
const pay = (contractId: string, amount: string) =>
  addCivilPayment(app, owner, keys, contractId, {
    paidOn: '2026-03-31',
    amount,
    insuredElsewhere: false,
    otherInsurableIncome: '',
    selfInsuredDeclared: false,
    withholdQ4: false,
    documentNo: '',
  });

/** Closing balance of an account in March: debit minus credit. */
const balances = async () => {
  const tb = await trialBalance(app, chief, marchPeriod, 3, 3);
  const out: Record<string, Decimal> = {};
  for (const [role, code] of Object.entries(ROLES)) {
    const r = tb.rows.find((x) => x.code === code);
    out[role] = r ? new Decimal(r.cd).minus(r.cc).abs() : new Decimal(0);
  }
  return { tb, out };
};

describe('posting the payroll register (ADR-0050)', () => {
  let v1 = '';
  let v2 = '';

  it('setup: a labour contract and a civil contract in March, approved', async () => {
    chief = await member('chief_accountant');
    await withTenant(app, owner, async (c) => {
      for (const code of [...Object.values(ROLES), '411']) {
        acc[code] = (
          await c.query<{ id: string }>(
            `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty)
             VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [owner.officeId, owner.companyId, code, `Сметка ${code}`, code === '411'],
          )
        ).rows[0]!.id;
      }
      marchPeriod = (
        await c.query<{ id: string }>(
          `SELECT p.id FROM app.period p JOIN app.fiscal_year y ON y.id = p.fiscal_year_id
           WHERE y.year = 2026 AND p.month = 3`,
        )
      ).rows[0]!.id;
    });
    await savePayrollSetting(app, owner, { activityRow: '70', kidDivision: '69' });
    const a = await person('Анна Трудова', '9999000051');
    const k = await createContract(app, owner, keys, a, {
      kind: 'labor',
      number: '1/2026',
      signedOn: '2026-01-05',
      startDate: '2026-01-06',
      endDate: null,
      term: {
        positionName: 'Счетоводител',
        positionCode: '24111001',
        salary: '2000',
        hoursPerDay: '8',
      },
    });
    if (!k.ok) throw new Error(k.error);
    const b = await person('Борис Граждански', '9999000052');
    const g = await createContract(app, owner, keys, b, {
      kind: 'civil',
      number: 'ГД-1',
      signedOn: '2026-03-02',
      startDate: '2026-03-02',
      endDate: '2026-03-31',
      subject: 'Анализ',
      amount: '1000',
    });
    if (!g.ok) throw new Error(g.error);
    borisCivil = g.id;
    expect((await pay(borisCivil, '1000')).ok).toBe(true);
    const r = await calculatePayrollRun(app, owner, keys, 2026, 3, '');
    if (!r.ok) throw new Error(JSON.stringify(r));
    v1 = r.id;
    expect(await approvePayrollRun(app, owner, keys, v1)).toEqual({ ok: true });
  });

  it('settings: accounts with a counterparty are refused; payroll cannot change them', async () => {
    const all = Object.fromEntries(
      Object.entries(ROLES).map(([r, code]) => [r, acc[code] ?? '']),
    ) as Record<keyof typeof ROLES, string>;
    expect(
      await savePayrollPostingSettings(app, chief, { ...all, personnelPayable: acc['411'] ?? '' }),
    ).toEqual({
      ok: false,
      error:
        'Сметка 411 иска контрагент или обект, а статията от ведомостта е обобщена. Изберете сметка без тях (служителите не са контрагенти).',
    });
    const payroll = await member('payroll');
    expect((await savePayrollPostingSettings(app, payroll, all)).ok).toBe(false);
    // Without the settings nothing is posted.
    const none = await postPayrollRun(app, chief, v1);
    expect(none.ok).toBe(false);
    expect(!none.ok && none.error).toContain('Изберете сметки в настройките');
    expect(await savePayrollPostingSettings(app, chief, all)).toEqual({ ok: true });
    expect((await payrollPostingSettings(app, payroll)).laborExpense).toBe(acc['604']);
    // Payroll users do not post.
    expect((await postPayrollRun(app, payroll, v1)).ok).toBe(false);
  });

  it('one entry; the ledger reconciles with the register', async () => {
    const q = await payrollPostingQueue(app, chief);
    expect(q.map((x) => [x.version, x.todo])).toEqual([[1, 'post']]);
    const r = await postPayrollRun(app, chief, v1);
    if (!r.ok) throw new Error(r.error);
    expect(r.reversed).toEqual([]);
    expect(await postPayrollRun(app, chief, v1)).toEqual({
      ok: false,
      error: 'Ведомостта вече е осчетоводена.',
    });

    const run = await payrollRun(app, owner, keys, v1);
    if (!run) throw new Error('no run');
    expect(run.posted).toBe(true);
    const { tb, out } = await balances();
    expect(tb.reconciled).toBe(true);
    const sum = (kind: 'labor' | 'civil', f: 'gross' | 'net') =>
      run.slips.filter((s) => s.kind === kind).reduce((a, s) => a.plus(s[f]), new Decimal(0));
    // Ledger = register, account by account.
    expect(out.laborExpense?.toFixed(2)).toBe(sum('labor', 'gross').toFixed(2));
    expect(out.civilExpense?.toFixed(2)).toBe(sum('civil', 'gross').toFixed(2));
    expect(out.contributionExpense?.toFixed(2)).toBe(run.totals.employerContributions);
    expect(out.personnelPayable?.toFixed(2)).toBe(sum('labor', 'net').toFixed(2));
    expect(out.civilPayable?.toFixed(2)).toBe(sum('civil', 'net').toFixed(2));
    expect(out.taxPayable?.toFixed(2)).toBe(run.totals.tax);
    const funds = (out.dooPayable ?? new Decimal(0))
      .plus(out.upfPayable ?? 0)
      .plus(out.healthPayable ?? 0);
    expect(funds.toFixed(2)).toBe(
      new Decimal(run.totals.employeeContributions)
        .plus(run.totals.employerContributions)
        .toFixed(2),
    );
    // By hand: 2000 + 1000 gross; 378.40 + 118.65 employer
    expect(out.laborExpense?.toFixed(2)).toBe('2000.00');
    expect(out.contributionExpense?.toFixed(2)).toBe('497.05');
  });

  it('a correction reverses the old entry and posts the new one', async () => {
    expect((await pay(borisCivil, '500')).ok).toBe(true);
    const r = await calculatePayrollRun(app, owner, keys, 2026, 3, 'Второ плащане по ГД-1');
    if (!r.ok) throw new Error(JSON.stringify(r));
    v2 = r.id;
    expect(await approvePayrollRun(app, owner, keys, v2)).toEqual({ ok: true });
    const q = await payrollPostingQueue(app, chief);
    expect(q.map((x) => [x.version, x.status, x.todo])).toEqual([
      [2, 'approved', 'post'],
      [1, 'superseded', 'reverse'],
    ]);
    const p = await postPayrollRun(app, chief, v2);
    if (!p.ok) throw new Error(p.error);
    expect(p.reversed).toHaveLength(1);
    const after = await payrollPostingQueue(app, chief);
    expect(after.every((x) => x.todo === null)).toBe(true);
    const run = await payrollRun(app, owner, keys, v2);
    if (!run) throw new Error('no run');
    const { tb, out } = await balances();
    expect(tb.reconciled).toBe(true);
    // 1500 paid to Борис: 1125 insurable; the balances are version 2 only.
    expect(out.civilExpense?.toFixed(2)).toBe('1500.00');
    expect(out.taxPayable?.toFixed(2)).toBe(run.totals.tax);
    expect(out.contributionExpense?.toFixed(2)).toBe(run.totals.employerContributions);
  });

  it('a locked period is not posted to', async () => {
    const draft = await calculatePayrollRun(app, owner, keys, 2026, 3, 'Още една');
    if (!draft.ok) throw new Error(JSON.stringify(draft));
    expect(await approvePayrollRun(app, owner, keys, draft.id)).toEqual({ ok: true });
    await withTenant(app, owner, (c) =>
      c.query('UPDATE app.period SET locked_at = now(), locked_by = $2 WHERE id = $1', [
        marchPeriod,
        owner.userId,
      ]),
    );
    expect(await postPayrollRun(app, chief, draft.id)).toEqual({
      ok: false,
      error: 'Периодът е заключен: в него не се осчетоводява.',
    });
  });
});
