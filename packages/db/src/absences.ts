import {
  classifyDays,
  isIsoDate,
  leaveBalance,
  type Absence,
  type AbsenceKind,
  type LeaveYear,
} from '@kantora/domain';
import { DatabaseError, type Pool } from 'pg';
import { calendarsFor, payrollParametersOn } from './payroll-parameters';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Leave and sick days of a labour contract (docs/phase7-plan.md step 5, ADR-0047). Only the
 * owner and payroll see or change them (RLS); every change is audited.
 */
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

function dbError(e: unknown): { ok: false; error: string } {
  if (e instanceof DatabaseError) {
    if (e.code === '23P01') {
      return { ok: false, error: 'Отсъствието се застъпва с друго, вече въведено.' };
    }
    if (e.code === '42501')
      return { ok: false, error: 'Нямате право да променяте данните за ТРЗ.' };
    if (e.code === '23514' && /[А-я]/.test(e.message)) return { ok: false, error: e.message };
    if (e.code === '23503') return { ok: false, error: 'Няма такъв договор.' };
  }
  throw e;
}

export type AbsenceRow = Absence & { documentNo: string };

export async function absences(
  pool: Pool,
  tenant: ReportTenant,
  contractId: string,
): Promise<AbsenceRow[]> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{
      id: string;
      kind: AbsenceKind;
      from_date: string;
      to_date: string;
      continues_previous: boolean;
      document_no: string;
    }>(
      `SELECT id, kind, from_date::text, to_date::text, continues_previous, document_no
       FROM app.absence WHERE contract_id = $1 ORDER BY from_date`,
      [contractId],
    );
    return r.rows.map((a) => ({
      id: a.id,
      kind: a.kind,
      from: a.from_date,
      to: a.to_date,
      continuesPrevious: a.continues_previous,
      documentNo: a.document_no,
    }));
  });
}

const KINDS: readonly AbsenceKind[] = ['paid_leave', 'sick', 'unpaid_own', 'unpaid_employer'];

export type AbsenceInput = {
  kind: string;
  from: string;
  to: string;
  continuesPrevious: boolean;
  documentNo: string;
};

export async function addAbsence(
  pool: Pool,
  tenant: ReportTenant,
  contractId: string,
  input: AbsenceInput,
): Promise<Result<{ id: string }>> {
  const kind = KINDS.find((k) => k === input.kind);
  if (!kind) return { ok: false, error: 'Изберете вида на отсъствието.' };
  if (!isIsoDate(input.from) || !isIsoDate(input.to)) {
    return { ok: false, error: 'Въведете началната и крайната дата.' };
  }
  if (input.to < input.from) return { ok: false, error: 'Крайната дата е преди началната.' };
  const doc = input.documentNo.trim();
  if (doc.length > 40) return { ok: false, error: 'Номерът е твърде дълъг.' };
  if (kind === 'sick' && doc === '') {
    return { ok: false, error: 'Въведете номера на болничния лист.' };
  }
  try {
    const id = await withTenant(pool, tenant, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO app.absence (office_id, company_id, contract_id, kind, from_date, to_date,
                                  continues_previous, document_no)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          tenant.officeId,
          tenant.companyId,
          contractId,
          kind,
          input.from,
          input.to,
          kind === 'sick' && input.continuesPrevious,
          doc,
        ],
      );
      return r.rows[0]?.id ?? '';
    });
    return { ok: true, id };
  } catch (e) {
    return dbError(e);
  }
}

export async function deleteAbsence(pool: Pool, tenant: ReportTenant, id: string): Promise<Result> {
  try {
    const n = await withTenant(pool, tenant, async (c) => {
      const r = await c.query(`DELETE FROM app.absence WHERE id = $1`, [id]);
      return r.rowCount ?? 0;
    });
    return n === 1 ? { ok: true } : { ok: false, error: 'Няма такова отсъствие или нямате право.' };
  } catch (e) {
    return dbError(e);
  }
}

export async function setLeaveEntitlement(
  pool: Pool,
  tenant: ReportTenant,
  contractId: string,
  input: { year: string; days: string; basis: string },
): Promise<Result> {
  const year = Number(input.year);
  const days = Number(input.days);
  const basis = input.basis.trim();
  if (!Number.isInteger(year) || year < 1990 || year > 2100) {
    return { ok: false, error: 'Въведете годината.' };
  }
  if (!/^\d{1,3}$/.test(input.days.trim()) || days > 365) {
    return { ok: false, error: 'Дните са цяло число от 0 до 365.' };
  }
  if (basis.length < 1 || basis.length > 250) {
    return { ok: false, error: 'Въведете основанието (напр. НРВПО, чл. 33).' };
  }
  try {
    await withTenant(pool, tenant, (c) =>
      c.query(
        `INSERT INTO app.leave_entitlement (office_id, company_id, contract_id, year, days, basis)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (contract_id, year) DO UPDATE SET days = EXCLUDED.days, basis = EXCLUDED.basis`,
        [tenant.officeId, tenant.companyId, contractId, year, days, basis],
      ),
    );
    return { ok: true };
  } catch (e) {
    return dbError(e);
  }
}

