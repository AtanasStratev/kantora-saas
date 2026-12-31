/**
 * The VAT return (справка-декларация) and the three files for НАП, DEKLAR.TXT, PRODAGBI.TXT
 * and POKUPKI.TXT (ADR-0020). Field codes, order, lengths, formats and the sums are
 * those of ППЗДДС приложение № 12 (docs/legal/vat); nothing here is from memory. Pure:
 * records are strings; the caller encodes them in windows-1251 (cp1251.ts).
 */
import Decimal from 'decimal.js';
import { cp1251Unsupported } from './cp1251';
import { roundHalfUp } from './rounding';
import type { PurchaseField, SalesField } from './vat-ledger';

const D = Decimal.clone({ precision: 40 });

// ---------------------------------------------------------------------------
// The return's cells (DEKLAR.TXT, fields 01-xx)
// ---------------------------------------------------------------------------
export type ReturnCell =
  | '01-01'
  | '01-20'
  | '01-11'
  | '01-21'
  | '01-12'
  | '01-22'
  | '01-23'
  | '01-13'
  | '01-24'
  | '01-14'
  | '01-15'
  | '01-16'
  | '01-17'
  | '01-18'
  | '01-19'
  | '01-30'
  | '01-31'
  | '01-41'
  | '01-32'
  | '01-42'
  | '01-43'
  | '01-33'
  | '01-40'
  | '01-50'
  | '01-60'
  | '01-70'
  | '01-71'
  | '01-80'
  | '01-81'
  | '01-82';

/** In the order of the DEKLAR.TXT table, with their names (shortened where long). */
export const RETURN_CELLS: readonly { code: ReturnCell; label: string }[] = [
  { code: '01-01', label: 'Общ размер на данъчните основи за облагане с ДДС' },
  { code: '01-20', label: 'Всичко начислен ДДС' },
  { code: '01-11', label: 'ДО на облагаемите доставки със ставка 20 %' },
  { code: '01-21', label: 'Начислен ДДС 20 %' },
  { code: '01-12', label: 'ДО на ВОП и на получени доставки по чл. 82, ал. 2–6' },
  { code: '01-22', label: 'Начислен данък за ВОП и доставки по чл. 82, ал. 2–6' },
  { code: '01-23', label: 'Начислен данък за доставки за лични нужди' },
  { code: '01-13', label: 'ДО на облагаемите доставки със ставка 9 %' },
  { code: '01-24', label: 'Начислен ДДС 9 %' },
  { code: '01-14', label: 'ДО със ставка 0 % по глава трета от ЗДДС' },
  { code: '01-15', label: 'ДО със ставка 0 % за ВОД на стоки' },
  { code: '01-16', label: 'ДО 0 % по чл. 140, 146 и 173 ЗДДС' },
  { code: '01-17', label: 'ДО на услуги по чл. 21, ал. 2 в друга държава членка' },
  {
    code: '01-18',
    label:
      'ДО на доставки с право на данъчен кредит по чл. 69, ал. 2 и дистанционни продажби в друга държава членка',
  },
  { code: '01-19', label: 'ДО на освободени доставки и освободени ВОП' },
  { code: '01-30', label: 'ДО и данък без право на данъчен кредит или без данък' },
  { code: '01-31', label: 'ДО с право на пълен данъчен кредит' },
  { code: '01-41', label: 'Начислен ДДС с право на пълен данъчен кредит' },
  { code: '01-32', label: 'ДО с право на частичен данъчен кредит' },
  { code: '01-42', label: 'Начислен ДДС с право на частичен данъчен кредит' },
  { code: '01-43', label: 'Годишна корекция по чл. 73, ал. 8' },
  { code: '01-33', label: 'Коефициент по чл. 73, ал. 5' },
  { code: '01-40', label: 'Общо данъчен кредит (кл. 41 + кл. 42 × кл. 33 + кл. 43)' },
  { code: '01-50', label: 'ДДС за внасяне (кл. 20 − кл. 40 ≥ 0)' },
  { code: '01-60', label: 'ДДС за възстановяване (кл. 20 − кл. 40 < 0)' },
  { code: '01-70', label: 'Данък за внасяне от кл. 50, приспаднат по чл. 92, ал. 1' },
  { code: '01-71', label: 'Данък за внасяне от кл. 50, внесен ефективно' },
  { code: '01-80', label: 'ДДС за възстановяване по чл. 92, ал. 1' },
  { code: '01-81', label: 'ДДС за възстановяване по чл. 92, ал. 3' },
  { code: '01-82', label: 'ДДС за възстановяване по чл. 92, ал. 4' },
];

