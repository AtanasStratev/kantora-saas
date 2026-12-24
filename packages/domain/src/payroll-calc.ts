/**
 * Monthly pay of one employee under a labour contract (docs/phase7-plan.md step 4,
 * ADR-0046). Pure: the parameters come from `legal_parameter` (ADR-0045), the days from the
 * calendar and the contract terms. Every line of the result names its basis.
 *
 * Texts (docs/legal/payroll/):
 * - Gross: base salary for the time worked (КТ, чл. 242; НСОРЗ, чл. 17, ал. 1, т. 1) plus the
 *   seniority supplement for time actually worked (НСОРЗ, чл. 12, ал. 1 и 8).
 * - Insurable income: the gross monthly remuneration, not less than the minimum insurable
 *   income and not more than the maximum (КСО, чл. 6, ал. 2 и 3). The minimum is
 *   proportional to the legal working time and to the days in the month (ЗБДОО 2026,
 *   приложение № 1, забележка 1); the legal day is 8 hours (КТ, чл. 136, ал. 3).
 * - Contributions: КСО, чл. 6, ал. 1 и 3, чл. 157 (УПФ, only for those born after 1959 —
 *   чл. 127, ал. 1); ТЗПБ for the employer only (чл. 6, ал. 6); health on the same income
 *   (ЗЗО, чл. 40, ал. 1, т. 1); ГВРС by the budget law.
 * - Tax: the taxable income less the employee's mandatory contributions, times the rate
 *   (ЗДДФЛ, чл. 42, ал. 2 и 4).
 * Rounding to the cent is per amount, in the groups of declaration образец 1 (Н-13, т. 22,
 * 22.1, 22.2, 26, 30): ADR-0046 records this as to be checked against the pilot.
 */
import Decimal from 'decimal.js';
import { formatAmount } from './input-format';
import { roundHalfUp, toMoneyString } from './rounding';
import type { SocialRates, Split } from './payroll-parameters';

/** КТ, чл. 136, ал. 3: „Нормалната продължителност на работното време през деня е до 8 часа.“ */
export const LEGAL_HOURS_PER_DAY = 8;

export type PayPeriod = {
  /** Monthly base salary for the agreed working time (contract term). */
  baseSalary: string;
  /** Seniority supplement in per cent of the base salary (НСОРЗ, чл. 12). */
  seniorityPercent: string;
  hoursPerDay: number;
  /** Days worked under these terms. */
  workedDays: number;
};

export type PayItem = { label: string; amount: string; insurable: boolean; taxable: boolean };
export type Deduction = { label: string; amount: string };

export type PayInput = {
  /** Working days of the month by the calendar (Monday–Friday less non-working days). */
  workingDays: number;
  /** One period per contract term that applied in the month. */
  periods: PayPeriod[];
  items: PayItem[];
  deductions: Deduction[];
  bornBefore1960: boolean;
  params: {
    social: SocialRates;
    health: Split;
    /** Minimum insurable income for the company's activity and the position's group. */
    minInsurableIncome: string;
    maxInsurableIncome: string;
    workAccidentRate: string;
    guaranteedClaimsRate: string;
    incomeTaxRate: string;
  };
};

export type PayLine = { code: string; label: string; amount: string; basis: string };

export type PayResult = {
  gross: string;
  insurableIncome: string;
  employeeContributions: string;
  employerContributions: string;
  taxBase: string;
  tax: string;
  net: string;
  payable: string;
  lines: PayLine[];
};

const d = (v: string | number) => new Decimal(v);
const pct = (base: Decimal, rate: string) => roundHalfUp(base.times(rate).dividedBy(100));
const m = toMoneyString;
/** Numbers in the basis texts are shown the Bulgarian way (comma, spaces). */
const bgPct = (v: string) => new Decimal(v).toString().replace('.', ',');
const bgMoney = (v: Decimal) => `${formatAmount(v)} €`;

export class PayInputError extends Error {}

