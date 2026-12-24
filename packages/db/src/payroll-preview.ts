import {
  bornBefore1960,
  calculatePay,
  minInsurableIncome,
  PayInputError,
  termOn,
  workAccidentRate,
  workingDays,
  type PayPeriod,
  type PayResult,
} from '@kantora/domain';
import { DatabaseError, type Pool } from 'pg';
import type { FieldKeys } from './field-crypto';
import { employee } from './employees';
import { payrollParametersOn } from './payroll-parameters';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Company payroll settings and the preview of one month's pay for one labour contract
 * (docs/phase7-plan.md step 4, ADR-0046). The preview stores nothing: the payroll document
 * with its approval and posting is step 7.
 */
export type PayrollSetting = { activityRow: number; kidDivision: string };

export async function payrollSetting(
  pool: Pool,
  tenant: ReportTenant,
): Promise<PayrollSetting | null> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{ activity_row: number; kid_division: string }>(
      `SELECT activity_row, kid_division FROM app.payroll_setting`,
    );
    const s = r.rows[0];
    return s ? { activityRow: s.activity_row, kidDivision: s.kid_division } : null;
  });
}

export async function savePayrollSetting(
  pool: Pool,
  tenant: ReportTenant,
  input: { activityRow: string; kidDivision: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const row = Number(input.activityRow.trim());
  if (!Number.isInteger(row) || row < 1 || row > 999) {
    return {
      ok: false,
      error: 'Въведете номера на реда на основната дейност от закона за бюджета на ДОО.',
    };
  }
  const kid = input.kidDivision.trim();
  if (!/^\d{2}$/.test(kid)) {
    return { ok: false, error: 'Кодът по КИД-2025 е от 2 цифри (раздел), например 69.' };
  }
  try {
    await withTenant(pool, tenant, (c) =>
      c.query(
        `INSERT INTO app.payroll_setting (office_id, company_id, activity_row, kid_division)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (office_id, company_id)
         DO UPDATE SET activity_row = EXCLUDED.activity_row, kid_division = EXCLUDED.kid_division,
                       updated_at = now()`,
        [tenant.officeId, tenant.companyId, row, kid],
      ),
    );
    return { ok: true };
  } catch (e) {
    if (e instanceof DatabaseError && e.code === '42501') {
      return { ok: false, error: 'Нямате право да променяте данните за ТРЗ.' };
    }
    throw e;
  }
}

const iso = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export type PayPreview =
  | {
      ok: true;
      workingDays: number;
      workedDays: number;
      minInsurableIncome: string;
      activityRow: number;
      group: number;
      result: PayResult;
    }
  | { ok: false; error: string };

/**
 * One month's pay for a labour contract, assuming every working day within the contract
 * dates was worked (leave and sick days come with step 5).
 */
export async function payPreview(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  employeeId: string,
  contractId: string,
  year: number,
  month: number,
): Promise<PayPreview> {
  if (!Number.isInteger(month) || month < 1 || month > 12 || year < 2026) {
    return { ok: false, error: 'Заплати се изчисляват от януари 2026 г.' };
  }
  const first = iso(year, month, 1);
  const params = await payrollParametersOn(pool, first);
  if (!params.ok) {
    return {
      ok: false,
      error: `Няма параметри по закон за ${String(month).padStart(2, '0')}.${year} г. (${params.missing.join(', ')}). Те се въвеждат след обнародването на закона.`,
    };
  }
  const p = params.params;
  const setting = await payrollSetting(pool, tenant);
  if (!setting) {
    return { ok: false, error: 'Въведете основната дейност на фирмата в настройките за ТРЗ.' };
  }
  const emp = await employee(pool, tenant, keys, employeeId);
  const k = emp?.contracts.find((x) => x.id === contractId);
  if (!emp || !k) return { ok: false, error: 'Няма такъв договор.' };
  if (k.kind !== 'labor') {
    return { ok: false, error: 'Гражданските договори се изчисляват отделно (стъпка 6).' };
  }
  const end = [k.endDate, k.terminatedOn].filter((x): x is string => x !== null).sort()[0] ?? null;
  const days = workingDays(year, month, p.nonWorkingDays);
  const inContract = days.filter((x) => x >= k.startDate && (end === null || x <= end));
  if (inContract.length === 0) return { ok: false, error: 'Договорът не действа през този месец.' };

  // One period per version of the terms that applied on a working day of the month.
  const periods: PayPeriod[] = [];
  let lastTerm: (typeof k.terms)[number] | null = null;
  for (const day of inContract) {
    const t = termOn(k.terms, day);
    if (!t) return { ok: false, error: `Няма условия по договора за ${day}.` };
    const prev = periods[periods.length - 1];
    if (prev && lastTerm?.id === t.id) {
      prev.workedDays += 1;
    } else {
      periods.push({
        baseSalary: t.salary,
        seniorityPercent: t.seniorityPercent,
        hoursPerDay: t.hoursPerDay,
        workedDays: 1,
      });
    }
    lastTerm = t;
  }
  // The group of professions is the first digit of the НКПД code (ЗБДОО, приложение № 1,
  // забележка 3); the position of the last terms in the month decides.
  const group = Number(lastTerm?.positionCode.charAt(0) ?? '0');
  const min = minInsurableIncome(p.minIncome, setting.activityRow, group);
  if (min === null) {
    return {
      ok: false,
      error: `В закона за бюджета на ДОО няма минимален осигурителен доход за ред ${setting.activityRow} и група професии ${group}. Проверете основната дейност и кода на длъжността.`,
    };
  }
  const tz = workAccidentRate(p.workAccident, setting.kidDivision);
  if (tz === null) {
    return {
      ok: false,
      error: `Кодът по КИД-2025 „${setting.kidDivision}“ го няма в приложение № 2 на закона за бюджета на ДОО.`,
    };
  }
  try {
    const result = calculatePay({
      workingDays: days.length,
      periods,
      items: [],
      deductions: [],
      bornBefore1960: bornBefore1960(emp.birthDate),
      params: {
        social: p.social,
        health: p.health,
        minInsurableIncome: min,
        maxInsurableIncome: p.maxInsurableIncome,
        workAccidentRate: tz,
        guaranteedClaimsRate: p.guaranteedClaimsRate,
        incomeTaxRate: p.incomeTaxRate,
      },
    });
    return {
      ok: true,
      workingDays: days.length,
      workedDays: inContract.length,
      minInsurableIncome: min,
      activityRow: setting.activityRow,
      group,
      result,
    };
  } catch (e) {
    if (e instanceof PayInputError) return { ok: false, error: e.message };
    throw e;
  }
}
