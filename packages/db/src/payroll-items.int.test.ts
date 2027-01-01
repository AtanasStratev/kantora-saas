/**
 * Additions and deductions in the DATABASE (migration 20270102100000, ADR-0081): they enter the
 * month's pay, the averages and the ledger; encrypted, audited, refused in a locked month; only
 * the owner and payroll see them; isolation. Amounts are worked out by hand in the comments.
 * All identifiers fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAbsence } from './absences';
import { createContract, createEmployee } from './employees';
import { parseFieldKeys } from './field-crypto';
import {
  addPayrollItem,
  deletePayrollItem,
  endPayrollItem,
  laborContractsIn,
  payrollItems,
} from './payroll-items';
import { payrollPostingQueue, postPayrollRun, savePayrollPostingSettings } from './payroll-posting';
import { payPreview, savePayrollSetting } from './payroll-preview';
import { approvePayrollRun, calculatePayrollRun, payrollRun } from './payroll-runs';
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

let empId = '';
let contractId = '';
const add = (
  ctx: Ctx,
  kind: string,
  amount: string,
  over: Partial<Parameters<typeof addPayrollItem>[3]> = {},
) =>
  addPayrollItem(app, ctx, keys, {
    contractId,
    kind,
    amount,
    note: '',
    month: '2026-03',
    recurring: false,
    toMonth: '',
    ...over,
  });
const preview = async (month: number) => {
  const r = await payPreview(app, owner, keys, empId, contractId, 2026, month);
  if (!r.ok) throw new Error(r.error);
  return r.result;
};
const lock = async (month: number, on: boolean) => {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.system_actor', 'test:payroll-items', true)`);
    await c.query(
      `UPDATE app.period p SET locked_at = CASE WHEN $3 THEN now() END,
              locked_by = CASE WHEN $3 THEN $4::uuid END
       FROM app.fiscal_year y
       WHERE y.id = p.fiscal_year_id AND y.year = 2026 AND p.month = $2 AND y.company_id = $1`,
      [owner.companyId, month, on, owner.userId],
    );
    await c.query('COMMIT');
  } finally {
    c.release();
  }
};

describe('additions and deductions (ADR-0081)', () => {
  it('setup: 2000 a month from 6 January', async () => {
    await savePayrollSetting(app, owner, { activityRow: '70', kidDivision: '69' });
    const e = await createEmployee(
      app,
      owner,
      keys,
      {
        fullName: 'Вяра Примерна',
        idKind: 'egn',
        personId: '9999000061',
        birthDate: '1985-03-01',
        address: '',
        iban: '',
      },
      TODAY,
    );
    if (!e.ok) throw new Error(e.error);
    empId = e.id;
    const k = await createContract(app, owner, keys, empId, {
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
    contractId = k.id;
    expect(await laborContractsIn(app, owner, '2026-01')).toEqual([
      { id: contractId, number: '1/2026', employeeName: 'Вяра Примерна' },
    ]);
  });

  it('enter the month they apply to', async () => {
    for (const r of [
      await add(owner, 'permanent', '210', { recurring: true }),
      await add(owner, 'bonus', '500'),
      await add(owner, 'garnishment', '300', { recurring: true, note: 'изп. дело 7' }),
      await add(owner, 'advance', '500'),
    ]) {
      expect(r.ok).toBe(true);
    }
    const r = await preview(3);
    // 2000 + 210 + 500 = 2710; insured up to 2 111,64: 176.96 + 46.46 + 67.57 = 290.99
    expect(r.gross).toBe('2710.00');
    expect(r.insurableIncome).toBe('2111.64');
    expect(r.employeeContributions).toBe('290.99');
    // tax on 2419.01 → 241.90; net 2177.11; less 300 and 500
    expect(r.tax).toBe('241.90');
    expect(r.net).toBe('2177.11');
    expect(r.payable).toBe('1377.11');
    // Half of 2177.11 is 1088.56; 300 + 500 is under it. With 300 more it is over.
    expect(r.warnings).toEqual([]);
    const more = await add(owner, 'garnishment_children', '300');
    expect((await preview(3)).warnings[0]).toContain('725,70 €');
    if (more.ok) await deletePayrollItem(app, owner, more.id);
    // February has none of them.
    expect((await preview(2)).gross).toBe('2000.00');
  });

  it('the permanent supplement is in the average of paid leave, the bonus is not', async () => {
    const a = await addAbsence(app, owner, contractId, {
      kind: 'paid_leave',
      from: '2026-04-01',
      to: '2026-04-01',
      continuesPrevious: false,
      documentNo: '',
    });
    if (!a.ok) throw new Error(a.error);
    const r = await preview(4);
    const amount = (code: string) => r.lines.find((l) => l.code === code)?.amount;
    // March: 2210 / 21 × 21 / 20 = 110.50; April: 19 of 20 days
    expect(amount('paid_leave')).toBe('110.50');
    expect(amount('item1')).toBe('199.50');
    expect(r.gross).toBe('2210.00');
  });

  it('the ledger: each deduction on its account, Dt = Кт', async () => {
    const roles = {
      laborExpense: '604',
      contributionExpense: '605',
      personnelPayable: '421',
      dooPayable: '4611',
      upfPayable: '4612',
      healthPayable: '4613',
      taxPayable: '454',
      advanceReceivable: '422',
      garnishmentPayable: '497',
    };
    const ids = await withTenant(app, owner, async (c) => {
      const out: Record<string, string> = {};
      for (const [role, code] of Object.entries(roles)) {
        out[role] = (
          await c.query<{ id: string }>(
            `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id`,
            [owner.officeId, owner.companyId, code, `Сметка ${code}`],
          )
        ).rows[0]!.id;
      }
      return out;
    });
    const { garnishmentPayable, ...rest } = ids;
    expect((await savePayrollPostingSettings(app, owner, rest)).ok).toBe(true);
    const run = await calculatePayrollRun(app, owner, keys, 2026, 3, '');
    if (!run.ok) throw new Error(run.error);
    expect((await approvePayrollRun(app, owner, keys, run.id)).ok).toBe(true);
    const queue = await payrollPostingQueue(app, owner);
    expect(queue[0]?.posting).toMatchObject({
      personnelPayable: '1377.11',
      advanceReceivable: '500.00',
      garnishmentPayable: '300.00',
      staffReceivable: '0.00',
    });
    // Without an account for the garnishments it is refused.
    const refused = await postPayrollRun(app, owner, run.id);
    expect(refused).toMatchObject({ ok: false });
    expect(!refused.ok && refused.error).toContain('Удържани запори');
    await savePayrollPostingSettings(app, owner, {
      ...rest,
      garnishmentPayable: garnishmentPayable ?? '',
    });
    const posted = await postPayrollRun(app, owner, run.id);
    if (!posted.ok) throw new Error(posted.error);
    const lines = await withTenant(app, owner, (c) =>
      c.query<{ code: string; side: string; amount: string }>(
        `SELECT a.code, l.side, l.amount::text FROM app.journal_line l JOIN app.account a ON a.id = l.account_id
         WHERE l.entry_id = $1`,
        [posted.entryId],
      ),
    );
    const on = (code: string) => lines.rows.find((l) => l.code === code);
    expect(on('421')).toMatchObject({ side: 'C', amount: '1377.11' });
    expect(on('422')).toMatchObject({ side: 'C', amount: '500.00' });
    expect(on('497')).toMatchObject({ side: 'C', amount: '300.00' });
    // The register reconciles with the ledger: what is due to the person is the slip's payable.
    expect((await payrollRun(app, owner, keys, run.id))?.totals.payable).toBe('1377.11');
  });

  it('a repeating item stops after its last month; an approved register does not change', async () => {
    const all = await payrollItems(app, owner, keys, { month: '2026-04' });
    expect(all.map((x) => [x.kind, x.amount, x.note])).toEqual([
      ['permanent', '210.00', ''],
      ['garnishment', '300.00', 'изп. дело 7'],
    ]);
    const g = all[1]!.id;
    expect(await endPayrollItem(app, owner, g, '2026-04')).toEqual({ ok: true });
    expect(await payrollItems(app, owner, keys, { month: '2026-05' })).toHaveLength(1);
    expect((await endPayrollItem(app, owner, g, '2026-02')).ok).toBe(false);
    // The amount is not edited, even by SQL.
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`UPDATE app.payroll_item SET kind = 'bonus' WHERE id = $1`, [g]),
      ),
    ).rejects.toThrow('Променя се само последният месец');
  });

  it('a locked month does not change; later months do', async () => {
    await lock(3, true);
    try {
      const all = await payrollItems(app, owner, keys, { contractId });
      const id = (kind: string) => all.find((x) => x.kind === kind)!.id;
      expect((await add(owner, 'bonus', '10')).ok).toBe(false);
      expect((await add(owner, 'loan', '10', { month: '2026-02', recurring: true })).ok).toBe(
        false,
      );
      expect((await deletePayrollItem(app, owner, id('bonus'))).ok).toBe(false);
      expect((await deletePayrollItem(app, owner, id('permanent'))).ok).toBe(false);
      // Stopping it with the locked month as the last one leaves that month as it was.
      expect(await endPayrollItem(app, owner, id('permanent'), '2026-03')).toEqual({ ok: true });
      expect((await add(owner, 'bonus', '10', { month: '2026-04' })).ok).toBe(true);
    } finally {
      await lock(3, false);
    }
  });

  it('refuses what makes no sense', async () => {
    const error = async (p: ReturnType<typeof add>) => {
      const r = await p;
      return r.ok ? '' : r.error;
    };
    expect(await error(add(owner, 'gift', '10'))).toBe('Изберете вид.');
    expect(await error(add(owner, 'bonus', '-10'))).not.toBe('');
    expect(await error(add(owner, 'bonus', '10', { month: '2025-12' }))).toContain('януари 2026');
    expect(await error(add(owner, 'other_pay', '10'))).toContain('бележката');
    expect(await error(add(owner, 'indemnity_leave', '10', { recurring: true }))).toContain(
      'само за един месец',
    );
    expect(
      await error(add(owner, 'loan', '10', { recurring: true, toMonth: '2026-01' })),
    ).toContain('преди първия');
    // More than the net: the register names the person and the reason.
    const big = await add(owner, 'garnishment', '9000', { month: '2026-05' });
    if (!big.ok) throw new Error(big.error);
    const run = await calculatePayrollRun(app, owner, keys, 2026, 5, '');
    expect(run.ok).toBe(false);
    expect(!run.ok && run.problems?.[0]?.error).toContain('повече от нетното');
    expect(await deletePayrollItem(app, owner, big.id)).toEqual({ ok: true });
  });

  it('encrypted in the table and absent from the audit log', async () => {
    const r = await admin.query<{ data_enc: string }>(
      'SELECT data_enc FROM app.payroll_item WHERE company_id = $1',
      [owner.companyId],
    );
    expect(r.rows.length).toBeGreaterThan(3);
    expect(r.rows.every((x) => /^v1\./.test(x.data_enc))).toBe(true);
    const a = await admin.query<{ all: string; clear: string }>(
      `SELECT count(*) AS all, count(*) FILTER (WHERE concat(old_values::text, new_values::text)
                                                 ~ 'изп. дело|300\\.00') AS clear
       FROM app.audit_log WHERE table_name = 'payroll_item' AND company_id = $1`,
      [owner.companyId],
    );
    expect(Number(a.rows[0]?.all)).toBeGreaterThan(5);
    expect(a.rows[0]?.clear).toBe('0');
  });

  it('only the owner and payroll; isolation between offices', async () => {
    const id = (await payrollItems(app, owner, keys, { contractId }))[0]!.id;
    const payroll = await member('payroll');
    expect((await payrollItems(app, payroll, keys, { contractId })).length).toBeGreaterThan(3);
    expect((await add(payroll, 'bonus', '5', { month: '2026-06' })).ok).toBe(true);
    const other = await company();
    for (const stranger of [await member('chief_accountant'), other]) {
      expect(await payrollItems(app, stranger, keys, { contractId })).toEqual([]);
      expect(await laborContractsIn(app, stranger, '2026-03')).toEqual([]);
      expect((await add(stranger, 'bonus', '5', { month: '2026-06' })).ok).toBe(false);
      expect((await endPayrollItem(app, stranger, id, '2026-09')).ok).toBe(false);
      expect((await deletePayrollItem(app, stranger, id)).ok).toBe(false);
    }
  });
});
