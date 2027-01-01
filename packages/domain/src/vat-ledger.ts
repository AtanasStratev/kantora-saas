/**
 * The purchase and sales ledgers (ADR-0019): the columns of ППЗДДС приложение № 12
 * (docs/legal/vat, with ДВ бр. 116/2026), and which column each amount of a document goes
 * to. Pure. Field codes and the sums of 02-10, 02-20 and 03-30 are copied from the annex,
 * not invented.
 */
import Decimal from 'decimal.js';
import { VIES_COUNTRIES } from './vies-check';
import type { VatDirection, VatDocumentKind, VatEntryKind } from './vat';
import type { VatChargeBasis } from './vat-protocol';

const D = Decimal.clone({ precision: 40 });

export type VatTreatment =
  | 'domestic_20'
  | 'domestic_9'
  | 'zero_ch3'
  | 'zero_icd'
  | 'zero_140_146_173'
  | 'services_21_2'
  | 'supply_69_2'
  | 'exempt'
  | 'triangular_sale'
  | 'no_credit'
  | 'full_credit'
  | 'partial_credit'
  | 'triangular_purchase';

/** Labels as the annex names the columns (shortened only where marked "…"). */
export const TREATMENT_LABEL: Record<VatTreatment, string> = {
  domestic_20: 'Облагаема доставка 20 % (кл. 11/21)',
  domestic_9: 'Облагаема доставка 9 % (кл. 13/24)',
  zero_ch3: '0 % по глава трета от ЗДДС (кл. 14)',
  zero_icd: '0 % ВОД на стоки (кл. 15)',
  zero_140_146_173: '0 % по чл. 140, чл. 146, ал. 1 и чл. 173 ЗДДС (кл. 16)',
  services_21_2: 'Услуги по чл. 21, ал. 2 ЗДДС в друга държава членка (кл. 17)',
  supply_69_2: 'Чл. 69, ал. 2 и дистанционни продажби в друга държава членка (кл. 18)',
  exempt: 'Освободени доставки и освободени ВОП (кл. 19)',
  triangular_sale: 'Посредник в тристранна операция (кл. 25)',
  no_credit: 'Без право на данъчен кредит или без данък (кл. 30)',
  full_credit: 'С право на пълен данъчен кредит (кл. 31/41)',
  partial_credit: 'С право на частичен данъчен кредит (кл. 32/42)',
  triangular_purchase: 'Придобиване от посредник в тристранна операция (кл. 44)',
};

export const SALE_TREATMENTS: readonly VatTreatment[] = [
  'domestic_20',
  'domestic_9',
  'zero_ch3',
  'zero_icd',
  'zero_140_146_173',
  'services_21_2',
  'supply_69_2',
  'exempt',
  'triangular_sale',
];
export const PURCHASE_TREATMENTS: readonly VatTreatment[] = [
  'full_credit',
  'partial_credit',
  'no_credit',
  'triangular_purchase',
];

/** ППЗДДС чл. 56: the right to credit decides the column; a triangular purchase is no import. */
export const CUSTOMS_TREATMENTS: readonly VatTreatment[] = [
  'full_credit',
  'partial_credit',
  'no_credit',
];
/**
 * ППЗДДС чл. 112: totals by rate (20, 9 and 0 %), the exempt supplies and the others without
 * tax. The supplies to another member state that VIES lists by customer are not in a report.
 */
export const REPORT_TREATMENTS: readonly VatTreatment[] = [
  'domestic_20',
  'domestic_9',
  'zero_ch3',
  'zero_140_146_173',
  'supply_69_2',
  'exempt',
];
export function treatmentsFor(
  direction: VatDirection,
  kind: VatEntryKind,
): readonly VatTreatment[] {
  if (kind === 'customs') return CUSTOMS_TREATMENTS;
  if (kind === 'sales_report') return REPORT_TREATMENTS;
  return direction === 'purchase' ? PURCHASE_TREATMENTS : SALE_TREATMENTS;
}

/**
 * The rate a treatment requires: a fixed legal_parameter key, "any" (the purchase
 * treatments: the rate is the supplier's), or null (no tax at all). Same rule as the
 * database constraint vat_document_line_treatment_rate_check.
 */
export function treatmentRate(t: VatTreatment): string | 'any' | null {
  switch (t) {
    case 'domestic_20':
      return 'vat_rate_standard';
    case 'domestic_9':
      return 'vat_rate_reduced_9';
    case 'zero_ch3':
    case 'zero_icd':
    case 'zero_140_146_173':
      return 'vat_rate_zero';
    case 'no_credit':
    case 'full_credit':
    case 'partial_credit':
      return 'any';
    default:
      return null;
  }
}

