import {
  averageDailyForLeave,
  averageDailyForSick,
  agreedSupplements,
  bornBefore1960,
  calculatePay,
  classifyDays,
  earnedForWorkedDays,
  itemsInAverage,
  minInsurableIncome,
  PayInputError,
  payItemsFor,
  termOn,
  workAccidentRate,
  type DayKind,
  type PayAbsences,
  type PayPeriod,
  type PayResult,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import { absences } from './absences';
import { DatabaseError, type Pool } from 'pg';
import type { FieldKeys } from './field-crypto';
import { employee } from './employees';
import { childReliefForMonth } from './child-relief';
import { payrollItems } from './payroll-items';
import { calendarsFor, payrollParametersOn } from './payroll-parameters';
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
      absentDays: Record<DayKind, number>;
      minInsurableIncome: string;
      activityRow: number;
      group: number;
      result: PayResult;
    }
  | { ok: false; error: string };

const MONTHS = [
  'януари',
  'февруари',
  'март',
  'април',
  'май',
  'юни',
  'юли',
  'август',
  'септември',
  'октомври',
  'ноември',
  'декември',
];
const monthLabel = (y: number, m: number) => `${MONTHS[m - 1] ?? ''} ${y}`;
const lastDayOf = (y: number, m: number) => iso(y, m, new Date(Date.UTC(y, m, 0)).getUTCDate());
/** Payroll is calculated from January 2026 (owner's decision 4, docs/phase7-plan.md). */
const FIRST_MONTH = '2026-01-01';

type Term = {
  id: string;
  validFrom: string;
  salary: string;
  seniorityPercent: string;
  hoursPerDay: number;
  positionCode: string;
};

/** One period per version of the terms over the given days. */
function periodsFor(
  terms: readonly Term[],
  worked: readonly string[],
  leave: readonly string[],
): PayPeriod[] | { missing: string } {
  const out = new Map<string, PayPeriod>();
  for (const [day, isLeave] of [
    ...worked.map((d) => [d, false] as const),
    ...leave.map((d) => [d, true] as const),
  ]) {
    const t = termOn(terms, day);
    if (!t) return { missing: day };
    const p = out.get(t.id) ?? {
      baseSalary: t.salary,
      seniorityPercent: t.seniorityPercent,
      hoursPerDay: t.hoursPerDay,
      workedDays: 0,
      paidLeaveDays: 0,
    };
    if (isLeave) p.paidLeaveDays = (p.paidLeaveDays ?? 0) + 1;
    else p.workedDays += 1;
    out.set(t.id, p);
  }
  return [...out.values()];
}

/** Base pay, seniority and the permanent supplements for a full month. */
const agreedMonthly = (t: Term, supplements: string) =>
  new Decimal(t.salary)
    .times(new Decimal(100).plus(t.seniorityPercent))
    .dividedBy(100)
    .plus(supplements)
    .toString();

