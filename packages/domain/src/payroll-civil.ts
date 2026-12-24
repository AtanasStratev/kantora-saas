/**
 * Pay under civil contracts (договори за работа без трудово правоотношение) for one person and
 * one month of payment (docs/phase7-plan.md step 6, ADR-0048). Pure; the parameters come from
 * `legal_parameter`.
 *
 * Texts (docs/legal/payroll/):
 * - Statutory expenses: 25 % for remuneration under civil contracts (ЗДДФЛ, чл. 29, ал. 1, т. 3).
 * - Insured for pension only (инвалидност, старост, смърт): КСО, чл. 4, ал. 3, т. 5 — when the
 *   monthly remuneration less the expenses is at least one minimum wage and the person is not
 *   insured on another ground that month; т. 6 — whatever the amount when insured on another
 *   ground. No contributions for illness and maternity, unemployment, work accidents or the
 *   guaranteed claims fund.
 * - The insurable income is the remuneration less the expenses (КСО, чл. 6, ал. 4); with other
 *   insurable income in the month, not more than the maximum in total (чл. 6, ал. 11). Split
 *   between payer and person as for employees (чл. 6, ал. 3); УПФ for those born after 1959
 *   (чл. 157, чл. 127, ал. 1).
 * - Health: on the same income, 60:40 (ЗЗО, чл. 40, ал. 1, т. 3); below the minimum wage and
 *   not insured elsewhere the payer owes none (т. 3, буква „а“).
 * - Advance tax: 10 % of the taxable income less the contributions withheld (ЗДДФЛ, чл. 43,
 *   ал. 1, 3 и 4); not withheld when the person declared being self-insured (ал. 5) or for
 *   income in the fourth quarter unless the person asked in writing (чл. 65, ал. 13).
 * - Contributions are due for the month of payment (КСО, чл. 7, ал. 6; Н-13, т. 8, код 4).
 */
import Decimal from 'decimal.js';
import { formatAmount } from './input-format';
import type { PayLine } from './payroll-calc';
import type { SocialRates, Split } from './payroll-parameters';
import { roundHalfUp, toMoneyString } from './rounding';

export type CivilPayment = {
  amount: string;
  /** Whether the payer withholds the advance tax for this payment (ЗДДФЛ, чл. 43, ал. 4–5; чл. 65, ал. 13). */
  withholdTax: boolean;
};

export type CivilPayInput = {
  payments: CivilPayment[];
  /** Insured on another ground in the month (КСО, чл. 4, ал. 3, т. 6). */
  insuredElsewhere: boolean;
  /** Insurable income on other grounds in the same month, for the maximum (КСО, чл. 6, ал. 11). */
  otherInsurableIncome: string;
  bornBefore1960: boolean;
  params: {
    expenseRate: string;
    minWageMonthly: string;
    maxInsurableIncome: string;
    social: SocialRates;
    health: Split;
    incomeTaxRate: string;
  };
};

export type CivilPayResult = {
  gross: string;
  expenses: string;
  taxable: string;
  insured: boolean;
  insurableIncome: string;
  employeeContributions: string;
  employerContributions: string;
  taxBase: string;
  tax: string;
  net: string;
  lines: PayLine[];
};

const d = (v: string | number) => new Decimal(v);
const pct = (base: Decimal, rate: string) => roundHalfUp(base.times(rate).dividedBy(100));
const bgPct = (v: string) => new Decimal(v).toString().replace('.', ',');
const bgMoney = (v: Decimal) => `${formatAmount(v)} €`;

export class CivilPayInputError extends Error {}

