/**
 * The ledger entry of an approved payroll register (docs/phase7-plan.md step 10, ADR-0050).
 * The amounts are sums over the slips, split by what they are; the accounts come from the
 * company's settings (the chart is data: no account numbers here).
 *
 *   Дт labour wages (gross)            Кт payable to personnel (net of labour slips)
 *   Дт employer's sick pay             Кт payable under civil contracts (net)
 *   Дт civil contract remuneration     Кт ДОО (pension, illness, unemployment, work accident,
 *   Дт employer's contributions           guaranteed claims; both sides)
 *                                      Кт УПФ (both sides), Кт health (both sides)
 *                                      Кт income tax (ЗДДФЛ, чл. 42 и 43)
 *                                      Кт deductions by kind (ADR-0081)
 *
 * Dt = Кт by construction: for a labour slip gross + sick pay = net + employee contributions +
 * tax; for a civil slip gross = net + employee contributions + tax; employer contributions are
 * on both sides. Every slip is checked against its own totals before anything is summed.
 */
import Decimal from 'decimal.js';
import { z } from 'zod';
import type { PayrollSlipData } from './payroll-register';
import { toMoneyString } from './rounding';

export const POSTING_ROLES = [
  'laborExpense',
  'sickExpense',
  'civilExpense',
  'contributionExpense',
  'personnelPayable',
  'civilPayable',
  'dooPayable',
  'upfPayable',
  'healthPayable',
  'taxPayable',
  'advanceReceivable',
  'garnishmentPayable',
  'staffReceivable',
  'withheldPayable',
] as const;
export type PostingRole = (typeof POSTING_ROLES)[number];

export const POSTING_ROLE_LABEL: Record<PostingRole, string> = {
  laborExpense: 'Разходи за заплати (брутно по трудови договори)',
  sickExpense: 'Разходи за болничните за сметка на работодателя',
  civilExpense: 'Разходи за възнаграждения по граждански договори',
  contributionExpense: 'Разходи за осигуровки за сметка на работодателя',
  personnelPayable: 'Задължения към персонала (за получаване)',
  civilPayable: 'Задължения по граждански договори (нетно)',
  dooPayable: 'Задължения към ДОО',
  upfPayable: 'Задължения към УПФ (ДЗПО)',
  healthPayable: 'Задължения за здравно осигуряване',
  taxPayable: 'Задължения за данък върху доходите',
  advanceReceivable: 'Удържани аванси (сметката, по която е платен авансът)',
  garnishmentPayable: 'Удържани запори',
  staffReceivable: 'Удържано за фирмата (липси, надвзети суми, заеми)',
  withheldPayable: 'Удържано за други (синдикат, застраховка)',
};

export const POSTING_SIDE: Record<PostingRole, 'D' | 'C'> = {
  laborExpense: 'D',
  sickExpense: 'D',
  civilExpense: 'D',
  contributionExpense: 'D',
  personnelPayable: 'C',
  civilPayable: 'C',
  dooPayable: 'C',
  upfPayable: 'C',
  healthPayable: 'C',
  taxPayable: 'C',
  advanceReceivable: 'C',
  garnishmentPayable: 'C',
  staffReceivable: 'C',
  withheldPayable: 'C',
};

const Money = z.string().regex(/^\d+\.\d{2}$/);
/** A register approved before a role existed has nothing for it. */
const Role = Money.default('0.00');
export const PayrollPosting = z.object(
  Object.fromEntries(POSTING_ROLES.map((r) => [r, Role])) as Record<PostingRole, typeof Role>,
);

/** The role of a deduction line, by its code `deduction_<target><n>` (payroll-calc.ts). */
const DEDUCTION_ROLE: Record<string, PostingRole> = {
  advance: 'advanceReceivable',
  garnishment: 'garnishmentPayable',
  staff: 'staffReceivable',
  third: 'withheldPayable',
};
export type PayrollPosting = z.infer<typeof PayrollPosting>;