export type ReturnChoices = {
  /** Cell 33: the coefficient by чл. 73, ал. 5, 0.00–1.00. */
  coefficient: string;
  /** Cell 70: the part of cell 50 deducted by чл. 92, ал. 1 (from an earlier refund). */
  deducted: string;
  /** Cells 80–82: the part of cell 60 to be refunded by чл. 92, ал. 1, 3, 4. */
  refund80: string;
  refund81: string;
  refund82: string;
};
export const NO_CHOICES: ReturnChoices = {
  coefficient: '0.00',
  deducted: '0.00',
  refund80: '0.00',
  refund81: '0.00',
  refund82: '0.00',
};

export type VatReturn = { cells: Record<ReturnCell, string>; problems: string[] };

/**
 * The cells from the ledgers' totals, by the formulas of the DEKLAR.TXT table:
 * 01-12 = 02-12 + 02-26, 01-18 = 02-18 + 02-25, 01-30 = 03-30 + 03-44,
 * 01-40 = 01-41 + 01-42 × 01-33 + 01-43, 01-50 / 01-60 from 01-20 − 01-40.
 * Only documents of kind 01–03 and 09 exist in the program, so no record is excluded (the
 * annex excludes kinds 11, 12, 13, 94, 05 and 04).
 */
export function vatReturn(
  sales: Record<SalesField, string>,
  purchases: Record<PurchaseField, string>,
  choices: ReturnChoices,
): VatReturn {
  const s = (k: SalesField) => new D(sales[k] ?? '0');
  const p = (k: PurchaseField) => new D(purchases[k] ?? '0');
  const problems: string[] = [];
  const k = new D(choices.coefficient);
  if (!/^\d\.\d{2}$/.test(choices.coefficient) || k.lt(0) || k.gt(1)) {
    problems.push('Коефициентът (кл. 33) е между 0,00 и 1,00, с два знака.');
  }
  // PENDING VERIFICATION (ADR-0020): the rounding of кл. 42 × кл. 33 (to the cent, half up).
  const credit = p('03-41')
    .plus(roundHalfUp(p('03-42').times(k), 2))
    .plus(p('03-43'));
  const due = s('02-20').minus(credit);
  const c50 = due.isNegative() ? new D(0) : due;
  const c60 = due.isNegative() ? due.abs() : new D(0);
  const c70 = new D(choices.deducted);
  if (c70.lt(0) || c70.gt(c50)) problems.push('Кл. 70 е между 0 и сумата за внасяне (кл. 50).');
  const refunds = [choices.refund80, choices.refund81, choices.refund82].map((x) => new D(x));
  if (refunds.some((x) => x.lt(0)) || refunds.reduce((a, b) => a.plus(b), new D(0)).gt(c60)) {
    problems.push('Кл. 80–82 заедно не надвишават сумата за възстановяване (кл. 60).');
  }
  const f = (x: Decimal) => x.toFixed(2);
  return {
    problems,
    cells: {
      '01-01': f(s('02-10')),
      '01-20': f(s('02-20')),
      '01-11': f(s('02-11')),
      '01-21': f(s('02-21')),
      '01-12': f(s('02-12').plus(s('02-26'))),
      '01-22': f(s('02-22')),
      '01-23': f(s('02-23')),
      '01-13': f(s('02-13')),
      '01-24': f(s('02-24')),
      '01-14': f(s('02-14')),
      '01-15': f(s('02-15')),
      '01-16': f(s('02-16')),
      '01-17': f(s('02-17')),
      '01-18': f(s('02-18').plus(s('02-25'))),
      '01-19': f(s('02-19')),
      '01-30': f(p('03-30').plus(p('03-44'))),
      '01-31': f(p('03-31')),
      '01-41': f(p('03-41')),
      '01-32': f(p('03-32')),
      '01-42': f(p('03-42')),
      '01-43': f(p('03-43')),
      '01-33': k.toFixed(2),
      '01-40': f(credit),
      '01-50': f(c50),
      '01-60': f(c60),
      '01-70': f(c70),
      '01-71': f(c50.minus(c70)),
      '01-80': f(refunds[0] ?? new D(0)),
      '01-81': f(refunds[1] ?? new D(0)),
      '01-82': f(refunds[2] ?? new D(0)),
    },
  };
}

// ---------------------------------------------------------------------------
// Fixed-width fields (приложение № 12, "Изисквания към съдържанието на полетата")
// ---------------------------------------------------------------------------
export type Fmt = { kind: 'sym' | 'num' | 'date'; len: number };
export class FieldError extends Error {}

