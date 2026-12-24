import {
  bornBefore1960,
  calculateCivilPay,
  CivilPayInputError,
  isIsoDate,
  parseWage,
  withholdsCivilTax,
  type CivilPayResult,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import { DatabaseError, type Pool } from 'pg';
import { decryptField, encryptField, type FieldKeys } from './field-crypto';
import { employee } from './employees';
import { payrollParametersOn } from './payroll-parameters';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Payments under civil contracts and the month's calculation (docs/phase7-plan.md step 6,
 * ADR-0048). Amounts are encrypted at field level; only the owner and payroll see them (RLS);
 * every change is audited.
 */
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const ctx = {
  amount: (c: string) => `civil_payment.amount:${c}`,
  other: (c: string) => `civil_payment.other_insurable:${c}`,
};

function dbError(e: unknown): { ok: false; error: string } {
  if (e instanceof DatabaseError) {
    if (e.code === '42501')
      return { ok: false, error: 'Нямате право да променяте данните за ТРЗ.' };
    if (e.code === '23514' && /[А-я]/.test(e.message)) return { ok: false, error: e.message };
    if (e.code === '23503') return { ok: false, error: 'Няма такъв договор.' };
  }
  throw e;
}

export type CivilPaymentRow = {
  id: string;
  contractId: string;
  paidOn: string;
  amount: string;
  insuredElsewhere: boolean;
  otherInsurableIncome: string | null;
  selfInsuredDeclared: boolean;
  withholdQ4: boolean;
  documentNo: string;
};

export async function civilPayments(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  contractIds: readonly string[],
): Promise<CivilPaymentRow[]> {
  if (contractIds.length === 0) return [];
  const co = tenant.companyId;
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{
      id: string;
      contract_id: string;
      paid_on: string;
      amount_enc: string;
      insured_elsewhere: boolean;
      other_insurable_enc: string | null;
      self_insured_declared: boolean;
      withhold_q4: boolean;
      document_no: string;
    }>(
      `SELECT id, contract_id, paid_on::text, amount_enc, insured_elsewhere, other_insurable_enc,
              self_insured_declared, withhold_q4, document_no
       FROM app.civil_payment WHERE contract_id = ANY($1::uuid[]) ORDER BY paid_on, created_at`,
      [contractIds],
    );
    return r.rows.map((p) => ({
      id: p.id,
      contractId: p.contract_id,
      paidOn: p.paid_on,
      amount: decryptField(keys, p.amount_enc, ctx.amount(co)),
      insuredElsewhere: p.insured_elsewhere,
      otherInsurableIncome: p.other_insurable_enc
        ? decryptField(keys, p.other_insurable_enc, ctx.other(co))
        : null,
      selfInsuredDeclared: p.self_insured_declared,
      withholdQ4: p.withhold_q4,
      documentNo: p.document_no,
    }));
  });
}

export type CivilPaymentInput = {
  paidOn: string;
  amount: string;
  insuredElsewhere: boolean;
  otherInsurableIncome: string;
  selfInsuredDeclared: boolean;
  withholdQ4: boolean;
  documentNo: string;
};

