import {
  formatDate,
  payrollPosting,
  PayrollSlipData,
  payrollTotals,
  PostingError,
  type PayrollTotals,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import { DatabaseError, type Pool } from 'pg';
import { civilPayments, civilPayPreview } from './civil-payments';
import { employee, employees } from './employees';
import { decryptField, encryptField, type FieldKeys } from './field-crypto';
import { payPreview } from './payroll-preview';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * The payroll register by company and month, in versions (docs/phase7-plan.md step 7,
 * ADR-0049): calculate → review → approve; a correction is a new version. The slips are
 * stored encrypted (wages, CLAUDE.md rule 7); only the owner and payroll see them (RLS).
 */
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const slipCtx = (co: string) => `payroll_slip.data:${co}`;

function dbError(e: unknown): { ok: false; error: string } {
  if (e instanceof DatabaseError) {
    if (e.code === '42501')
      return { ok: false, error: 'Нямате право да променяте данните за ТРЗ.' };
    if (e.code === '23514' && /[А-я]/.test(e.message)) return { ok: false, error: e.message };
    if (e.code === '23505') {
      return {
        ok: false,
        error: 'Ведомостта за месеца току-що е променена. Опреснете страницата.',
      };
    }
  }
  throw e;
}

export type PayrollRunStatus = 'draft' | 'approved' | 'superseded';
export type PayrollRunMeta = {
  id: string;
  year: number;
  month: number;
  version: number;
  status: PayrollRunStatus;
  reason: string;
  calculatedAt: string;
  approvedAt: string | null;
  /** Posted to the ledger / its entry reversed after a correction (ADR-0050). */
  posted: boolean;
  reversed: boolean;
};
export type PayrollSlip = PayrollSlipData & { id: string; employeeId: string; position: number };
export type PayrollRunDetail = PayrollRunMeta & { slips: PayrollSlip[]; totals: PayrollTotals };

type RunRow = {
  id: string;
  year: number;
  month: number;
  version: number;
  status: PayrollRunStatus;
  reason: string;
  calculated_at: Date;
  approved_at: Date | null;
  entry_id: string | null;
  reversal_entry_id: string | null;
};
const RUN_COLS =
  'id, year, month, version, status, reason, calculated_at, approved_at, entry_id, reversal_entry_id';
const meta = (r: RunRow): PayrollRunMeta => ({
  id: r.id,
  year: r.year,
  month: r.month,
  version: r.version,
  status: r.status,
  reason: r.reason,
  calculatedAt: r.calculated_at.toISOString(),
  approvedAt: r.approved_at ? r.approved_at.toISOString() : null,
  posted: r.entry_id !== null,
  reversed: r.reversal_entry_id !== null,
});

/** All versions of the month's register, newest first. */
export async function payrollRuns(
  pool: Pool,
  tenant: ReportTenant,
  year: number,
  month: number,
): Promise<PayrollRunMeta[]> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<RunRow>(
      `SELECT ${RUN_COLS} FROM app.payroll_run WHERE year = $1 AND month = $2 ORDER BY version DESC`,
      [year, month],
    );
    return r.rows.map(meta);
  });
}

export async function payrollRun(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  runId: string,
): Promise<PayrollRunDetail | null> {
  const co = tenant.companyId;
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<RunRow>(`SELECT ${RUN_COLS} FROM app.payroll_run WHERE id = $1`, [
      runId,
    ]);
    const run = r.rows[0];
    if (!run) return null;
    const s = await c.query<{
      id: string;
      employee_id: string;
      position: number;
      data_enc: string;
    }>(
      `SELECT id, employee_id, position, data_enc FROM app.payroll_slip
       WHERE run_id = $1 ORDER BY position`,
      [runId],
    );
    const slips = s.rows.map((x) => ({
      ...PayrollSlipData.parse(JSON.parse(decryptField(keys, x.data_enc, slipCtx(co)))),
      id: x.id,
      employeeId: x.employee_id,
      position: x.position,
    }));
    return { ...meta(run), slips, totals: payrollTotals(slips) };
  });
}

type Computed = { employeeId: string; contractId: string | null; data: PayrollSlipData };
export type RunProblem = { employee: string; error: string };