/** Which fund each contribution line belongs to, by side (codes of payroll-calc / payroll-civil). */
const FUND: Record<string, { side: 'employee' | 'employer'; fund: 'doo' | 'upf' | 'health' }> = {
  employee_doo: { side: 'employee', fund: 'doo' },
  employee_pension: { side: 'employee', fund: 'doo' },
  employee_upf: { side: 'employee', fund: 'upf' },
  employee_health: { side: 'employee', fund: 'health' },
  employee_health_unpaid: { side: 'employee', fund: 'health' },
  employer_doo: { side: 'employer', fund: 'doo' },
  employer_pension: { side: 'employer', fund: 'doo' },
  employer_tzpb: { side: 'employer', fund: 'doo' },
  employer_gvrs: { side: 'employer', fund: 'doo' },
  employer_upf: { side: 'employer', fund: 'upf' },
  employer_health: { side: 'employer', fund: 'health' },
  employer_health_sick: { side: 'employer', fund: 'health' },
  employer_health_unpaid: { side: 'employer', fund: 'health' },
};

export class PostingError extends Error {}

export function payrollPosting(slips: readonly PayrollSlipData[]): PayrollPosting {
  const sum = Object.fromEntries(POSTING_ROLES.map((r) => [r, new Decimal(0)])) as Record<
    PostingRole,
    Decimal
  >;
  for (const s of slips) {
    const by = { employee: new Decimal(0), employer: new Decimal(0) };
    const funds = { doo: new Decimal(0), upf: new Decimal(0), health: new Decimal(0) };
    for (const l of s.lines) {
      const f = FUND[l.code];
      if (!f) continue;
      by[f.side] = by[f.side].plus(l.amount);
      funds[f.fund] = funds[f.fund].plus(l.amount);
    }
    const who = `${s.employeeName}, ${s.contractLabel}`;
    if (
      !by.employee.equals(s.employeeContributions) ||
      !by.employer.equals(s.employerContributions)
    ) {
      throw new PostingError(`Осигуровките във фиша не се равняват по фондове: ${who}.`);
    }
    if (s.kind === 'labor') {
      const sick = s.lines
        .filter((l) => /^sick_employer\d+$/.test(l.code))
        .reduce((a, l) => a.plus(l.amount), new Decimal(0));
      if (
        !new Decimal(s.gross)
          .plus(sick)
          .equals(new Decimal(s.net).plus(s.employeeContributions).plus(s.tax))
      ) {
        throw new PostingError(`Фишът не се равнява: ${who}.`);
      }
      sum.laborExpense = sum.laborExpense.plus(s.gross);
      sum.sickExpense = sum.sickExpense.plus(sick);
      let withheld = new Decimal(0);
      for (const l of s.lines) {
        const target = /^deduction_([a-z]+)\d+$/.exec(l.code)?.[1];
        const role = target === undefined ? undefined : DEDUCTION_ROLE[target];
        if (!role) continue;
        sum[role] = sum[role].plus(l.amount);
        withheld = withheld.plus(l.amount);
      }
      if (!new Decimal(s.payable).plus(withheld).equals(s.net)) {
        throw new PostingError(`Удръжките във фиша не се равняват: ${who}.`);
      }
      sum.personnelPayable = sum.personnelPayable.plus(s.payable);
    } else {
      if (
        !new Decimal(s.gross).equals(new Decimal(s.net).plus(s.employeeContributions).plus(s.tax))
      ) {
        throw new PostingError(`Фишът не се равнява: ${who}.`);
      }
      sum.civilExpense = sum.civilExpense.plus(s.gross);
      sum.civilPayable = sum.civilPayable.plus(s.net);
    }
    sum.contributionExpense = sum.contributionExpense.plus(s.employerContributions);
    sum.dooPayable = sum.dooPayable.plus(funds.doo);
    sum.upfPayable = sum.upfPayable.plus(funds.upf);
    sum.healthPayable = sum.healthPayable.plus(funds.health);
    sum.taxPayable = sum.taxPayable.plus(s.tax);
  }
  const out = Object.fromEntries(
    POSTING_ROLES.map((r) => [r, toMoneyString(sum[r])]),
  ) as PayrollPosting;
  const [d, c] = postingSides(out);
  if (!d.equals(c)) throw new PostingError('Статията от ведомостта не се равнява (Дт ≠ Кт).');
  return out;
}

export function postingSides(p: PayrollPosting): [Decimal, Decimal] {
  let d = new Decimal(0);
  let c = new Decimal(0);
  for (const r of POSTING_ROLES) {
    if (POSTING_SIDE[r] === 'D') d = d.plus(p[r]);
    else c = c.plus(p[r]);
  }
  return [d, c];
}

/** The roles with an amount: each needs an account in the settings. */
export const rolesInUse = (p: PayrollPosting) =>
  POSTING_ROLES.filter((r) => !new Decimal(p[r]).isZero());