/** The yearly days of paid leave agreed in the contract, not below the legal minimum. */
export async function setAnnualLeaveDays(
  pool: Pool,
  tenant: ReportTenant,
  contractId: string,
  text: string,
  today: string,
): Promise<Result> {
  const t = text.trim();
  const params = await payrollParametersOn(pool, today);
  const min = params.ok ? params.params.annualLeaveMinDays : null;
  if (min === null) return { ok: false, error: 'Няма параметри по закон за днешната дата.' };
  const days = t === '' ? null : Number(t);
  if (days !== null && (!/^\d{1,3}$/.test(t) || days < min || days > 365)) {
    return {
      ok: false,
      error: `Платеният годишен отпуск е не по-малко от ${min} работни дни (КТ, чл. 155, ал. 4).`,
    };
  }
  try {
    const n = await withTenant(pool, tenant, async (c) => {
      const r = await c.query(
        `UPDATE app.employment_contract SET annual_leave_days = $2 WHERE id = $1 AND kind = 'labor'`,
        [contractId, days],
      );
      return r.rowCount ?? 0;
    });
    return n === 1 ? { ok: true } : { ok: false, error: 'Няма такъв трудов договор.' };
  } catch (e) {
    return dbError(e);
  }
}

export type LeaveSummary =
  | {
      ok: true;
      annualDays: number;
      years: (LeaveYear & { basis: string })[];
      overdrawn: number;
      unpaidByYear: { year: number; days: number; beyondService: number }[];
    }
  | { ok: false; error: string };

/** Paid leave by year and unpaid leave beyond the days that count as service. */
export async function leaveSummary(
  pool: Pool,
  tenant: ReportTenant,
  contract: {
    id: string;
    startDate: string;
    endDate: string | null;
    annualLeaveDays: number | null;
  },
  asOf: string,
): Promise<LeaveSummary> {
  const params = await payrollParametersOn(pool, asOf);
  if (!params.ok) return { ok: false, error: 'Няма параметри по закон за днешната дата.' };
  const p = params.params;
  const list = await absences(pool, tenant, contract.id);
  const ents = await withTenant(
    pool,
    tenant,
    async (c) =>
      (
        await c.query<{ year: number; days: number; basis: string }>(
          `SELECT year, days, basis FROM app.leave_entitlement WHERE contract_id = $1`,
          [contract.id],
        )
      ).rows,
  );
  const startYear = Number(contract.startDate.slice(0, 4));
  const lastDay = [contract.endDate, asOf].filter((x): x is string => x !== null).sort()[0] ?? asOf;
  const endYear = Math.max(startYear, Number(lastDay.slice(0, 4)));
  const years = new Set<number>();
  for (const a of list) {
    for (let y = Number(a.from.slice(0, 4)); y <= Number(a.to.slice(0, 4)); y++) years.add(y);
  }
  const cal = await calendarsFor(pool, [...years]);
  if (!cal.ok) {
    return {
      ok: false,
      error: `Няма календар на работните дни за ${cal.missing.join(', ')} г.: отсъствията в тези години не могат да се преброят.`,
    };
  }
  const days = classifyDays(list, cal.isWorkingDay, p.sickPayEmployerDays);
  const used = [...days].filter(([, k]) => k === 'paid_leave').map(([d]) => d);
  const annualDays = contract.annualLeaveDays ?? p.annualLeaveMinDays;
  const r = leaveBalance({
    startYear,
    endYear,
    annualDays,
    entitlements: ents,
    usedDays: used,
    asOf,
  });
  const unpaid = new Map<number, number>();
  for (const [d, k] of days) {
    if (k === 'unpaid_own' || k === 'unpaid_employer') {
      const y = Number(d.slice(0, 4));
      unpaid.set(y, (unpaid.get(y) ?? 0) + 1);
    }
  }
  return {
    ok: true,
    annualDays,
    years: r.years.map((y) => ({
      ...y,
      basis:
        ents.find((e) => e.year === y.year)?.basis ??
        (contract.annualLeaveDays === null ? 'КТ, чл. 155, ал. 4' : 'трудовият договор'),
    })),
    overdrawn: r.overdrawn,
    unpaidByYear: [...unpaid].map(([year, n]) => ({
      year,
      days: n,
      beyondService: Math.max(0, n - p.unpaidLeaveServiceDays),
    })),
  };
}