export async function addCivilPayment(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  contractId: string,
  input: CivilPaymentInput,
): Promise<Result<{ id: string }>> {
  const co = tenant.companyId;
  if (!isIsoDate(input.paidOn)) return { ok: false, error: 'Въведете датата на плащането.' };
  if (input.paidOn < '2026-01-01') {
    return { ok: false, error: 'Плащанията се въвеждат от 1 януари 2026 г.' };
  }
  const amount = parseWage(input.amount);
  if (!amount.ok) return { ok: false, error: amount.error };
  let otherEnc: string | null = null;
  if (input.insuredElsewhere && input.otherInsurableIncome.trim() !== '') {
    const o = parseWage(input.otherInsurableIncome);
    if (!o.ok) return { ok: false, error: `Другият осигурителен доход: ${o.error}` };
    otherEnc = encryptField(keys, o.value, ctx.other(co));
  }
  const doc = input.documentNo.trim();
  if (doc.length > 40) return { ok: false, error: 'Номерът е твърде дълъг.' };
  try {
    const id = await withTenant(pool, tenant, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO app.civil_payment (office_id, company_id, contract_id, paid_on, amount_enc,
                                        insured_elsewhere, other_insurable_enc,
                                        self_insured_declared, withhold_q4, document_no)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          tenant.officeId,
          co,
          contractId,
          input.paidOn,
          encryptField(keys, amount.value, ctx.amount(co)),
          input.insuredElsewhere,
          otherEnc,
          input.selfInsuredDeclared,
          input.withholdQ4,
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

export async function deleteCivilPayment(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
): Promise<Result> {
  try {
    const n = await withTenant(pool, tenant, async (c) => {
      const r = await c.query(`DELETE FROM app.civil_payment WHERE id = $1`, [id]);
      return r.rowCount ?? 0;
    });
    return n === 1 ? { ok: true } : { ok: false, error: 'Няма такова плащане или нямате право.' };
  } catch (e) {
    return dbError(e);
  }
}

export type CivilPayPreview =
  | {
      ok: true;
      payments: (CivilPaymentRow & { contractNumber: string; withholdsTax: boolean })[];
      result: CivilPayResult;
    }
  | { ok: false; error: string };

/**
 * The month's calculation for one person: all payments under the company's civil contracts
 * with them in the month of payment (КСО, чл. 7, ал. 6). Nothing is stored.
 *
 * `laborInsurable`: the insurable income of the person's labour contracts with the same company
 * in the month (from the payroll register, ADR-0049). The person is then insured on another
 * ground (КСО, чл. 4, ал. 3, т. 6) and the labour income comes first under the maximum (чл. 6,
 * ал. 11, т. 1), added to what was entered for other employers.
 */
export async function civilPayPreview(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  employeeId: string,
  year: number,
  month: number,
  laborInsurable?: string,
): Promise<CivilPayPreview> {
  if (!Number.isInteger(month) || month < 1 || month > 12 || year < 2026) {
    return { ok: false, error: 'Плащанията се изчисляват от януари 2026 г.' };
  }
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  const emp = await employee(pool, tenant, keys, employeeId);
  if (!emp) return { ok: false, error: 'Няма такъв служител.' };
  const civil = emp.contracts.filter((k) => k.kind === 'civil');
  const all = await civilPayments(
    pool,
    tenant,
    keys,
    civil.map((k) => k.id),
  );
  const inMonth = all.filter((p) => p.paidOn.slice(0, 7) === ym);
  if (inMonth.length === 0)
    return { ok: false, error: 'Няма плащания по граждански договори през месеца.' };
  const params = await payrollParametersOn(pool, `${ym}-01`);
  if (!params.ok) {
    return {
      ok: false,
      error: `Няма параметри по закон за ${month}.${year} г. (${params.missing.join(', ')}).`,
    };
  }
  const p = params.params;
  const payments = inMonth.map((x) => ({
    ...x,
    contractNumber: civil.find((k) => k.id === x.contractId)?.number ?? '',
    withholdsTax: withholdsCivilTax(x.paidOn, x.selfInsuredDeclared, x.withholdQ4),
  }));
  const labor = new Decimal(laborInsurable ?? '0');
  const other = payments
    .map((x) => new Decimal(x.otherInsurableIncome ?? '0'))
    .reduce((a, b) => Decimal.max(a, b), new Decimal(0))
    .plus(labor);
  try {
    const result = calculateCivilPay({
      payments: payments.map((x) => ({ amount: x.amount, withholdTax: x.withholdsTax })),
      insuredElsewhere: labor.gt(0) || payments.some((x) => x.insuredElsewhere),
      otherInsurableIncome: other.toString(),
      bornBefore1960: bornBefore1960(emp.birthDate),
      params: {
        expenseRate: p.civilContractExpenseRate,
        minWageMonthly: p.minWageMonthly,
        maxInsurableIncome: p.maxInsurableIncome,
        social: p.social,
        health: p.health,
        incomeTaxRate: p.incomeTaxRate,
      },
    });
    return { ok: true, payments, result };
  } catch (e) {
    if (e instanceof CivilPayInputError) return { ok: false, error: e.message };
    throw e;
  }
}