/** The treatment a new line starts with, from its direction and rate. */
export function defaultTreatment(direction: VatDirection, rateKey: string): VatTreatment {
  if (direction === 'purchase') return 'full_credit';
  if (rateKey === 'vat_rate_reduced_9') return 'domestic_9';
  if (rateKey === 'vat_rate_zero') return 'zero_ch3';
  return 'domestic_20';
}

/** "Вид на документа" codes of приложение № 12 for the kinds the program issues. */
export const VAT_KIND_CODE: Record<VatDocumentKind, string> = {
  invoice: '01',
  debit_note: '02',
  credit_note: '03',
  protocol: '09',
  protocol_decrease: '09',
  customs: '07',
  sales_report: '81',
};
/** NRA's manual v15.01: the counterparty may be empty for a report of sales (81). */
export const counterpartyOptional = (kindCode: string): boolean =>
  kindCode === VAT_KIND_CODE.sales_report;

/**
 * "Идентификационен номер на контрагента" (02-07, 03-08; NRA's manual v15.01): the VAT number
 * issued in Bulgaria or another member state, else the ЕИК; a foreign person with neither gets
 * the fixed code. Empty = a Bulgarian counterparty with missing data, which is a problem.
 */
export const FOREIGN_COUNTERPARTY_CODE = '999999999999999';
export function ledgerCounterpartyId(p: {
  vatNumber: string | null;
  eik: string | null;
  country: string;
}): string {
  const prefix = p.vatNumber?.slice(0, 2) ?? '';
  if (p.vatNumber && (prefix === 'BG' || (VIES_COUNTRIES as readonly string[]).includes(prefix)))
    return p.vatNumber;
  if (p.eik) return p.eik;
  return p.country === 'BG' ? (p.vatNumber ?? '') : FOREIGN_COUNTERPARTY_CODE;
}

export type SalesField =
  | '02-10'
  | '02-20'
  | '02-11'
  | '02-21'
  | '02-12'
  | '02-26'
  | '02-22'
  | '02-23'
  | '02-13'
  | '02-24'
  | '02-14'
  | '02-15'
  | '02-16'
  | '02-17'
  | '02-18'
  | '02-19'
  | '02-25';
export type PurchaseField = '03-30' | '03-31' | '03-41' | '03-32' | '03-42' | '03-43' | '03-44';

/** The value columns in the order of the annex's tables, with their names. */
export const SALES_FIELDS: readonly { code: SalesField; label: string }[] = [
  { code: '02-10', label: 'Общ размер на данъчните основи за облагане с ДДС' },
  { code: '02-20', label: 'Всичко начислен ДДС' },
  { code: '02-11', label: 'ДО на облагаемите доставки със ставка 20 %' },
  { code: '02-21', label: 'Начислен ДДС 20 %' },
  { code: '02-12', label: 'ДО на ВОП' },
  { code: '02-26', label: 'ДО по получените доставки по чл. 82, ал. 2–5 ЗДДС' },
  { code: '02-22', label: 'Начислен ДДС за ВОП и за доставки по чл. 82, ал. 2–5' },
  { code: '02-23', label: 'Начислен данък за доставки за лични нужди' },
  { code: '02-13', label: 'ДО на облагаемите доставки със ставка 9 %' },
  { code: '02-24', label: 'Начислен ДДС 9 %' },
  { code: '02-14', label: 'ДО на доставките със ставка 0 % по глава трета' },
  { code: '02-15', label: 'ДО на доставките със ставка 0 % на ВОД на стоки' },
  { code: '02-16', label: 'ДО 0 % по чл. 140, чл. 146, ал. 1 и чл. 173' },
  { code: '02-17', label: 'ДО на услуги по чл. 21, ал. 2 в друга държава членка' },
  // Reworded by ДВ бр. 116/2026, §§ 28–30 (docs/legal/vat); the same amounts as before.
  {
    code: '02-18',
    label:
      'ДО на доставки с право на данъчен кредит по чл. 69, ал. 2 и дистанционни продажби в друга държава членка',
  },
  { code: '02-19', label: 'ДО на освободени доставки и освободени ВОП' },
  { code: '02-25', label: 'ДО като посредник в тристранни операции' },
];
export const PURCHASE_FIELDS: readonly { code: PurchaseField; label: string }[] = [
  { code: '03-30', label: 'ДО и данък без право на данъчен кредит или без данък' },
  { code: '03-31', label: 'ДО с право на пълен данъчен кредит' },
  { code: '03-41', label: 'ДДС с право на пълен данъчен кредит' },
  { code: '03-32', label: 'ДО с право на частичен данъчен кредит' },
  { code: '03-42', label: 'ДДС с право на частичен данъчен кредит' },
  { code: '03-43', label: 'Годишна корекция по чл. 73, ал. 8' },
  { code: '03-44', label: 'ДО при придобиване от посредник в тристранна операция' },
];