export function calculateCivilPay(input: CivilPayInput): CivilPayResult {
  const { params: p } = input;
  if (input.payments.length === 0) throw new CivilPayInputError('Няма плащания през месеца.');
  for (const x of input.payments) {
    if (!d(x.amount).isFinite() || d(x.amount).lte(0)) {
      throw new CivilPayInputError('Сумата на плащането трябва да е положителна.');
    }
  }
  const other = d(input.otherInsurableIncome || '0');
  if (other.isNegative())
    throw new CivilPayInputError('Другият осигурителен доход не може да е отрицателен.');

  const lines: PayLine[] = [];
  const line = (code: string, label: string, amount: Decimal, basis: string) => {
    lines.push({ code, label, amount: toMoneyString(amount), basis });
    return amount;
  };

  const gross = line(
    'gross',
    `Възнаграждение (${input.payments.length} ${input.payments.length === 1 ? 'плащане' : 'плащания'})`,
    input.payments.reduce((s, x) => s.plus(x.amount), d(0)),
    'изплатено през месеца по граждански договори',
  );
  const expenses = line(
    'expenses',
    'Нормативно признати разходи',
    pct(gross, p.expenseRate),
    `ЗДДФЛ, чл. 29, ал. 1, т. 3: ${bgPct(p.expenseRate)} %`,
  );
  const taxable = line(
    'taxable',
    'Облагаем доход',
    gross.minus(expenses),
    'възнаграждението минус разходите',
  );

  const minWage = d(p.minWageMonthly);
  const insured = input.insuredElsewhere || taxable.gte(minWage);
  const room = Decimal.max(d(p.maxInsurableIncome).minus(other), 0);
  const insurable = insured ? Decimal.min(taxable, room) : d(0);
  line(
    'insurable',
    'Осигурителен доход',
    insurable,
    !insured
      ? `КСО, чл. 4, ал. 3, т. 5: под ${bgMoney(minWage)} (минималната работна заплата) след разходите и без друго осигуряване през месеца — не се осигурява`
      : `КСО, чл. 4, ал. 3, ${input.insuredElsewhere ? 'т. 6 (осигурен на друго основание)' : 'т. 5'}; чл. 6, ал. 4: след разходите${other.isZero() ? '' : `; чл. 6, ал. 11: с другия доход ${bgMoney(other)}`} не повече от ${bgMoney(d(p.maxInsurableIncome))}`,
  );

  const pension = input.bornBefore1960
    ? p.social.pensionBornBefore1960
    : p.social.pensionBornAfter1959;
  const side = (s: keyof Split, label: string) => {
    let total = d(0);
    if (!insured) return total;
    total = total.plus(
      line(
        `${s}_pension`,
        `Фонд „Пенсии“ за сметка на ${label}`,
        pct(insurable, pension[s]),
        `КСО, чл. 4, ал. 3 (само пенсия); чл. 6, ал. 3: ${bgPct(pension[s])} %`,
      ),
    );
    if (!input.bornBefore1960) {
      total = total.plus(
        line(
          `${s}_upf`,
          `УПФ за сметка на ${label}`,
          pct(insurable, p.social.universalPensionFund[s]),
          `КСО, чл. 157, ал. 3: ${bgPct(p.social.universalPensionFund[s])} %`,
        ),
      );
    }
    total = total.plus(
      line(
        `${s}_health`,
        `Здравно осигуряване за сметка на ${label}`,
        pct(insurable, p.health[s]),
        `ЗЗО, чл. 40, ал. 1, т. 3: ${bgPct(p.health[s])} %`,
      ),
    );
    return total;
  };
  const employee = side('employee', 'лицето');
  line('employee_total', 'Удръжки за осигуровки', employee, 'сбор');
  const employer = side('employer', 'възложителя');
  line(
    'employer_total',
    'Осигуровки за сметка на възложителя',
    employer,
    'сбор (не се удържат от лицето)',
  );

  // The advance tax is withheld only on the payments for which the payer withholds it.
  const withheldGross = input.payments
    .filter((x) => x.withholdTax)
    .reduce((s, x) => s.plus(x.amount), d(0));
  const share = withheldGross.dividedBy(gross);
  const taxBase = line(
    'tax_base',
    'Основа за авансовия данък',
    Decimal.max(roundHalfUp(taxable.minus(employee).times(share)), 0),
    share.equals(1)
      ? 'ЗДДФЛ, чл. 43, ал. 1: облагаемият доход минус удържаните осигуровки'
      : share.isZero()
        ? 'ЗДДФЛ, чл. 43, ал. 5 или чл. 65, ал. 13: данъкът не се удържа от възложителя; лицето го внася само'
        : 'ЗДДФЛ, чл. 43, ал. 1: за плащанията, от които се удържа данък',
  );
  const tax = line(
    'tax',
    'Авансов данък',
    pct(taxBase, p.incomeTaxRate),
    `ЗДДФЛ, чл. 43, ал. 3 и 4: ${bgPct(p.incomeTaxRate)} %`,
  );
  const net = line(
    'net',
    'За получаване',
    gross.minus(employee).minus(tax),
    'възнаграждението минус осигуровките и данъка',
  );

  const s = toMoneyString;
  return {
    gross: s(gross),
    expenses: s(expenses),
    taxable: s(taxable),
    insured,
    insurableIncome: s(insurable),
    employeeContributions: s(employee),
    employerContributions: s(employer),
    taxBase: s(taxBase),
    tax: s(tax),
    net: s(net),
    lines,
  };
}

/** ЗДДФЛ, чл. 65, ал. 13: no advance tax for income of the fourth quarter unless asked for. */
export function withholdsCivilTax(
  paidOn: string,
  selfInsuredDeclared: boolean,
  askedToWithhold: boolean,
) {
  if (selfInsuredDeclared) return false;
  const month = Number(paidOn.slice(5, 7));
  return month < 10 || askedToWithhold;
}
