/**
 * VAT documents (Phase 3, ADR-0018): purchase and sale invoices, debit and credit notes,
 * and the journal entry each one posts. Pure. No rate, threshold or cell number is in
 * this file: rates arrive as parameters from legal_parameter, accounts from the company's
 * VAT settings.
 */
import Decimal from 'decimal.js';
import type { EntryProblem, Side } from './journal';
import { vatAmount, vatInGross } from './rounding';

const D = Decimal.clone({ precision: 40 });

export type VatDirection = 'purchase' | 'sale';
/**
 * protocol: чл. 117, ал. 1 (and ал. 4 when the base rises); protocol_decrease: ал. 4.
 * customs: the customs document of an import (чл. 56, ППЗДДС чл. 56); sales_report: the sales
 * without an invoice (чл. 119, ППЗДДС чл. 112). See ADR-0079.
 */
export type VatDocumentKind =
  | 'invoice'
  | 'debit_note'
  | 'credit_note'
  | 'protocol'
  | 'protocol_decrease'
  | 'customs'
  | 'sales_report';
/** Settled on an account chosen in the document, not with the counterparty. */
export type VatSettledKind = 'customs' | 'sales_report';
/** The kinds that name a supplier or a customer and post to its account. */
export type VatInvoiceKind = Exclude<
  VatDocumentKind,
  'protocol' | 'protocol_decrease' | VatSettledKind
>;
/** Everything entered on the one document screen (protocols have their own). */
export type VatEntryKind = VatInvoiceKind | VatSettledKind;
export const VAT_INVOICE_KINDS: readonly VatInvoiceKind[] = [
  'invoice',
  'debit_note',
  'credit_note',
];
export const isProtocol = (k: VatDocumentKind): boolean =>
  k === 'protocol' || k === 'protocol_decrease';

export const isSettledKind = (k: VatDocumentKind): k is VatSettledKind =>
  k === 'customs' || k === 'sales_report';
/** What can be entered as a purchase and as a sale. */
export const VAT_ENTRY_KINDS: Record<VatDirection, readonly VatEntryKind[]> = {
  purchase: [...VAT_INVOICE_KINDS, 'customs'],
  sale: [...VAT_INVOICE_KINDS, 'sales_report'],
};

export const VAT_KIND_LABEL: Record<VatDocumentKind, string> = {
  invoice: 'Фактура',
  debit_note: 'Дебитно известие',
  credit_note: 'Кредитно известие',
  protocol: 'Протокол по чл. 117',
  protocol_decrease: 'Протокол по чл. 117, ал. 4 (намаление)',
  customs: 'Митнически документ',
  sales_report: 'Отчет за продажбите',
};

export type VatLine = {
  /** Expense/asset account (purchase) or revenue account (sale). */
  accountId: string;
  accountCode: string;
  description: string;
  /** Tax base, positive, 2 decimals. */
  net: string;
  /** legal_parameter key of the rate, e.g. "vat_rate_…". */
  rateKey: string;
  /** The rate in percent valid on the tax event date (from legal_parameter). */
  ratePercent: string;
  /** The VAT of the line: computed, or (purchases) as on the supplier's document. */
  vat: string;
  /** In the unit of the account, when it keeps quantities (ADR-0066). */
  quantity?: string | null;
};

export type VatSettings = {
  inputVatAccountId: string | null;
  outputVatAccountId: string | null;
  supplierAccountId: string | null;
  customerAccountId: string | null;
};

export type VatPostingLine = {
  accountId: string;
  side: Side;
  amount: string;
  description: string;
  /** Lines on the counterparty account carry the counterparty and the document. */
  withDocument: boolean;
  /** The document is named, but the amount is not owed to or by the counterparty. */
  withoutCounterparty?: boolean;
  quantity?: string | null;
};

const sum = (xs: readonly string[]) => xs.reduce((s, x) => s.plus(x), new D(0));

export function vatTotals(lines: readonly Pick<VatLine, 'net' | 'vat'>[]) {
  const net = sum(lines.map((l) => l.net));
  const vat = sum(lines.map((l) => l.vat));
  return { net: net.toFixed(2), vat: vat.toFixed(2), gross: net.plus(vat).toFixed(2) };
}

/** The computed VAT of a line (the default in the form). */
export const lineVat = (net: string, ratePercent: string) => vatAmount(net, ratePercent).toFixed(2);

/** Base and VAT of a turnover that includes the tax (a cash register's daily report). */
export function splitGross(gross: string, ratePercent: string): { net: string; vat: string } {
  const vat = vatInGross(gross, ratePercent);
  return { net: new D(gross).minus(vat.toFixed(2)).toFixed(2), vat: vat.toFixed(2) };
}

/**
 * A customs document and a sales report are sums of amounts rounded one by one (positions of
 * a declaration, receipts), so their VAT is not exactly base × rate. This is not a legal
 * limit: a larger difference is most likely a typing error.
 */