export type LedgerLineInput = { treatment: VatTreatment; net: string; vat: string };

/** The base's column in the sales ledger for a protocol; its tax goes to 02-22. */
const CHARGE_COLUMN: Record<VatChargeBasis, SalesField> = {
  acquisition: '02-12',
  foreign_supplier: '02-26',
  annex2_part1: '02-26',
  annex2_part2: '02-26',
  acquisition_exempt: '02-19',
};

/** −1 for a document that takes away: the amounts themselves are kept without a sign. */
export const vatKindSign = (kind: VatDocumentKind): LedgerSign =>
  kind === 'credit_note' || kind === 'protocol_decrease' ? -1 : 1;
/** 1, −1 (a decrease or an annulment) or 0 (annulled in its own month). */
export type LedgerSign = -1 | 0 | 1;

const signed = <K extends string>(f: Record<K, Decimal>, sign: LedgerSign) =>
  // "+ 0" turns Decimal's −0 into 0.
  Object.fromEntries(
    Object.entries<Decimal>(f).map(([k, v]) => [k, v.times(sign).plus(0).toFixed(2)]),
  ) as Record<K, string>;

/**
 * The value fields of one document's ledger record. A credit note is recorded with
 * negative values; all value fields of a record have the same sign (приложение № 12).
 * A protocol is in both ledgers: here its base and self-charged tax, by its ground.
 */
export function salesLedgerFields(
  kind: VatDocumentKind,
  lines: readonly LedgerLineInput[],
  basis: VatChargeBasis | null = null,
  sign: LedgerSign = vatKindSign(kind),
): Record<SalesField, string> {
  const f = Object.fromEntries(SALES_FIELDS.map((x) => [x.code, new D(0)])) as Record<
    SalesField,
    Decimal
  >;
  const add = (k: SalesField, v: string) => {
    f[k] = f[k].plus(v);
  };
  for (const l of lines) {
    if (basis) {
      add(CHARGE_COLUMN[basis], l.net);
      add('02-22', l.vat);
      continue;
    }
    switch (l.treatment) {
      case 'domestic_20':
        add('02-11', l.net);
        add('02-21', l.vat);
        break;
      case 'domestic_9':
        add('02-13', l.net);
        add('02-24', l.vat);
        break;
      case 'zero_ch3':
        add('02-14', l.net);
        break;
      case 'zero_icd':
        add('02-15', l.net);
        break;
      case 'zero_140_146_173':
        add('02-16', l.net);
        break;
      case 'services_21_2':
        add('02-17', l.net);
        break;
      case 'supply_69_2':
        add('02-18', l.net);
        break;
      case 'exempt':
        add('02-19', l.net);
        break;
      case 'triangular_sale':
        add('02-25', l.net);
        break;
      default:
        throw new Error(`${l.treatment} is not a sale treatment`);
    }
  }
  // приложение № 12: 02-10 = 02-11 + 02-12 + 02-13 + 02-14 + 02-15 + 02-16 + 02-26;
  // 02-20 = 02-21 + 02-22 + 02-23 + 02-24.
  f['02-10'] = (['02-11', '02-12', '02-13', '02-14', '02-15', '02-16', '02-26'] as const).reduce(
    (s, k) => s.plus(f[k]),
    new D(0),
  );
  f['02-20'] = (['02-21', '02-22', '02-23', '02-24'] as const).reduce(
    (s, k) => s.plus(f[k]),
    new D(0),
  );
  return signed(f, sign);
}

export function purchaseLedgerFields(
  kind: VatDocumentKind,
  lines: readonly LedgerLineInput[],
  sign: LedgerSign = vatKindSign(kind),
): Record<PurchaseField, string> {
  const f = Object.fromEntries(PURCHASE_FIELDS.map((x) => [x.code, new D(0)])) as Record<
    PurchaseField,
    Decimal
  >;
  for (const l of lines) {
    switch (l.treatment) {
      case 'no_credit':
        // "Данъчна основа и данък ... без право на данъчен кредит": base and tax together.
        f['03-30'] = f['03-30'].plus(l.net).plus(l.vat);
        break;
      case 'full_credit':
        f['03-31'] = f['03-31'].plus(l.net);
        f['03-41'] = f['03-41'].plus(l.vat);
        break;
      case 'partial_credit':
        f['03-32'] = f['03-32'].plus(l.net);
        f['03-42'] = f['03-42'].plus(l.vat);
        break;
      case 'triangular_purchase':
        f['03-44'] = f['03-44'].plus(l.net);
        break;
      default:
        throw new Error(`${l.treatment} is not a purchase treatment`);
    }
  }
  return signed(f, sign);
}
