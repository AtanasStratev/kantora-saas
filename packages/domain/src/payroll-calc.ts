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
import { garnishmentLimit } from './garnishment';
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
  /** Days of paid annual leave under these terms (insured days for the minimum income). */
  paidLeaveDays?: number;
};

/**
 * Absences of the month (ADR-0047), counted in working days. Amounts per day come from the
 * average daily gross (payroll-absence.ts).
 */
export type PayAbsences = {
  /** КТ, чл. 177: paid annual leave at the average daily gross. */
  paidLeave: { days: number; daily: string; basis: string };
  /** КСО, чл. 40, ал. 5: the first working days of incapacity, paid by the employer. */
  sickEmployer: {
    percent: string;
    /** One part per sick sheet, each from the average of its month of onset. */
    parts: { days: number; daily: string; basis: string }[];
  };
  /** Days of incapacity paid by НОИ: health contribution by the employer (ЗЗО, чл. 40, ал. 1, т. 5). */
  sickNoiDays: number;
  /** Unpaid leave at the employee's request: health on half the minimum, employee pays (ЗЗО, чл. 40, ал. 1, т. 1, буква „б“). */
  unpaidOwnDays: number;
  /** Unpaid leave under КТ, чл. 167а or for downtime: the same, the employer pays. */
  unpaidEmployerDays: number;
  /** Minimum monthly insurable income of self-insured persons (ЗБДОО, чл. 9, буква „б“). */
  minSelfInsured: string;
};

/** An addition; the kinds and their treatment are in payroll-items.ts (ADR-0081). */
export type PayItem = {
  label: string;
  amount: string;
  insurable: boolean;
  taxable: boolean;
  basis: string;
  /** Insurable, but not counted towards the minimum insurable income (НЕВДПОВ, чл. 2, ал. 5). */
  outsideMinimum?: boolean;
};
/** `target`: where it goes in the ledger; part of the line's code (payroll-posting.ts). */
export type Deduction = {
  label: string;
  amount: string;
  basis: string;
  target: 'advance' | 'garnishment' | 'staff' | 'third';
  /**
   * How the limit of ГПК, чл. 446 treats it (ADR-0082): a garnishment of a person without or with
   * children to support, maintenance (in full, before the others), or another deduction without
   * consent, which only counts towards the total (КТ, чл. 272, ал. 2). None: with consent.
   */
  limit?: 'no_children' | 'children' | 'maintenance' | 'advance' | 'total';
};