/**
 * One month's pay for a labour contract, with the leave and sick days entered for it
 * (ADR-0046, ADR-0047). Nothing is stored.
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
  const last = lastDayOf(year, month);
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
  const windowStart = k.startDate > FIRST_MONTH ? k.startDate : FIRST_MONTH;

  // Absences up to the end of the month; later days do not change earlier ones.
  const list = (await absences(pool, tenant, contractId))
    .filter((a) => a.from <= last && a.to >= `${windowStart.slice(0, 7)}-01`)
    .map((a) => ({ ...a, to: a.to > last ? last : a.to }));
  const years = new Set<number>();
  for (let y = Number(windowStart.slice(0, 4)); y <= year; y++) years.add(y);
  for (const a of list) {
    for (let y = Number(a.from.slice(0, 4)); y <= year; y++) years.add(y);
  }
  const cal = await calendarsFor(pool, [...years]);
  if (!cal.ok) {
    return {
      ok: false,
      error: `Няма календар на работните дни за ${cal.missing.join(', ')} г.`,
    };
  }
  const kinds = classifyDays(list, cal.isWorkingDay, p.sickPayEmployerDays);
  const monthDays = (y: number, m: number) =>
    cal.yearDays(y).filter((d) => d.slice(0, 7) === iso(y, m, 1).slice(0, 7));
  const inContract = (days: string[]) =>
    days.filter((x) => x >= k.startDate && (end === null || x <= end));

  const days = monthDays(year, month);
  const contractDays = inContract(days);
  if (contractDays.length === 0)
    return { ok: false, error: 'Договорът не действа през този месец.' };
  const worked = contractDays.filter((d) => !kinds.has(d));
  const leave = contractDays.filter((d) => kinds.get(d) === 'paid_leave');
  const count = (kind: DayKind) => contractDays.filter((d) => kinds.get(d) === kind).length;
  const periods = periodsFor(k.terms, worked, leave);
  if ('missing' in periods)
    return { ok: false, error: `Няма условия по договора за ${periods.missing}.` };

  const extra = await payrollItems(pool, tenant, keys, { contractId });
  const ym = (y: number, m: number) => iso(y, m, 1).slice(0, 7);
  const agreedOn = (t: Term, day: string) =>
    agreedMonthly(t, agreedSupplements(extra, day.slice(0, 7)));

  /** Remuneration for the worked days of an earlier month (НСОРЗ, чл. 17; for sick days чл. 20). */
  const earnedIn = (y: number, m: number, average: 'leave' | 'sick') => {
    const all = monthDays(y, m);
    const w = inContract(all).filter((d) => !kinds.has(d));
    const per = periodsFor(k.terms, w, []);
    if ('missing' in per) return null;
    return {
      workingDays: all.length,
      workedDays: w.length,
      earned: new Decimal(earnedForWorkedDays(per, all.length))
        .plus(itemsInAverage(extra, ym(y, m), average, w.length, all.length))
        .toFixed(2),
    };
  };

  // Paid leave: the average daily gross (КТ, чл. 177; НСОРЗ, чл. 18–19).
  let paidLeave: PayAbsences['paidLeave'] = { days: 0, daily: '0', basis: '' };
  const firstLeave = leave[0];
  if (firstLeave) {
    let base: { label: string; earned: string; workedDays: number; workingDays: number } | null =
      null;
    const startMonth = `${windowStart.slice(0, 7)}-01`;
    for (let y = year, m = month - 1; ; m--) {
      if (m < 1) {
        y -= 1;
        m = 12;
      }
      if (iso(y, m, 1) < startMonth) break;
      const e = earnedIn(y, m, 'leave');
      if (e && e.workedDays >= 10) {
        base = { label: monthLabel(y, m), ...e };
        break;
      }
    }
    const t = termOn(k.terms, firstLeave);
    if (!t) return { ok: false, error: `Няма условия по договора за ${firstLeave}.` };
    const avg = averageDailyForLeave({
      baseMonth: base,
      agreedMonthly: agreedOn(t, firstLeave),
      yearWorkingDays: cal.yearDays(year).length,
      leaveMonthWorkingDays: days.length,
      minWageMonthly: p.minWageMonthly,
      fullTime: t.hoursPerDay === 8,
    });
    paidLeave = { days: leave.length, ...avg };
  }

  // The employer's sick days: the average of each sheet's month of onset (КСО, чл. 40, ал. 5).
  const parts: PayAbsences['sickEmployer']['parts'] = [];
  for (const a of list.filter((x) => x.kind === 'sick' && !x.continuesPrevious)) {
    const n = contractDays.filter(
      (d) => d >= a.from && d <= a.to && kinds.get(d) === 'sick_employer',
    ).length;
    if (n === 0) continue;
    const y = Number(a.from.slice(0, 4));
    const m = Number(a.from.slice(5, 7));
    if (a.from < FIRST_MONTH) {
      return {
        ok: false,
        error: 'Болничният е започнал преди 2026 г.: тези месеци не се смятат в програмата.',
      };
    }
    const e = earnedIn(y, m, 'sick');
    const t = termOn(k.terms, a.from);
    if (!e || !t) return { ok: false, error: `Няма условия по договора за ${a.from}.` };
    parts.push({
      days: n,
      ...averageDailyForSick({
        monthLabel: monthLabel(y, m),
        earned: e.earned,
        workedDays: e.workedDays,
        agreedMonthly: agreedOn(t, a.from),
        workingDays: e.workingDays,
      }),
    });
  }

  const lastTerm = termOn(k.terms, contractDays[contractDays.length - 1] ?? first);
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
  // The advance relief for children goes on one labour contract: the earliest in force in the
  // month (§ 3, ал. 5, т. 3: not at another employer; one contract here takes it).
  const primary = emp.contracts
    .filter((x) => {
      const e = [x.endDate, x.terminatedOn].filter((v): v is string => v !== null).sort()[0];
      return x.kind === 'labor' && x.startDate <= last && (e === undefined || e >= first);
    })
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id))[0];
  const relief =
    primary?.id === k.id ? await childReliefForMonth(pool, tenant, emp.id, year, last) : null;
  if (relief && 'error' in relief) return { ok: false, error: relief.error };
  try {
    const result = calculatePay({
      ...(relief ? { childRelief: relief } : {}),
      workingDays: days.length,
      periods,
      ...payItemsFor(extra, ym(year, month), worked.length, days.length),
      bornBefore1960: bornBefore1960(emp.birthDate),
      absences: {
        paidLeave,
        sickEmployer: { percent: p.sickPayEmployerPercent, parts },
        sickNoiDays: count('sick_noi'),
        unpaidOwnDays: count('unpaid_own'),
        unpaidEmployerDays: count('unpaid_employer'),
        minSelfInsured: p.minSelfInsured,
      },
      params: {
        social: p.social,
        health: p.health,
        minInsurableIncome: min,
        maxInsurableIncome: p.maxInsurableIncome,
        workAccidentRate: tz,
        guaranteedClaimsRate: p.guaranteedClaimsRate,
        incomeTaxRate: p.incomeTaxRate,
        minWageMonthly: p.minWageMonthly,
      },
    });
    return {
      ok: true,
      workingDays: days.length,
      workedDays: worked.length,
      absentDays: {
        paid_leave: leave.length,
        sick_employer: count('sick_employer'),
        sick_noi: count('sick_noi'),
        unpaid_own: count('unpaid_own'),
        unpaid_employer: count('unpaid_employer'),
      },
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