/** Every slip of the month, or every reason why one cannot be calculated. */
async function computeSlips(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  year: number,
  month: number,
): Promise<{ ok: true; slips: Computed[] } | { ok: false; problems: RunProblem[] }> {
  const mm = String(month).padStart(2, '0');
  const first = `${year}-${mm}-01`;
  const last = `${year}-${mm}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0')}`;
  const slips: Computed[] = [];
  const problems: RunProblem[] = [];
  for (const item of await employees(pool, tenant, keys)) {
    const e = await employee(pool, tenant, keys, item.id);
    if (!e) continue;
    let laborInsurable = '0';
    for (const k of e.contracts) {
      const end = [k.endDate, k.terminatedOn].filter((x): x is string => x !== null).sort()[0];
      if (k.kind !== 'labor' || k.startDate > last || (end !== undefined && end < first)) continue;
      const label = `Трудов договор${k.number ? ` № ${k.number}` : ''}`;
      const r = await payPreview(pool, tenant, keys, e.id, k.id, year, month);
      if (!r.ok) {
        problems.push({ employee: `${e.fullName}, ${label}`, error: r.error });
        continue;
      }
      laborInsurable = new Decimal(laborInsurable).plus(r.result.insurableIncome).toString();
      const absent = Object.values(r.absentDays).reduce((a, b) => a + b, 0);
      slips.push({
        employeeId: e.id,
        contractId: k.id,
        data: {
          kind: 'labor',
          employeeName: e.fullName,
          contractLabel: label,
          summary: `Отработени ${r.workedDays} от ${r.workingDays} работни дни${absent ? `; отсъствия ${absent} дни` : ''}.`,
          ...pick(r.result),
          lines: r.result.lines,
          warnings: r.result.warnings,
        },
      });
    }
    const civil = e.contracts.filter((k) => k.kind === 'civil');
    if (civil.length === 0) continue;
    const paid = (
      await civilPayments(
        pool,
        tenant,
        keys,
        civil.map((k) => k.id),
      )
    ).filter((p) => p.paidOn >= first && p.paidOn <= last);
    if (paid.length === 0) continue;
    const r = await civilPayPreview(pool, tenant, keys, e.id, year, month, laborInsurable);
    if (!r.ok) {
      problems.push({ employee: `${e.fullName}, граждански договори`, error: r.error });
      continue;
    }
    slips.push({
      employeeId: e.id,
      contractId: null,
      data: {
        kind: 'civil',
        employeeName: e.fullName,
        contractLabel: [...new Set(r.payments.map((x) => `ГД № ${x.contractNumber}`))].join(', '),
        summary: `Плащания: ${r.payments.map((x) => formatDate(x.paidOn)).join(', ')}.`,
        gross: r.result.gross,
        insurableIncome: r.result.insurableIncome,
        employeeContributions: r.result.employeeContributions,
        employerContributions: r.result.employerContributions,
        tax: r.result.tax,
        net: r.result.net,
        payable: r.result.net,
        lines: r.result.lines,
      },
    });
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, slips };
}

const pick = (x: {
  gross: string;
  insurableIncome: string;
  employeeContributions: string;
  employerContributions: string;
  tax: string;
  net: string;
  payable: string;
}) => ({
  gross: x.gross,
  insurableIncome: x.insurableIncome,
  employeeContributions: x.employeeContributions,
  employerContributions: x.employerContributions,
  tax: x.tax,
  net: x.net,
  payable: x.payable,
});

export type CalculateRunResult =
  { ok: true; id: string } | { ok: false; error: string; problems?: RunProblem[] };

/**
 * Calculates the month: recalculates the draft if there is one, otherwise starts a new
 * version (a correction after approval needs a reason).
 */