export type PayInput = {
  /** Working days of the month by the calendar (Monday–Friday less non-working days). */
  workingDays: number;
  /** One period per contract term that applied in the month. */
  periods: PayPeriod[];
  items: PayItem[];
  deductions: Deduction[];
  bornBefore1960: boolean;
  absences?: PayAbsences;
  /**
   * Advance use of the reliefs for children (ЗДБРБ 2026, ПЗР § 3, ал. 4–7): the monthly amount
   * by the employee's declaration, taken off the tax base up to its size.
   */
  childRelief?: { amount: string; basis: string; refs: ChildReliefRefs };
  params: {
    social: SocialRates;
    health: Split;
    /** Minimum insurable income for the company's activity and the position's group. */
    minInsurableIncome: string;
    maxInsurableIncome: string;
    workAccidentRate: string;
    guaranteedClaimsRate: string;
    incomeTaxRate: string;
    minWageMonthly: string;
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
  /** What the office should look at before it approves; the calculation stands. */
  warnings: string[];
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
  const days = (n: number | undefined) => n === undefined || (Number.isInteger(n) && n >= 0);
  if (input.periods.some((p) => !days(p.workedDays) || !days(p.paidLeaveDays))) {
    throw new PayInputError('Дните са цяло число, не по-малко от 0.');
  }
  const a = input.absences;
  if (
    a &&
    ![
      ...a.sickEmployer.parts.map((x) => x.days),
      a.sickNoiDays,
      a.unpaidOwnDays,
      a.unpaidEmployerDays,
    ].every(days)
  ) {
    throw new PayInputError('Дните са цяло число, не по-малко от 0.');
  }
  const leave = input.periods.reduce((s, p) => s + (p.paidLeaveDays ?? 0), 0);
  if (a && a.paidLeave.days !== leave) {
    throw new PayInputError('Дните платен отпуск по периоди не съвпадат с общия им брой.');
  }
  const sickDays = a ? a.sickEmployer.parts.reduce((s, x) => s + x.days, 0) : 0;
  const absent = a ? leave + sickDays + a.sickNoiDays + a.unpaidOwnDays + a.unpaidEmployerDays : 0;
  if (worked + absent > input.workingDays) {
    throw new PayInputError(
      `Отработените дни и отсъствията (${worked + absent}) са повече от работните дни в месеца (${input.workingDays}).`,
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
    // Paid leave days are days with contributions (Н-13, т. 16.1): they count for the minimum.
    const insuredShare = d(per.workedDays + (per.paidLeaveDays ?? 0)).dividedBy(workingDays);
    minIncome = minIncome.plus(
      d(p.minInsurableIncome)
        .times(per.hoursPerDay)
        .dividedBy(LEGAL_HOURS_PER_DAY)
        .times(insuredShare),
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
  const ab = input.absences;
  const leavePay =
    ab && ab.paidLeave.days > 0
      ? line(
          'paid_leave',
          `Платен годишен отпуск (${ab.paidLeave.days} дни × ${bgMoney(d(ab.paidLeave.daily))})`,
          roundHalfUp(d(ab.paidLeave.daily).times(ab.paidLeave.days)),
          ab.paidLeave.basis,
        )
      : d(0);
  let insurableItems = d(0);
  let outsideMinimum = d(0);
  let taxableItems = d(0);
  let otherItems = d(0);
  input.items.forEach((it, i) => {
    const a = line(`item${i + 1}`, it.label, d(it.amount), it.basis);
    if (it.insurable && it.outsideMinimum) outsideMinimum = outsideMinimum.plus(a);
    else if (it.insurable) insurableItems = insurableItems.plus(a);
    if (it.taxable) taxableItems = taxableItems.plus(a);
    otherItems = otherItems.plus(a);
  });
  const gross = line(
    'gross',
    'Брутно възнаграждение',
    base.plus(seniority).plus(leavePay).plus(otherItems),
    'сбор',
  );
  // КСО, чл. 40, ал. 5: an indemnity, not remuneration; insurable (Н-13, т. 21), not taxable.
  let sickPay = d(0);
  (ab?.sickEmployer.parts ?? [])
    .filter((x) => x.days > 0)
    .forEach((x, i) => {
      sickPay = sickPay.plus(
        line(
          `sick_employer${i + 1}`,
          `Болничен за сметка на работодателя (${x.days} дни × ${bgPct(ab?.sickEmployer.percent ?? '0')} % от ${bgMoney(d(x.daily))})`,
          roundHalfUp(
            d(x.daily)
              .times(ab?.sickEmployer.percent ?? '0')
              .dividedBy(100)
              .times(x.days),
          ),
          x.basis,
        ),
      );
    });

  // 2. Insurable income between the minimum and the maximum.
  const insuredDays = input.periods.reduce((s, x) => s + x.workedDays + (x.paidLeaveDays ?? 0), 0);
  const remuneration = base.plus(seniority).plus(leavePay).plus(insurableItems);
  minIncome = insuredDays === 0 ? d(0) : roundHalfUp(minIncome);
  let insurable = Decimal.max(remuneration, minIncome).plus(outsideMinimum).plus(sickPay);
  insurable = Decimal.min(insurable, d(p.maxInsurableIncome));
  line(
    'insurable',
    'Осигурителен доход',
    insurable,
    `КСО, чл. 6, ал. 2 и 3: не по-малко от ${bgMoney(minIncome)} (минимален за отработените дни и платения отпуск, по часовете, ЗБДОО, приложение № 1, забележка 1) и не повече от ${bgMoney(d(p.maxInsurableIncome))}${sickPay.isZero() ? '' : '; включва болничния за сметка на работодателя (Н-13, т. 21)'}`,
  );
  // Health on part of the minimum income of self-insured persons, by days.
  const healthBase = (share: Decimal, n: number) =>
    roundHalfUp(
      d(ab?.minSelfInsured ?? '0')
        .times(share)
        .times(n)
        .dividedBy(workingDays),
    );
  const fullHealth = d(p.health.employer).plus(p.health.employee).toString();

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
  const eUnpaid =
    ab && ab.unpaidOwnDays > 0
      ? line(
          'employee_health_unpaid',
          `Здравно осигуряване за неплатен отпуск (${ab.unpaidOwnDays} дни)`,
          pct(healthBase(d('0.5'), ab.unpaidOwnDays), fullHealth),
          `ЗЗО, чл. 40, ал. 1, т. 1, буква „б“: ${bgPct(fullHealth)} % върху половината от ${bgMoney(d(ab.minSelfInsured))} за дните, изцяло за сметка на служителя`,
        )
      : d(0);
  const employee = eDoo.plus(eUpf).plus(eHealth).plus(eUnpaid);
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
  const rSick =
    ab && ab.sickNoiDays > 0
      ? line(
          'employer_health_sick',
          `Здравно осигуряване за дните болничен от НОИ (${ab.sickNoiDays} дни)`,
          pct(healthBase(d(1), ab.sickNoiDays), p.health.employer),
          `ЗЗО, чл. 40, ал. 1, т. 5: частта на работодателя (${bgPct(p.health.employer)} %) върху ${bgMoney(d(ab.minSelfInsured))} за дните`,
        )
      : d(0);
  const rUnpaid =
    ab && ab.unpaidEmployerDays > 0
      ? line(
          'employer_health_unpaid',
          `Здравно осигуряване за неплатен отпуск по чл. 167а КТ или престой (${ab.unpaidEmployerDays} дни)`,
          pct(healthBase(d('0.5'), ab.unpaidEmployerDays), fullHealth),
          `ЗЗО, чл. 40, ал. 1, т. 1, буква „б“: ${bgPct(fullHealth)} % върху половината от ${bgMoney(d(ab.minSelfInsured))} за дните, за сметка на работодателя`,
        )
      : d(0);
  const employer = rDoo.plus(rTz).plus(rGvrs).plus(rUpf).plus(rHealth).plus(rSick).plus(rUnpaid);
  line(
    'employer_total',
    'Осигуровки за сметка на работодателя',
    employer,
    'сбор (КСО, чл. 6, ал. 13: не се удържат от служителя)',
  );

  // 4. Tax.
  // ЗДДФЛ, чл. 24, ал. 2, т. 14: the employer's sick pay is not taxable income.
  const taxable = base.plus(seniority).plus(leavePay).plus(taxableItems);
  const taxBase = Decimal.max(taxable.minus(employee), 0);
  line(
    'tax_base',
    'Данъчна основа',
    taxBase,
    'ЗДДФЛ, чл. 42, ал. 2: облагаемият доход минус осигуровките на служителя',
  );
  // `tax_base` stays the base of чл. 42, ал. 2 (the annual base of чл. 25 sums it); the advance
  // relief for children only lowers what the tax is computed on.
  let taxedBase = taxBase;
  if (input.childRelief && !d(input.childRelief.amount).isZero()) {
    const relief = Decimal.min(d(input.childRelief.amount), taxBase);
    line(
      'child_relief',
      'Облекчение за деца (авансово)',
      relief,
      relief.lessThan(input.childRelief.amount)
        ? `${input.childRelief.basis}; до размера на основата (${input.childRelief.refs.cap})`
        : input.childRelief.basis,
    );
    taxedBase = taxBase.minus(relief);
    line(
      'taxed_base',
      'Основа за данъка',
      taxedBase,
      `данъчната основа минус облекчението (${input.childRelief.refs.base})`,
    );
  }
  const tax = line(
    'tax',
    'Данък върху доходите',
    pct(taxedBase, p.incomeTaxRate),
    `ЗДДФЛ, чл. 42, ал. 4: ${bgPct(p.incomeTaxRate)} %`,
  );

  // 5. Net and payable.
  const net = line(
    'net',
    'Нетно възнаграждение',
    gross.plus(sickPay).minus(employee).minus(tax),
    sickPay.isZero()
      ? 'брутно минус осигуровки и данък'
      : 'брутно плюс болничния минус осигуровки и данък',
  );
  const garnish = checkGarnishments(input, net.minus(sickPay));
  let deductions = d(0);
  input.deductions.forEach((x, i) => {
    const capped = x.limit === 'no_children' || x.limit === 'children';
    deductions = deductions.plus(
      line(
        `deduction_${x.target}${i + 1}`,
        x.label,
        d(x.amount),
        capped ? `${x.basis}. ${garnish.most}` : x.basis,
      ),
    );
  });
  if (deductions.greaterThan(net)) {
    throw new PayInputError(
      `Удръжките (${bgMoney(deductions)}) са повече от нетното възнаграждение (${bgMoney(net)}). Намалете ги.`,
    );
  }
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
    warnings: garnish.warnings,
  };
}

/**
 * The garnishments against ГПК, чл. 446 and all deductions without consent against КТ, чл. 272,
 * ал. 2 (ADR-0082). `net` is without the employer's sick pay, which cannot be garnished (КСО,
 * чл. 114а, ал. 1); indemnities and aid, less their tax, are left out too (ГПК, чл. 446а, ал. 2).
 */
function checkGarnishments(input: PayInput, net: Decimal): { most: string; warnings: string[] } {
  const sum = (...kinds: NonNullable<Deduction['limit']>[]) =>
    input.deductions
      .filter((x) => x.limit !== undefined && kinds.includes(x.limit))
      .reduce((s, x) => s.plus(x.amount), d(0));
  const exempt = input.items.filter((x) => !x.insurable);
  const total = (items: PayItem[]) => items.reduce((s, x) => s.plus(x.amount), d(0));
  const income = net
    .minus(total(exempt))
    .plus(pct(total(exempt.filter((x) => x.taxable)), input.params.incomeTaxRate))
    .minus(sum('maintenance'));
  const { limit, basis } = garnishmentLimit(
    income,
    input.params.minWageMonthly,
    input.deductions.some((x) => x.limit === 'children'),
  );
  const most = d(limit).isZero()
    ? `За месеца не може да се удържа: остатъкът не е над минималната работна заплата от ${bgMoney(d(input.params.minWageMonthly))} (${basis})`
    : `Най-много ${bgMoney(d(limit))} за месеца (${basis})`;
  const garnished = sum('no_children', 'children');
  const withoutConsent = garnished.plus(sum('advance', 'total'));
  const warnings: string[] = [];
  if (garnished.greaterThan(limit)) {
    warnings.push(`Запорите (${bgMoney(garnished)}) са над допустимото. ${most}.`);
  } else if (withoutConsent.greaterThan(limit) && withoutConsent.greaterThan(sum('advance'))) {
    warnings.push(
      `Удръжките без съгласие на служителя (${bgMoney(withoutConsent)}) са общо над допустимото (КТ, чл. 272, ал. 2). ${most}.`,
    );
  }
  return { most, warnings };
}

/**
 * Base salary and seniority supplement earned for the worked days of a month, rounded as in
 * the payroll: the remuneration of НСОРЗ, чл. 17 for the average daily gross.
 */
export function earnedForWorkedDays(periods: readonly PayPeriod[], workingDays: number): string {
  let base = d(0);
  let seniority = d(0);
  for (const per of periods) {
    const share = d(per.workedDays).dividedBy(workingDays);
    base = base.plus(d(per.baseSalary).times(share));
    seniority = seniority.plus(
      d(per.baseSalary).times(per.seniorityPercent).dividedBy(100).times(share),
    );
  }
  return m(roundHalfUp(base).plus(roundHalfUp(seniority)));
}

/** Born before 1 January 1960 (КСО, чл. 6, ал. 1, т. 1 и 2; чл. 127, ал. 1). */
export function bornBefore1960(birthDate: string): boolean {
  return birthDate < '1960-01-01';
}

/** Working days of the month that fall within [from, to] (contract dates, inclusive). */
export function workingDaysBetween(days: readonly string[], from: string, to: string | null) {
  return days.filter((x) => x >= from && (to === null || x <= to)).length;
}

/** Where the law gives the monthly amount, its limit and the base after it. */
export type ChildReliefRefs = { amount: string; cap: string; base: string };

/**
 * For 2026 the advance use is in the state budget law; from 2027 it is part of ЗДДФЛ itself
 * (чл. 22г¹, ДВ бр. 110/2026, § 5).
 */
export function childReliefRefs(year: number): ChildReliefRefs {
  return year <= 2026
    ? { amount: 'ЗДБРБ 2026, ПЗР § 3, ал. 4', cap: '§ 3, ал. 6', base: '§ 3, ал. 7' }
    : {
        amount: 'ЗДДФЛ, чл. 22г¹, ал. 1, т. 1',
        cap: 'чл. 22г¹, ал. 3',
        base: 'чл. 22г¹, ал. 4',
      };
}

export type ChildReliefMonthly = { one: string; two: string; three: string; disabledChild: string };

/**
 * The monthly amount of the advance relief for children (`childReliefRefs`): by the
 * number of children under 18 (3 = three or more) plus one amount per child with a disability.
 */
export function monthlyChildRelief(
  children: number,
  disabledChildren: number,
  amounts: ChildReliefMonthly,
): string {
  const kids =
    children <= 0
      ? d(0)
      : d(children === 1 ? amounts.one : children === 2 ? amounts.two : amounts.three);
  return m(kids.plus(d(amounts.disabledChild).times(Math.max(0, disabledChildren))));
}