function check(input: PayInput) {
  if (!Number.isInteger(input.workingDays) || input.workingDays <= 0) {
    throw new PayInputError('Месецът няма работни дни.');
  }
  const worked = input.periods.reduce((s, p) => s + p.workedDays, 0);
  if (input.periods.some((p) => !Number.isInteger(p.workedDays) || p.workedDays < 0)) {
    throw new PayInputError('Отработените дни са цяло число, не по-малко от 0.');
  }
  if (worked > input.workingDays) {
    throw new PayInputError(
      `Отработените дни (${worked}) са повече от работните дни в месеца (${input.workingDays}).`,
    );
  }
  for (const p of input.periods) {
    if (p.hoursPerDay < 1 || p.hoursPerDay > LEGAL_HOURS_PER_DAY) {
      throw new PayInputError('Работното време е от 1 до 8 часа на ден (КТ, чл. 136).');
    }
  }
  for (const a of [...input.items, ...input.deductions]) {
    if (!/^\d+(\.\d{1,2})?$/.test(a.amount)) {
      throw new PayInputError(`„${a.label}“: сумата е положително число с до 2 знака.`);
    }
  }
}

export function calculatePay(input: PayInput): PayResult {
  check(input);
  const { params: p, workingDays } = input;
  const lines: PayLine[] = [];
  const line = (code: string, label: string, amount: Decimal, basis: string) => {
    lines.push({ code, label, amount: m(amount), basis });
    return amount;
  };

  // 1. Gross.
  let base = d(0);
  let seniority = d(0);
  let minIncome = d(0);
  for (const per of input.periods) {
    const share = d(per.workedDays).dividedBy(workingDays);
    base = base.plus(d(per.baseSalary).times(share));
    seniority = seniority.plus(
      d(per.baseSalary).times(per.seniorityPercent).dividedBy(100).times(share),
    );
    minIncome = minIncome.plus(
      d(p.minInsurableIncome).times(per.hoursPerDay).dividedBy(LEGAL_HOURS_PER_DAY).times(share),
    );
  }
  base = line(
    'base',
    'Основна заплата за отработеното време',
    roundHalfUp(base),
    'КТ, чл. 242; НСОРЗ, чл. 17, ал. 1, т. 1',
  );
  seniority = roundHalfUp(seniority);
  if (!seniority.isZero()) {
    line('seniority', 'Клас прослужено време', seniority, 'НСОРЗ, чл. 12, ал. 1 и 8');
  }
  let insurableItems = d(0);
  let taxableItems = d(0);
  let otherItems = d(0);
  input.items.forEach((it, i) => {
    const a = line(`item${i + 1}`, it.label, d(it.amount), 'въведено ръчно');
    if (it.insurable) insurableItems = insurableItems.plus(a);
    if (it.taxable) taxableItems = taxableItems.plus(a);
    otherItems = otherItems.plus(a);
  });
  const gross = line(
    'gross',
    'Брутно възнаграждение',
    base.plus(seniority).plus(otherItems),
    'сбор',
  );

  // 2. Insurable income between the minimum and the maximum.
  const worked = input.periods.reduce((s, x) => s + x.workedDays, 0);
  const remuneration = base.plus(seniority).plus(insurableItems);
  minIncome = worked === 0 ? d(0) : roundHalfUp(minIncome);
  let insurable = Decimal.max(remuneration, minIncome);
  insurable = Decimal.min(insurable, d(p.maxInsurableIncome));
  line(
    'insurable',
    'Осигурителен доход',
    insurable,
    `КСО, чл. 6, ал. 2 и 3: не по-малко от ${bgMoney(minIncome)} (минимален за дните и часовете, ЗБДОО, приложение № 1, забележка 1) и не повече от ${bgMoney(d(p.maxInsurableIncome))}`,
  );

  // 3. Contributions, per side and per group of образец 1.
  const pension = input.bornBefore1960
    ? p.social.pensionBornBefore1960
    : p.social.pensionBornAfter1959;
  const dooRate = (side: keyof Split) =>
    d(pension[side])
      .plus(p.social.illnessMaternity[side])
      .plus(p.social.unemployment[side])
      .toString();
  const upf = (side: keyof Split) =>
    input.bornBefore1960 ? d(0) : pct(insurable, p.social.universalPensionFund[side]);

  const eDoo = line(
    'employee_doo',
    'ДОО за сметка на служителя',
    pct(insurable, dooRate('employee')),
    `КСО, чл. 6, ал. 1 и 3: ${bgPct(dooRate('employee'))} % (пенсии, общо заболяване и майчинство, безработица)`,
  );
  const eUpf = line(
    'employee_upf',
    'УПФ за сметка на служителя',
    upf('employee'),
    input.bornBefore1960
      ? 'КСО, чл. 127, ал. 1: само за родените след 31.12.1959 г.'
      : `КСО, чл. 157, ал. 3: ${bgPct(p.social.universalPensionFund.employee)} %`,
  );
  const eHealth = line(
    'employee_health',
    'Здравно осигуряване за сметка на служителя',
    pct(insurable, p.health.employee),
    `ЗЗО, чл. 40, ал. 1, т. 1; закон за бюджета на НЗОК: ${bgPct(p.health.employee)} %`,
  );
  const employee = eDoo.plus(eUpf).plus(eHealth);
  line('employee_total', 'Удръжки за осигуровки', employee, 'сбор');

  const rDoo = line(
    'employer_doo',
    'ДОО за сметка на работодателя',
    pct(insurable, dooRate('employer')),
    `КСО, чл. 6, ал. 1 и 3: ${bgPct(dooRate('employer'))} %`,
  );
  const rTz = line(
    'employer_tzpb',
    'Трудова злополука и професионална болест',
    pct(insurable, p.workAccidentRate),
    `КСО, чл. 6, ал. 6; ЗБДОО, чл. 14: ${bgPct(p.workAccidentRate)} % за дейността`,
  );
  const rGvrs = line(
    'employer_gvrs',
    'Гарантирани вземания',
    pct(insurable, p.guaranteedClaimsRate),
    `ЗБДОО, чл. 15: ${bgPct(p.guaranteedClaimsRate)} %`,
  );
  const rUpf = line(
    'employer_upf',
    'УПФ за сметка на работодателя',
    upf('employer'),
    input.bornBefore1960
      ? 'КСО, чл. 127, ал. 1: само за родените след 31.12.1959 г.'
      : `КСО, чл. 157, ал. 3: ${bgPct(p.social.universalPensionFund.employer)} %`,
  );
  const rHealth = line(
    'employer_health',
    'Здравно осигуряване за сметка на работодателя',
    pct(insurable, p.health.employer),
    `ЗЗО, чл. 40, ал. 1, т. 1; закон за бюджета на НЗОК: ${bgPct(p.health.employer)} %`,
  );
  const employer = rDoo.plus(rTz).plus(rGvrs).plus(rUpf).plus(rHealth);
  line(
    'employer_total',
    'Осигуровки за сметка на работодателя',
    employer,
    'сбор (КСО, чл. 6, ал. 13: не се удържат от служителя)',
  );

  // 4. Tax.
  const taxable = base.plus(seniority).plus(taxableItems);
  const taxBase = Decimal.max(taxable.minus(employee), 0);
  line(
    'tax_base',
    'Данъчна основа',
    taxBase,
    'ЗДДФЛ, чл. 42, ал. 2: облагаемият доход минус осигуровките на служителя',
  );
  const tax = line(
    'tax',
    'Данък върху доходите',
    pct(taxBase, p.incomeTaxRate),
    `ЗДДФЛ, чл. 42, ал. 4: ${bgPct(p.incomeTaxRate)} %`,
  );

  // 5. Net and payable.
  const net = line(
    'net',
    'Нетно възнаграждение',
    gross.minus(employee).minus(tax),
    'брутно минус осигуровки и данък',
  );
  let deductions = d(0);
  input.deductions.forEach((x, i) => {
    deductions = deductions.plus(line(`deduction${i + 1}`, x.label, d(x.amount), 'въведено ръчно'));
  });
  const payable = line('payable', 'За получаване', net.minus(deductions), 'нетно минус удръжки');

  return {
    gross: m(gross),
    insurableIncome: m(insurable),
    employeeContributions: m(employee),
    employerContributions: m(employer),
    taxBase: m(taxBase),
    tax: m(tax),
    net: m(net),
    payable: m(payable),
    lines,
  };
}

/** Born before 1 January 1960 (КСО, чл. 6, ал. 1, т. 1 и 2; чл. 127, ал. 1). */
export function bornBefore1960(birthDate: string): boolean {
  return birthDate < '1960-01-01';
}

/** Working days of the month that fall within [from, to] (contract dates, inclusive). */
export function workingDaysBetween(days: readonly string[], from: string, to: string | null) {
  return days.filter((x) => x >= from && (to === null || x <= to)).length;
}
