/**
 * Additions to and deductions from the month's pay (phase 9 step 18, ADR-0081). The office picks
 * a kind; the kind decides whether it is insurable, taxable and part of the averages, and where a
 * deduction goes in the ledger. Amounts are typed by the office: nothing here is calculated from
 * a rate. Pure.
 *
 * Texts (docs/legal/payroll/):
 * - Insurable: all remuneration (НЕВДПОВ, чл. 1, ал. 1 и 2) except the closed list of чл. 1,
 *   ал. 8 (т. 7: indemnities under КТ, чл. 220, 221, чл. 222, ал. 2 и 3, чл. 224) and the
 *   one-time aid of чл. 2, ал. 2. Social expenses paid in money to the person are insurable
 *   (чл. 2, ал. 1) but do not count towards the minimum insurable income (чл. 2, ал. 5).
 * - Taxable: everything from the employer except ЗДДФЛ, чл. 24, ал. 2 (т. 8: indemnities under КТ,
 *   чл. 222, ал. 2 и 3; т. 10: one-time aid for treatment).
 * - Averages: for paid leave НСОРЗ, чл. 17, ал. 1 (permanent supplements, т. 3; substitution,
 *   т. 4); otherwise, so also for sick days, чл. 20 (base pay and permanent supplements).
 * - A permanent supplement depends only on the time worked (НСОРЗ, чл. 15, ал. 2): it is entered
 *   for a full month and paid for the days worked.
 * - Deductions: КТ, чл. 272, ал. 1; `limit` says how ГПК, чл. 446 treats them (garnishment.ts).
 */
import Decimal from 'decimal.js';
import { z } from 'zod';
import type { Deduction, PayItem } from './payroll-calc';
import { roundHalfUp, toMoneyString } from './rounding';

export const PAY_ITEM_KINDS = [
  'bonus',
  'permanent',
  'overtime',
  'night',
  'holiday',
  'on_call',
  'substitution',
  'other_pay',
  'social_cash',
  'indemnity_notice',
  'indemnity_leave',
  'indemnity_retirement',
  'aid_treatment',
  'advance',
  'garnishment',
  'garnishment_children',
  'maintenance',
  'overpaid',
  'liability',
  'loan',
  'third_party',
] as const;
export const PayItemKind = z.enum(PAY_ITEM_KINDS);
export type PayItemKind = (typeof PAY_ITEM_KINDS)[number];

/** Where a deduction goes in the ledger (payroll-posting.ts). */
export type DeductionTarget = 'advance' | 'garnishment' | 'staff' | 'third';

type Common = { label: string; basis: string; recurring: boolean; hint?: string };
type Addition = Common & {
  group: 'addition';
  insurable: boolean;
  taxable: boolean;
  /** Counts for the average of paid leave / of the employer's sick days. */
  leaveBase: boolean;
  sickBase: boolean;
  /** Entered for a full month, paid for the days worked. */
  perWorkedDay?: boolean;
  /** Insurable on top of the minimum insurable income. */
  outsideMinimum?: boolean;
};
type Withheld = Common & {
  group: 'deduction';
  target: DeductionTarget;
  limit?: NonNullable<Deduction['limit']>;
};
export type PayItemRule = Addition | Withheld;

const pay = {
  group: 'addition',
  insurable: true,
  taxable: true,
  leaveBase: false,
  sickBase: false,
  recurring: true,
} as const;
const indemnity = { ...pay, insurable: false, recurring: false } as const;
const garnishment = {
  group: 'deduction',
  target: 'garnishment',
  basis: 'КТ, чл. 272, ал. 1, т. 5',
  recurring: true,
  hint: 'Въведете сумата за месеца. Ведомостта предупреждава, ако е над границата по ГПК, чл. 446. За запор от НАП проверете и ДОПК.',
} as const;
const consent = 'КТ, чл. 272, ал. 1: със съгласието на служителя';

