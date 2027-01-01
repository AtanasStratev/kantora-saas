import { parseWage, PAY_ITEM_RULE, PayItemKind, type PayItemEntry } from '@kantora/domain';
import { DatabaseError, type Pool } from 'pg';
import { z } from 'zod';
import { decryptField, encryptField, type FieldKeys } from './field-crypto';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Additions and deductions entered for the payroll (ADR-0081). The amount and the note are
 * encrypted together; only the owner and payroll see them (RLS); every change is audited.
 */
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const ctx = (co: string) => `payroll_item.data:${co}`;
const Data = z.object({ amount: z.string().regex(/^\d+\.\d{2}$/), note: z.string().max(120) });
const MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;

function dbError(e: unknown): { ok: false; error: string } {
  if (e instanceof DatabaseError) {
    if (e.code === '42501')
      return { ok: false, error: 'Нямате право да променяте данните за ТРЗ.' };
    if (e.code === '23514' && /[А-я]/.test(e.message)) return { ok: false, error: e.message };
    if (e.code === '23503') return { ok: false, error: 'Няма такъв договор.' };
  }
  throw e;
}

export type PayrollItemRow = PayItemEntry & {
  id: string;
  contractId: string;
  contractNumber: string;
  employeeId: string;
  employeeName: string;
};

/** The items of a contract, or those in force in a month (YYYY-MM) for the whole company. */
export async function payrollItems(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  filter: { contractId: string } | { month: string },
): Promise<PayrollItemRow[]> {
  const byContract = 'contractId' in filter;
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{
      id: string;
      contract_id: string;
      contract_number: string;
      employee_id: string;
      full_name: string;
      kind: string;
      from_month: string;
      to_month: string | null;
      data_enc: string;
    }>(
      `SELECT i.id, i.contract_id, k.number AS contract_number, k.employee_id, e.full_name, i.kind,
              to_char(i.from_month, 'YYYY-MM') AS from_month, to_char(i.to_month, 'YYYY-MM') AS to_month,
              i.data_enc
       FROM app.payroll_item i
       JOIN app.employment_contract k ON k.id = i.contract_id
       JOIN app.employee e ON e.id = k.employee_id
       WHERE ${
         byContract
           ? 'i.contract_id = $1::uuid'
           : "i.from_month <= ($1 || '-01')::date AND (i.to_month IS NULL OR i.to_month >= ($1 || '-01')::date)"
       }
       ORDER BY e.full_name, i.from_month, i.created_at, i.id`,
      [byContract ? filter.contractId : filter.month],
    );
    return r.rows.map((x) => ({
      id: x.id,
      contractId: x.contract_id,
      contractNumber: x.contract_number,
      employeeId: x.employee_id,
      employeeName: x.full_name,
      kind: PayItemKind.parse(x.kind),
      fromMonth: x.from_month,
      toMonth: x.to_month,
      ...Data.parse(JSON.parse(decryptField(keys, x.data_enc, ctx(tenant.companyId)))),
    }));
  });
}

export type LaborContractOption = { id: string; number: string; employeeName: string };

/** Labour contracts in force in a month, for the choice of an employee. */
export async function laborContractsIn(
  pool: Pool,
  tenant: ReportTenant,
  month: string,
): Promise<LaborContractOption[]> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{ id: string; number: string; full_name: string }>(
      `SELECT k.id, k.number, e.full_name
       FROM app.employment_contract k JOIN app.employee e ON e.id = k.employee_id
       WHERE k.kind = 'labor'
         AND k.start_date < ($1 || '-01')::date + interval '1 month'
         AND (k.end_date IS NULL OR k.end_date >= ($1 || '-01')::date)
         AND (k.terminated_on IS NULL OR k.terminated_on >= ($1 || '-01')::date)
       ORDER BY e.full_name, k.start_date, k.id`,
      [month],
    );
    return r.rows.map((x) => ({ id: x.id, number: x.number, employeeName: x.full_name }));
  });
}

export async function addPayrollItem(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  input: {
    contractId: string;
    kind: string;
    amount: string;
    note: string;
    month: string;
    recurring: boolean;
    toMonth: string;
  },
): Promise<Result<{ id: string }>> {
  const kind = PayItemKind.safeParse(input.kind);
  if (!kind.success) return { ok: false, error: 'Изберете вид.' };
  if (!MONTH.test(input.month) || input.month < '2026-01') {
    return { ok: false, error: 'Изберете месец от януари 2026 г. нататък.' };
  }
  const amount = parseWage(input.amount);
  if (!amount.ok) return { ok: false, error: amount.error };
  const note = input.note.trim();
  if (note.length > 120) return { ok: false, error: 'Бележката е до 120 знака.' };
  if (kind.data === 'other_pay' && !note) {
    return { ok: false, error: 'Напишете в бележката какво е възнаграждението.' };
  }
  const rule = PAY_ITEM_RULE[kind.data];
  if (input.recurring && !rule.recurring) {
    return { ok: false, error: `„${rule.label}“ се въвежда само за един месец.` };
  }
  let to: string | null = input.month;
  if (input.recurring) {
    to = input.toMonth || null;
    if (to !== null && (!MONTH.test(to) || to < input.month)) {
      return { ok: false, error: 'Последният месец е преди първия.' };
    }
  }
  try {
    const id = await withTenant(pool, tenant, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO app.payroll_item (office_id, company_id, contract_id, kind, from_month, to_month, data_enc)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [
          tenant.officeId,
          tenant.companyId,
          input.contractId,
          kind.data,
          `${input.month}-01`,
          to === null ? null : `${to}-01`,
          encryptField(
            keys,
            JSON.stringify(Data.parse({ amount: amount.value, note })),
            ctx(tenant.companyId),
          ),
        ],
      );
      return r.rows[0]?.id ?? '';
    });
    return { ok: true, id };
  } catch (e) {
    return dbError(e);
  }
}

/** The last month a repeating item applies in. */
export async function endPayrollItem(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
  lastMonth: string,
): Promise<Result> {
  if (!MONTH.test(lastMonth)) return { ok: false, error: 'Изберете последния месец.' };
  try {
    const n = await withTenant(pool, tenant, async (c) => {
      const r = await c.query(
        `UPDATE app.payroll_item SET to_month = $2 WHERE id = $1 AND from_month <= $2::date`,
        [id, `${lastMonth}-01`],
      );
      return r.rowCount ?? 0;
    });
    return n === 1 ? { ok: true } : { ok: false, error: 'Няма такъв запис или нямате право.' };
  } catch (e) {
    return dbError(e);
  }
}

export async function deletePayrollItem(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
): Promise<Result> {
  try {
    const n = await withTenant(pool, tenant, async (c) => {
      const r = await c.query(`DELETE FROM app.payroll_item WHERE id = $1`, [id]);
      return r.rowCount ?? 0;
    });
    return n === 1 ? { ok: true } : { ok: false, error: 'Няма такъв запис или нямате право.' };
  } catch (e) {
    return dbError(e);
  }
}