export const SUMMED_VAT_TOLERANCE = '1.00';

/** "Номер на документа" has at most 20 characters (ППЗДДС приложение № 12, 02-05, 03-06). */
export const VAT_NUMBER_MAX = 20;
/** The same rule as constraint vat_document_settled_check. */
const CUSTOMS_NUMBER = /^[0-9A-Za-zА-Яа-я/-]{1,20}$/;

/**
 * The number after the last sales report: its last digits plus one, with the same width and
 * the same text before them ("ОБ1-009" → "ОБ1-010"). The company chooses its own numbering.
 */
export function nextReportNumber(last: string | null): string {
  const m = /^(.*?)(\d+)$/.exec(last ?? '');
  if (!m) return '1';
  const digits = m[2] ?? '0';
  const next = `${m[1]}${(BigInt(digits) + 1n).toString().padStart(digits.length, '0')}`;
  return next.length > VAT_NUMBER_MAX ? '' : next;
}

/** The number and the dates of a customs document or a sales report. */
export function settledDocumentProblems(d: {
  kind: VatSettledKind;
  number: string;
  issueDate: string;
  taxEventDate: string;
  /** First day of the ledger month. */
  ledgerMonth: string;
}): EntryProblem[] {
  const out: EntryProblem[] = [];
  if (d.kind === 'customs') {
    if (!CUSTOMS_NUMBER.test(d.number)) {
      out.push({
        code: 'BAD_NUMBER',
        message:
          'Номерът на митническия документ е до 20 знака: букви, цифри, „/“ и „-“, без интервали и без датата.',
      });
    }
    if (d.issueDate.slice(0, 7) > d.ledgerMonth.slice(0, 7)) {
      out.push({
        code: 'BAD_DATE',
        message: 'Митническият документ е с дата след месеца на дневника. Изберете по-късен месец.',
      });
    }
    return out;
  }
  if (d.number.length > VAT_NUMBER_MAX) {
    out.push({
      code: 'BAD_NUMBER',
      message: `Номерът на отчета е до ${VAT_NUMBER_MAX} знака.`,
    });
  }
  if (d.issueDate < d.taxEventDate || d.issueDate.slice(0, 7) !== d.taxEventDate.slice(0, 7)) {
    out.push({
      code: 'BAD_DATE',
      message:
        'Отчетът за продажбите се съставя най-късно на последния ден от месеца (ЗДДС, чл. 119).',
    });
  }
  return out;
}

/**
 * Problems that prevent posting: amounts, the VAT of a sale must be the computed one, a
 * purchase may differ from it by at most one cent per line (the supplier's rounding). A
 * customs document and a sales report: SUMMED_VAT_TOLERANCE.
 */
export function vatDocumentProblems(
  direction: VatDirection,
  lines: readonly VatLine[],
  settings: VatSettings,
  kind: VatEntryKind = 'invoice',
): EntryProblem[] {
  const out: EntryProblem[] = [];
  if (lines.length === 0) out.push({ code: 'NO_LINES', message: 'Документът няма редове.' });
  lines.forEach((l, i) => {
    const n = i + 1;
    if (!/^\d+(\.\d{1,2})?$/.test(l.net) || new D(l.net).isZero()) {
      out.push({ code: 'BAD_NET', message: `Ред ${n}: данъчната основа трябва да е положителна.` });
      return;
    }
    if (!/^\d+(\.\d{1,2})?$/.test(l.vat)) {
      out.push({ code: 'BAD_VAT', message: `Ред ${n}: невалидна сума на ДДС.` });
      return;
    }
    const computed = vatAmount(l.net, l.ratePercent);
    const diff = computed.minus(l.vat).abs();
    if (isSettledKind(kind)) {
      if (diff.greaterThan(SUMMED_VAT_TOLERANCE)) {
        out.push({
          code: 'VAT_MISMATCH',
          message: `Ред ${n}: ДДС се различава от изчисленото (${computed.toFixed(2).replace('.', ',')}) с повече от 1,00. Проверете основата, ставката и данъка.`,
        });
      }
    } else if (direction === 'sale' && !diff.isZero()) {
      out.push({
        code: 'VAT_MISMATCH',
        message: `Ред ${n}: ДДС на продажба е ${computed.toFixed(2).replace('.', ',')} (по ставката).`,
      });
    } else if (diff.greaterThan('0.01')) {
      out.push({
        code: 'VAT_MISMATCH',
        message: `Ред ${n}: ДДС се различава от изчисленото (${computed.toFixed(2).replace('.', ',')}) с повече от 1 цент.`,
      });
    }
  });
  if (kind === 'customs' && lines.length > 0 && sum(lines.map((l) => l.vat)).isZero()) {
    out.push({
      code: 'NO_VAT',
      message: 'Внос без начислен ДДС още не се въвежда като документ.',
    });
  }
  const missing = (
    direction === 'purchase'
      ? [
          [settings.supplierAccountId, 'сметка за доставчиците'],
          [settings.inputVatAccountId, 'сметка за ДДС за покупките'],
        ]
      : [
          [settings.customerAccountId, 'сметка за клиентите'],
          [settings.outputVatAccountId, 'сметка за ДДС за продажбите'],
        ]
  ).slice(kind === 'sales_report' ? 1 : 0);
  for (const [id, label] of missing) {
    if (!id) out.push({ code: 'NO_SETTING', message: `В настройките на ДДС липсва ${label}.` });
  }
  return out;
}