export const PAY_ITEM_RULE: Record<PayItemKind, PayItemRule> = {
  bonus: {
    ...pay,
    label: 'Премия (бонус)',
    basis: 'НСОРЗ, чл. 13, ал. 1, т. 1',
    hint: 'Премия за труд през минали месеци се осигурява по месеците на труда (КСО, чл. 6, ал. 2). Програмата я смята изцяло в този месец.',
  },
  permanent: {
    ...pay,
    label: 'Постоянна добавка',
    basis: 'НСОРЗ, чл. 15, ал. 2',
    leaveBase: true,
    sickBase: true,
    perWorkedDay: true,
    hint: 'Въведете сумата за пълен месец: плаща се за отработените дни и влиза в базата за отпуск и болничен.',
  },
  overtime: {
    ...pay,
    label: 'Извънреден труд',
    basis: 'КТ, чл. 262; НСОРЗ, чл. 7',
    hint: 'Въведете готовата сума с увеличението. Програмата не следи часовете.',
  },
  night: {
    ...pay,
    label: 'Нощен труд',
    basis: 'НСОРЗ, чл. 8',
    hint: 'Ако се плаща постоянно и зависи само от отработеното време, изберете „Постоянна добавка“: тогава влиза в базата за отпуск.',
  },
  holiday: { ...pay, label: 'Работа на официален празник', basis: 'КТ, чл. 264' },
  on_call: { ...pay, label: 'Време на разположение', basis: 'НСОРЗ, чл. 10' },
  substitution: {
    ...pay,
    label: 'Вътрешно заместване',
    basis: 'КТ, чл. 259; НСОРЗ, чл. 17, ал. 1, т. 4',
    leaveBase: true,
    hint: 'Влиза в базата за платен отпуск.',
  },
  other_pay: { ...pay, label: 'Друго възнаграждение', basis: 'НСОРЗ, чл. 13, ал. 1, т. 4' },
  social_cash: {
    ...pay,
    label: 'Социални разходи в пари',
    basis: 'НЕВДПОВ, чл. 2, ал. 1 и 5; ЗДДФЛ, чл. 24, ал. 1',
    outsideMinimum: true,
    hint: 'Пари, дадени на самия служител. Ваучерите за храна и разходите в натура не се въвеждат тук.',
  },
  indemnity_notice: {
    ...indemnity,
    label: 'Обезщетение за неспазено предизвестие',
    basis: 'КТ, чл. 220, ал. 1 и чл. 221, ал. 1; НЕВДПОВ, чл. 1, ал. 8, т. 7',
  },
  indemnity_leave: {
    ...indemnity,
    label: 'Обезщетение за неизползван отпуск',
    basis: 'КТ, чл. 224, ал. 1; НЕВДПОВ, чл. 1, ал. 8, т. 7',
  },
  indemnity_retirement: {
    ...indemnity,
    taxable: false,
    label: 'Обезщетение при болест или пенсиониране',
    basis: 'КТ, чл. 222, ал. 2 и 3; НЕВДПОВ, чл. 1, ал. 8, т. 7; ЗДДФЛ, чл. 24, ал. 2, т. 8',
  },
  aid_treatment: {
    ...indemnity,
    taxable: false,
    label: 'Еднократна помощ за лечение',
    basis: 'НЕВДПОВ, чл. 2, ал. 2; ЗДДФЛ, чл. 24, ал. 2, т. 10',
    hint: 'Без данък само до стойността на лечението. Пазете документите.',
  },
  advance: {
    group: 'deduction',
    target: 'advance',
    label: 'Аванс',
    limit: 'advance',
    basis: 'КТ, чл. 272, ал. 1, т. 1',
    recurring: true,
  },
  garnishment: { ...garnishment, limit: 'no_children', label: 'Запор (без деца на издръжка)' },
  garnishment_children: { ...garnishment, limit: 'children', label: 'Запор (с деца на издръжка)' },
  maintenance: {
    ...garnishment,
    limit: 'maintenance',
    label: 'Запор за текуща издръжка',
    basis: 'КТ, чл. 272, ал. 1, т. 5; ГПК, чл. 446, ал. 4',
    hint: 'Присъдената месечна издръжка се удържа изцяло, преди другите запори. За неплатена издръжка от минали месеци изберете обикновен запор.',
  },
  overpaid: {
    group: 'deduction',
    target: 'staff',
    label: 'Надвзета сума (техническа грешка)',
    limit: 'total',
    basis: 'КТ, чл. 272, ал. 1, т. 2',
    recurring: false,
  },
  liability: {
    group: 'deduction',
    target: 'staff',
    label: 'Имуществена отговорност',
    limit: 'total',
    basis: 'КТ, чл. 272, ал. 1, т. 6; чл. 210, ал. 4',
    recurring: true,
    hint: 'Нужна е заповед на работодателя, която не е оспорена в срок.',
  },
  loan: {
    group: 'deduction',
    target: 'staff',
    label: 'Вноска по заем от фирмата',
    basis: consent,
    recurring: true,
    hint: 'Нужно е писмено съгласие на служителя.',
  },
  third_party: {
    group: 'deduction',
    target: 'third',
    label: 'Удръжка за друг (синдикат, застраховка)',
    basis: consent,
    recurring: true,
    hint: 'Нужно е писмено съгласие на служителя. Удръжката не намалява данъка.',
  },
};

