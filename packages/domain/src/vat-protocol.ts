/**
 * Protocols by чл. 117 ЗДДС (ADR-0064): the VAT a company charges itself as the recipient.
 * Pure. The terms (15 days, the 15th day) arrive as parameters from legal_parameter; the
 * column and code of each ground are those of ППЗДДС приложение № 12 (docs/legal/vat).
 */
import Decimal from 'decimal.js';
import type { EntryProblem, Side } from './journal';
import { vatAmount } from './rounding';
import { vatTotals, type VatLine, type VatSettings } from './vat';
import type { VatTreatment } from './vat-ledger';

const D = Decimal.clone({ precision: 40 });

export type VatChargeBasis =
  'acquisition' | 'acquisition_exempt' | 'foreign_supplier' | 'annex2_part1' | 'annex2_part2';

export const VAT_CHARGE_BASES: readonly VatChargeBasis[] = [
  'acquisition',
  'foreign_supplier',
  'annex2_part1',
  'annex2_part2',
  'acquisition_exempt',
];

export const CHARGE_BASIS_LABEL: Record<VatChargeBasis, string> = {
  acquisition: 'Стоки от друга държава от ЕС (ВОП, чл. 84)',
  foreign_supplier: 'Услуги от доставчик извън България (чл. 82, ал. 2)',
  annex2_part1: 'Отпадъци и услуги с тях (чл. 163а, приложение № 2, част първа)',
  annex2_part2: 'Зърно и технически култури (чл. 163а, приложение № 2, част втора)',
  acquisition_exempt: 'Освободено ВОП, без данък (чл. 65)',
};

/** "Основание за начисляване или неначисляване на данъка" (чл. 117, ал. 2, т. 7), by default. */
export const CHARGE_BASIS_GROUND: Record<VatChargeBasis, string> = {
  acquisition: 'чл. 84 от ЗДДС',
  foreign_supplier: 'чл. 82, ал. 2 от ЗДДС',
  annex2_part1: 'чл. 163а, ал. 2 от ЗДДС, приложение № 2, част първа',
  annex2_part2: 'чл. 163а, ал. 2 от ЗДДС, приложение № 2, част втора',
  acquisition_exempt: 'чл. 65 и чл. 86, ал. 3 от ЗДДС: освободено вътреобщностно придобиване',
};

/** Column 8а (02-27, 03-45) "Доставка по чл. 163а или внос по чл. 167а". */
export const CHARGE_BASIS_SUPPLY_CODE: Record<VatChargeBasis, string> = {
  acquisition: '',
  foreign_supplier: '',
  annex2_part1: '01',
  annex2_part2: '02',
  acquisition_exempt: '',
};

/** Goods need a quantity on the protocol; services only their kind (чл. 117, ал. 2, т. 3). */
export const needsQuantity = (b: VatChargeBasis) =>
  b === 'acquisition' || b === 'acquisition_exempt' || b === 'annex2_part2';
export const isAcquisition = (b: VatChargeBasis) =>
  b === 'acquisition' || b === 'acquisition_exempt';

/** Which credit right a protocol line may have. */
export type ProtocolTreatment = 'full_credit' | 'partial_credit' | 'no_credit';
export const PROTOCOL_TREATMENTS: readonly ProtocolTreatment[] = [
  'full_credit',
  'partial_credit',
  'no_credit',
];

export type ProtocolTerms = {
  /** legal_parameter vat_protocol_issue_days: days to issue the protocol. */
  issueDays: number;
  /** legal_parameter vat_acquisition_chargeable_day: day of the next month. */
  chargeableDay: number;
};
export type ProtocolDates = {
  chargeableDate: string;
  /** The last day to issue the protocol. */
  dueDate: string;
  late: boolean;
  /** Before the tax is chargeable: the protocol cannot be issued yet (чл. 86, ал. 1). */
  early: boolean;
  /** First day of the month the tax is due for: the month of the sales ledger. */
  chargeMonth: string;
};

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (s: string) => new Date(`${s}T00:00:00Z`);

/**
 * When the tax is chargeable and for which month it is due. Same rules as the trigger
 * guard_vat_document, which has the last word; the form shows them before posting.
 *   - goods from another member state: the 15th of the next month (чл. 63, ал. 3), or the
 *     invoice date when earlier and not for an advance payment (ал. 4 and 5);
 *   - other grounds, and a change of the base: the tax event itself;
 *   - month: that of the protocol, or, when issued late, of the chargeable date (чл. 86,
 *     ал. 2; ППЗДДС чл. 81, ал. 5).
 */