/**
 * The journal lines of a document. Purchase: Дт the line accounts (base) and the input VAT
 * account, Кт the supplier account (total). Sale: Дт the customer account (total), Кт the
 * line accounts and the output VAT account. A credit note is the same with the sides
 * swapped. Account NUMBERS are not here: they come from the settings and the lines.
 */
export function vatPostingLines(
  direction: VatDirection,
  kind: VatInvoiceKind,
  lines: readonly VatLine[],
  settings: VatSettings,
): VatPostingLine[] {
  const t = vatTotals(lines);
  const flip = kind === 'credit_note';
  const side = (s: Side): Side => (flip ? (s === 'D' ? 'C' : 'D') : s);
  const out: VatPostingLine[] = [];
  if (direction === 'purchase') {
    for (const l of lines) {
      out.push({
        accountId: l.accountId,
        side: side('D'),
        amount: new D(l.net).toFixed(2),
        description: l.description,
        withDocument: false,
        quantity: l.quantity ?? null,
      });
    }
    if (!new D(t.vat).isZero() && settings.inputVatAccountId) {
      out.push({
        accountId: settings.inputVatAccountId,
        side: side('D'),
        amount: t.vat,
        description: 'ДДС',
        withDocument: true,
      });
    }
    if (settings.supplierAccountId) {
      out.push({
        accountId: settings.supplierAccountId,
        side: side('C'),
        amount: t.gross,
        description: '',
        withDocument: true,
      });
    }
  } else {
    if (settings.customerAccountId) {
      out.push({
        accountId: settings.customerAccountId,
        side: side('D'),
        amount: t.gross,
        description: '',
        withDocument: true,
      });
    }
    for (const l of lines) {
      out.push({
        accountId: l.accountId,
        side: side('C'),
        amount: new D(l.net).toFixed(2),
        description: l.description,
        withDocument: false,
        quantity: l.quantity ?? null,
      });
    }
    if (!new D(t.vat).isZero() && settings.outputVatAccountId) {
      out.push({
        accountId: settings.outputVatAccountId,
        side: side('C'),
        amount: t.vat,
        description: 'ДДС',
        withDocument: true,
      });
    }
  }
  return out;
}

/**
 * The customs document of an import (NRA's SAF-T answers, v2: Дт 4531 / Кт 458). Only the VAT
 * is posted: the goods come from the foreign supplier's invoice, which is not in the VAT
 * ledgers, and the duties are their own entry. VAT with a right to credit goes to the input
 * VAT account; without it, to the account of the line (part of the cost of the goods).
 */
export function customsPostingLines(
  lines: readonly (VatLine & { credit: boolean })[],
  settlementAccountId: string,
  settings: VatSettings,
): VatPostingLine[] {
  const out: VatPostingLine[] = [];
  const credit = sum(lines.filter((l) => l.credit).map((l) => l.vat));
  if (!credit.isZero() && settings.inputVatAccountId) {
    out.push({
      accountId: settings.inputVatAccountId,
      side: 'D',
      amount: credit.toFixed(2),
      description: 'ДДС при внос',
      withDocument: true,
    });
  }
  for (const l of lines) {
    if (l.credit || new D(l.vat).isZero()) continue;
    out.push({
      accountId: l.accountId,
      side: 'D',
      amount: new D(l.vat).toFixed(2),
      description: l.description || 'ДДС при внос без право на кредит',
      withDocument: false,
    });
  }
  out.push({
    accountId: settlementAccountId,
    side: 'C',
    amount: vatTotals(lines).vat,
    description: 'ДДС при внос, дължим на митниците',
    withDocument: true,
    withoutCounterparty: true,
  });
  return out;
}

/** The sales without an invoice: Дт cash or a clearing account, Кт the revenue and the VAT. */
export function salesReportPostingLines(
  lines: readonly VatLine[],
  settlementAccountId: string,
  settings: VatSettings,
): VatPostingLine[] {
  return vatPostingLines('sale', 'invoice', lines, {
    ...settings,
    customerAccountId: settlementAccountId,
  }).map((l) => (l.withDocument ? { ...l, withoutCounterparty: true } : l));
}