/** What the office should know about a kind, in one line. */
export function payItemTreatment(kind: PayItemKind): string {
  const r = PAY_ITEM_RULE[kind];
  if (r.group === 'deduction') return 'Удържа се от нетната заплата.';
  return `${r.insurable ? 'Осигурява се' : 'Не се осигурява'}, ${r.taxable ? 'облага се' : 'не се облага'} с данък.`;
}

/** An entered item. Months are YYYY-MM; `toMonth` null: every month until it is stopped. */
export type PayItemEntry = {
  kind: PayItemKind;
  amount: string;
  note: string;
  fromMonth: string;
  toMonth: string | null;
};

export const appliesIn = (x: PayItemEntry, month: string) =>
  x.fromMonth <= month && (x.toMonth === null || x.toMonth >= month);

const amountFor = (x: PayItemEntry, r: Addition, worked: number, working: number) =>
  r.perWorkedDay
    ? roundHalfUp(new Decimal(x.amount).times(worked).dividedBy(working))
    : new Decimal(x.amount);

/** The items of a month as input of `calculatePay`. */
export function payItemsFor(
  entries: readonly PayItemEntry[],
  month: string,
  workedDays: number,
  workingDays: number,
): { items: PayItem[]; deductions: Deduction[] } {
  const items: PayItem[] = [];
  const deductions: Deduction[] = [];
  for (const x of entries) {
    if (!appliesIn(x, month)) continue;
    const r = PAY_ITEM_RULE[x.kind];
    const label = x.note ? `${r.label}: ${x.note}` : r.label;
    if (r.group === 'deduction') {
      deductions.push({
        label,
        amount: x.amount,
        basis: r.basis,
        target: r.target,
        ...(r.limit ? { limit: r.limit } : {}),
      });
      continue;
    }
    const days = r.perWorkedDay && workedDays < workingDays;
    items.push({
      label: days ? `${label} (${workedDays} от ${workingDays} дни)` : label,
      amount: toMoneyString(amountFor(x, r, workedDays, workingDays)),
      insurable: r.insurable,
      taxable: r.taxable,
      outsideMinimum: r.outsideMinimum ?? false,
      basis: `${r.basis}. ${payItemTreatment(x.kind)}`,
    });
  }
  return { items, deductions };
}

/** What the items of a month add to the remuneration behind an average (НСОРЗ, чл. 17 и 20). */
export function itemsInAverage(
  entries: readonly PayItemEntry[],
  month: string,
  average: 'leave' | 'sick',
  workedDays: number,
  workingDays: number,
): string {
  let sum = new Decimal(0);
  for (const x of entries) {
    const r = PAY_ITEM_RULE[x.kind];
    if (r.group !== 'addition' || !appliesIn(x, month)) continue;
    if (average === 'leave' ? r.leaveBase : r.sickBase) {
      sum = sum.plus(amountFor(x, r, workedDays, workingDays));
    }
  }
  return toMoneyString(sum);
}

/** The permanent supplements agreed for a full month. */
export function agreedSupplements(entries: readonly PayItemEntry[], month: string): string {
  return toMoneyString(
    entries
      .filter((x) => x.kind === 'permanent' && appliesIn(x, month))
      .reduce((s, x) => s.plus(x.amount), new Decimal(0)),
  );
}