export function protocolDates(
  p: {
    basis: VatChargeBasis;
    taxEventDate: string;
    issueDate: string;
    supplierDocDate: string | null;
    supplierDocAdvance: boolean;
    isChange: boolean;
  },
  terms: ProtocolTerms,
): ProtocolDates {
  let chargeableDate = p.taxEventDate;
  if (!p.isChange && isAcquisition(p.basis)) {
    const e = utc(p.taxEventDate);
    chargeableDate = iso(
      new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() + 1, terms.chargeableDay)),
    );
    if (p.supplierDocDate && !p.supplierDocAdvance && p.supplierDocDate < chargeableDate) {
      chargeableDate = p.supplierDocDate;
    }
  }
  const due = utc(chargeableDate);
  due.setUTCDate(due.getUTCDate() + terms.issueDays);
  const dueDate = iso(due);
  const late = p.issueDate > dueDate;
  return {
    chargeableDate,
    dueDate,
    late,
    early: p.issueDate < chargeableDate,
    chargeMonth: `${(late ? chargeableDate : p.issueDate).slice(0, 7)}-01`,
  };
}

/** Problems that prevent posting. The company computes the tax itself: to the cent. */
export function protocolProblems(
  basis: VatChargeBasis,
  lines: readonly (VatLine & { treatment: VatTreatment })[],
  settings: VatSettings,
): EntryProblem[] {
  const out: EntryProblem[] = [];
  if (lines.length === 0) out.push({ code: 'NO_LINES', message: 'Протоколът няма редове.' });
  lines.forEach((l, i) => {
    const n = i + 1;
    if (!/^\d+(\.\d{1,2})?$/.test(l.net) || new D(l.net).isZero()) {
      out.push({ code: 'BAD_NET', message: `Ред ${n}: данъчната основа трябва да е положителна.` });
      return;
    }
    const computed = vatAmount(l.net, l.ratePercent);
    if (!/^\d+(\.\d{1,2})?$/.test(l.vat) || !computed.eq(l.vat)) {
      out.push({
        code: 'VAT_MISMATCH',
        message: `Ред ${n}: начисленият ДДС е ${computed.toFixed(2).replace('.', ',')} (по ставката).`,
      });
    }
    if (!(PROTOCOL_TREATMENTS as readonly VatTreatment[]).includes(l.treatment)) {
      out.push({ code: 'BAD_TREATMENT', message: `Ред ${n}: изберете право на данъчен кредит.` });
    }
    if (basis === 'acquisition_exempt' && (!computed.isZero() || l.treatment !== 'no_credit')) {
      out.push({
        code: 'EXEMPT',
        message: `Ред ${n}: при освободено ВОП ставката е 0 % и няма данъчен кредит.`,
      });
    }
  });
  for (const [id, label] of [
    [settings.supplierAccountId, 'сметка за доставчиците'],
    [settings.inputVatAccountId, 'сметка за ДДС за покупките'],
    [settings.outputVatAccountId, 'сметка за ДДС за продажбите'],
  ] as const) {
    if (!id) out.push({ code: 'NO_SETTING', message: `В настройките на ДДС липсва ${label}.` });
  }
  return out;
}

export type ProtocolPostingLine = {
  accountId: string;
  side: Side;
  amount: string;
  description: string;
  /** Which document the line names: the supplier's invoice, the protocol, or none. */
  document: 'supplier' | 'protocol' | null;
  quantity?: string | null;
};

/**
 * Two entries. The supply: Дт the lines, Кт the supplier, without VAT (the supplier is owed
 * only the net). The charge: Кт output VAT for the whole tax; Дт input VAT for the part with a
 * right to credit, and Дт the line's own account for the part without (it is a cost). A
 * decrease swaps the sides. No tax, no second entry.
 */
export function protocolPostingLines(
  decrease: boolean,
  lines: readonly (VatLine & { treatment: VatTreatment })[],
  settings: VatSettings,
): { supply: ProtocolPostingLine[]; charge: ProtocolPostingLine[] } {
  const side = (s: Side): Side => (decrease ? (s === 'D' ? 'C' : 'D') : s);
  const t = vatTotals(lines);
  const supply: ProtocolPostingLine[] = lines.map((l) => ({
    accountId: l.accountId,
    side: side('D'),
    amount: new D(l.net).toFixed(2),
    description: l.description,
    document: null,
    quantity: l.quantity ?? null,
  }));
  supply.push({
    accountId: settings.supplierAccountId ?? '',
    side: side('C'),
    amount: t.net,
    description: '',
    document: 'supplier',
  });
  if (new D(t.vat).isZero()) return { supply, charge: [] };
  const charge: ProtocolPostingLine[] = [];
  const credit = vatTotals(lines.filter((l) => l.treatment !== 'no_credit')).vat;
  if (!new D(credit).isZero()) {
    charge.push({
      accountId: settings.inputVatAccountId ?? '',
      side: side('D'),
      amount: credit,
      description: 'ДДС с право на данъчен кредит',
      document: 'protocol',
    });
  }
  for (const l of lines) {
    if (l.treatment !== 'no_credit' || new D(l.vat).isZero()) continue;
    charge.push({
      accountId: l.accountId,
      side: side('D'),
      amount: new D(l.vat).toFixed(2),
      description: 'ДДС без право на данъчен кредит',
      document: null,
    });
  }
  charge.push({
    accountId: settings.outputVatAccountId ?? '',
    side: side('C'),
    amount: t.vat,
    description: 'Самоначислен ДДС',
    document: 'protocol',
  });
  return { supply, charge };
}