/**
 * "Символен": left-aligned, padded with spaces, characters 0x20–0xFF of windows-1251.
 * "Цифров": right-aligned, no leading zeros, "." for the cents and "-" only.
 * "Дата": dd/mm/yyyy; empty = spaces.
 */
export function field(value: string, fmt: Fmt, name: string): string {
  if (fmt.kind === 'date') {
    if (!value) return ' '.repeat(10);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!m) throw new FieldError(`${name}: невалидна дата „${value}“.`);
    return `${m[3]}/${m[2]}/${m[1]}`;
  }
  if (fmt.kind === 'num') {
    if (!/^-?\d+(\.\d+)?$/.test(value) && value !== '') {
      throw new FieldError(`${name}: „${value}“ не е число.`);
    }
    if (value.length > fmt.len)
      throw new FieldError(`${name}: „${value}“ е по-дълго от ${fmt.len} знака.`);
    return value.padStart(fmt.len, ' ');
  }
  if ([...value].some((ch) => ch.charCodeAt(0) < 0x20)) {
    throw new FieldError(`${name}: съдържа управляващ знак.`);
  }
  const bad = cp1251Unsupported(value);
  if (bad.length)
    throw new FieldError(`${name}: знаците ${bad.join(' ')} не са в кодировка windows-1251.`);
  if ([...value].length > fmt.len) {
    throw new FieldError(`${name}: „${value}“ е по-дълго от ${fmt.len} знака.`);
  }
  return value.padEnd(fmt.len, ' ');
}

const sym = (len: number): Fmt => ({ kind: 'sym', len });
const num = (len: number): Fmt => ({ kind: 'num', len });
const date: Fmt = { kind: 'date', len: 10 };

/** DEKLAR.TXT: one record. Header 00-01 … 00-06, then the cells in the table's order. */
export const DEKLAR_LAYOUT: readonly (readonly [string, Fmt])[] = [
  ['00-01', sym(15)],
  ['00-02', sym(50)],
  ['00-03', sym(6)],
  ['00-04', sym(50)],
  ['00-05', num(15)],
  ['00-06', num(15)],
  ...RETURN_CELLS.map((c) => [c.code, c.code === '01-33' ? num(4) : num(15)] as const),
];

/** PRODAGBI.TXT: one record per document, fields 02-00 … 02-27 in the table's order. */
export const SALES_LAYOUT: readonly (readonly [string, Fmt])[] = [
  ['02-00', sym(15)],
  ['02-01', sym(6)],
  ['02-02', num(4)],
  ['02-03', num(15)],
  ['02-04', sym(2)],
  ['02-05', sym(20)],
  ['02-06', date],
  ['02-07', sym(15)],
  ['02-08', sym(50)],
  ['02-09', sym(30)],
  ...(
    [
      '02-10',
      '02-20',
      '02-11',
      '02-21',
      '02-12',
      '02-26',
      '02-22',
      '02-23',
      '02-13',
      '02-24',
      '02-14',
      '02-15',
      '02-16',
      '02-17',
      '02-18',
      '02-19',
      '02-25',
    ] as const
  ).map((c) => [c, num(15)] as const),
  ['02-27', sym(2)],
];

/** POKUPKI.TXT: one record per document, fields in the table's order (03-02 first). */
export const PURCHASE_LAYOUT: readonly (readonly [string, Fmt])[] = [
  ['03-02', sym(15)],
  ['03-01', sym(6)],
  ['03-03', num(4)],
  ['03-04', num(15)],
  ['03-05', sym(2)],
  ['03-06', sym(20)],
  ['03-07', date],
  ['03-08', sym(15)],
  ['03-09', sym(50)],
  ['03-10', sym(30)],
  ...(['03-30', '03-31', '03-41', '03-32', '03-42', '03-43', '03-44'] as const).map(
    (c) => [c, num(15)] as const,
  ),
  ['03-45', sym(2)],
];

export const recordLength = (layout: readonly (readonly [string, Fmt])[]) =>
  layout.reduce((s, [, f]) => s + f.len, 0);

/** One record from values by field code (missing = empty). Throws FieldError. */
export function record(
  layout: readonly (readonly [string, Fmt])[],
  values: Record<string, string>,
): string {
  return layout.map(([code, fmt]) => field(values[code] ?? '', fmt, code)).join('');
}

/** Records joined as the annex requires: CR LF between records (none after the last). */
export const joinRecords = (records: readonly string[]) => records.join('\r\n');