export async function calculatePayrollRun(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  year: number,
  month: number,
  reason: string,
): Promise<CalculateRunResult> {
  if (!Number.isInteger(month) || month < 1 || month > 12 || year < 2026) {
    return { ok: false, error: 'Ведомости се изчисляват от януари 2026 г.' };
  }
  if (reason.trim().length > 300) return { ok: false, error: 'Основанието е твърде дълго.' };
  const computed = await computeSlips(pool, tenant, keys, year, month);
  if (!computed.ok) {
    return { ok: false, error: 'Ведомостта не може да се изчисли.', problems: computed.problems };
  }
  if (computed.slips.length === 0) {
    return { ok: false, error: 'Няма договори и плащания за този месец.' };
  }
  const co = tenant.companyId;
  try {
    const id = await withTenant(pool, tenant, async (c) => {
      const runs = await c.query<{
        id: string;
        version: number;
        status: PayrollRunStatus;
        reason: string;
      }>(
        `SELECT id, version, status, reason FROM app.payroll_run
         WHERE year = $1 AND month = $2 ORDER BY version DESC FOR UPDATE`,
        [year, month],
      );
      const draft = runs.rows.find((r) => r.status === 'draft');
      let runId: string;
      if (draft) {
        runId = draft.id;
        await c.query(`DELETE FROM app.payroll_slip WHERE run_id = $1`, [runId]);
        await c.query(
          `UPDATE app.payroll_run SET calculated_at = now(), reason = CASE WHEN $2 = '' THEN reason ELSE $2 END
           WHERE id = $1`,
          [runId, reason.trim()],
        );
      } else {
        const version = (runs.rows[0]?.version ?? 0) + 1;
        if (version > 1 && reason.trim() === '') {
          throw new ReasonNeeded();
        }
        const r = await c.query<{ id: string }>(
          `INSERT INTO app.payroll_run (office_id, company_id, year, month, version, reason)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [tenant.officeId, co, year, month, version, reason.trim()],
        );
        runId = r.rows[0]?.id ?? '';
      }
      for (const [i, s] of computed.slips.entries()) {
        await c.query(
          `INSERT INTO app.payroll_slip (office_id, company_id, run_id, employee_id, contract_id,
                                         kind, position, data_enc)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            tenant.officeId,
            co,
            runId,
            s.employeeId,
            s.contractId,
            s.data.kind,
            i + 1,
            encryptField(keys, JSON.stringify(PayrollSlipData.parse(s.data)), slipCtx(co)),
          ],
        );
      }
      return runId;
    });
    return { ok: true, id };
  } catch (e) {
    if (e instanceof ReasonNeeded) {
      return {
        ok: false,
        error: 'Ведомостта за месеца е одобрена. За поправка въведете основание.',
      };
    }
    return dbError(e);
  }
}
class ReasonNeeded extends Error {}

/**
 * Approves the draft; the version approved before it is superseded. The amounts of the
 * register's ledger entry are fixed with the approval (ADR-0050).
 */
export async function approvePayrollRun(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  runId: string,
): Promise<Result> {
  const co = tenant.companyId;
  try {
    return await withTenant(pool, tenant, async (c) => {
      const r = await c.query<{ year: number; month: number; status: PayrollRunStatus }>(
        `SELECT year, month, status FROM app.payroll_run WHERE id = $1 FOR UPDATE`,
        [runId],
      );
      const run = r.rows[0];
      if (!run) return { ok: false as const, error: 'Няма такава ведомост или нямате право.' };
      if (run.status !== 'draft') {
        return { ok: false as const, error: 'Ведомостта вече е одобрена.' };
      }
      const s = await c.query<{ data_enc: string }>(
        `SELECT data_enc FROM app.payroll_slip WHERE run_id = $1 ORDER BY position`,
        [runId],
      );
      const posting = payrollPosting(
        s.rows.map((x) =>
          PayrollSlipData.parse(JSON.parse(decryptField(keys, x.data_enc, slipCtx(co)))),
        ),
      );
      await c.query(
        `UPDATE app.payroll_run SET status = 'superseded'
         WHERE year = $1 AND month = $2 AND status = 'approved'`,
        [run.year, run.month],
      );
      const u = await c.query(
        `UPDATE app.payroll_run SET status = 'approved', approved_at = now(), approved_by = $2,
                posting = $3 WHERE id = $1`,
        [runId, tenant.userId, JSON.stringify(posting)],
      );
      return u.rowCount === 1
        ? { ok: true as const }
        : { ok: false as const, error: 'Нямате право да одобрявате ведомости.' };
    });
  } catch (e) {
    if (e instanceof PostingError) return { ok: false, error: e.message };
    return dbError(e);
  }
}

export async function deletePayrollDraft(
  pool: Pool,
  tenant: ReportTenant,
  runId: string,
): Promise<Result> {
  try {
    const n = await withTenant(pool, tenant, async (c) => {
      const r = await c.query(`DELETE FROM app.payroll_run WHERE id = $1`, [runId]);
      return r.rowCount ?? 0;
    });
    return n === 1 ? { ok: true } : { ok: false, error: 'Няма такава чернова или нямате право.' };
  } catch (e) {
    return dbError(e);
  }
}
