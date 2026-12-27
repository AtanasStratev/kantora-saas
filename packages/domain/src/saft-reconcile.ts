import Decimal from 'decimal.js';
import { SAFT_NO_TAX_CODE, SAFT_PLACEHOLDER_ACCOUNT } from './saft-monthly';
import { SAFT_VAT_TAX_CODE } from './saft-mapping';
import { child, children, textAt, type XmlNode } from './xml-tree';

/**
 * Reconciliation of a monthly SAF-T file with the books (phase 8 step 10, ADR-0062).
 * The check of step 8 compares the file with itself (control totals, Dt = Кт); this module
 * compares what the FILE says with what the REPORTS say: the trial balance, the analytic
 * report by counterparty and the VAT ledgers (PROMPT.md 3.5). It reads the file as it was
 * written, so a writer that drifts from the reports is caught, not repeated.
 *
 * The VAT columns per tax code follow packages/domain/src/vat-ledger.ts (salesLedgerFields,
 * purchaseLedgerFields) and the codes of SAFT_VAT_TAX_CODE; nothing here is a legal value.
 */

const ZERO = new Decimal(0);
const dec = (v: string | undefined): Decimal => {
  try {
    return v ? new Decimal(v) : ZERO;
  } catch {
    return ZERO;
  }
};
const money = (d: Decimal) => d.toFixed(2);

type DC = { debit: Decimal; credit: Decimal };
type Balance = { opening: Decimal; closing: Decimal };
const addTo = <K>(m: Map<K, DC>, k: K, side: 'D' | 'C', amount: Decimal) => {
  const v = m.get(k) ?? { debit: ZERO, credit: ZERO };
  m.set(
    k,
    side === 'D' ? { ...v, debit: v.debit.plus(amount) } : { ...v, credit: v.credit.plus(amount) },
  );
};

/** Opening/Closing Debit/Credit Balance of a record as one signed number (Дт − Кт). */
function balance(n: XmlNode, prefix: 'Opening' | 'Closing'): Decimal {
  return dec(textAt(n, `${prefix}DebitBalance`)).minus(dec(textAt(n, `${prefix}CreditBalance`)));
}

export type SaftFigures = {
  gl: { entries: number; debit: Decimal; credit: Decimal };
  /** GL lines by TaxpayerAccountID (the company's own account code). */
  turnover: Map<string, DC>;
  /** GeneralLedgerAccounts by TaxpayerAccountID. */
  accounts: Map<string, Balance & { saftCode: string }>;
  /** Customers and Suppliers by "partyId|AccountID" (placeholders left out). */
  parties: Map<string, Balance>;
  /** Invoice lines by TaxCode, signed: a credit note counts negative. */
  sales: { count: number; net: Decimal; byCode: Map<string, { base: Decimal; vat: Decimal }> };
  purchases: { count: number; net: Decimal; byCode: Map<string, { base: Decimal; vat: Decimal }> };
  /** Payment lines by AccountID (NRA code). */
  payments: { debit: Decimal; credit: Decimal; byCode: Map<string, DC> };
};

const masterFiles = (file: XmlNode) =>
  child(file, 'MasterFilesMonthly') ??
  child(file, 'MasterFilesAnnual') ??
  child(file, 'MasterFilesOnDemand');
const sourceDocuments = (file: XmlNode) => child(file, 'SourceDocumentsMonthly');

function invoices(section: XmlNode | undefined) {
  const byCode = new Map<string, { base: Decimal; vat: Decimal }>();
  let net = ZERO;
  let count = 0;
  for (const inv of children(section, 'Invoice')) {
    if (textAt(inv, 'AccountID') === SAFT_PLACEHOLDER_ACCOUNT) continue;
    count++;
    for (const l of children(inv, 'InvoiceLine')) {
      const sign = textAt(l, 'DebitCreditIndicator') === 'C' ? -1 : 1;
      const base = dec(textAt(l, 'InvoiceLineAmount', 'Amount')).times(sign);
      const tax = child(l, 'TaxInformation');
      const code = textAt(tax, 'TaxCode') || SAFT_NO_TAX_CODE;
      const vat = dec(textAt(tax, 'TaxAmount', 'Amount')).times(sign);
      const v = byCode.get(code) ?? { base: ZERO, vat: ZERO };
      byCode.set(code, { base: v.base.plus(base), vat: v.vat.plus(vat) });
      net = net.plus(base);
    }
  }
  return { count, net, byCode };
}

/** What a monthly file says, read from its parsed tree (xml-tree.ts). */
export function saftFigures(file: XmlNode): SaftFigures {
  const glNode = child(file, 'GeneralLedgerEntries');
  const turnover = new Map<string, DC>();
  for (const j of children(glNode, 'Journal')) {
    for (const t of children(j, 'Transaction')) {
      for (const l of children(t, 'TransactionLine')) {
        const code = textAt(l, 'TaxpayerAccountID');
        if (textAt(l, 'AccountID') === SAFT_PLACEHOLDER_ACCOUNT) continue;
        const d = child(l, 'DebitAmount');
        if (d) addTo(turnover, code, 'D', dec(textAt(d, 'Amount')));
        const c = child(l, 'CreditAmount');
        if (c) addTo(turnover, code, 'C', dec(textAt(c, 'Amount')));
      }
    }
  }

  const mf = masterFiles(file);
  const accounts = new Map<string, Balance & { saftCode: string }>();
  for (const a of children(child(mf, 'GeneralLedgerAccounts'), 'Account')) {
    accounts.set(textAt(a, 'TaxpayerAccountID'), {
      saftCode: textAt(a, 'AccountID'),
      opening: balance(a, 'Opening'),
      closing: balance(a, 'Closing'),
    });
  }
  const parties = new Map<string, Balance>();
  for (const [list, item, id] of [
    ['Customers', 'Customer', 'CustomerID'],
    ['Suppliers', 'Supplier', 'SupplierID'],
  ] as const) {
    for (const p of children(child(mf, list), item)) {
      const code = textAt(p, 'AccountID');
      if (code === SAFT_PLACEHOLDER_ACCOUNT) continue;
      const key = `${textAt(p, id)}|${code}`;
      const v = parties.get(key) ?? { opening: ZERO, closing: ZERO };
      parties.set(key, {
        opening: v.opening.plus(balance(p, 'Opening')),
        closing: v.closing.plus(balance(p, 'Closing')),
      });
    }
  }

  const sd = sourceDocuments(file);
  const byCode = new Map<string, DC>();
  let pd = ZERO;
  let pc = ZERO;
  for (const p of children(child(sd, 'Payments'), 'Payment')) {
    for (const l of children(p, 'PaymentLine')) {
      const code = textAt(l, 'AccountID');
      if (code === SAFT_PLACEHOLDER_ACCOUNT) continue;
      const side = textAt(l, 'DebitCreditIndicator') === 'C' ? 'C' : 'D';
      const amount = dec(textAt(l, 'PaymentLineAmount', 'Amount'));
      addTo(byCode, code, side, amount);
      if (side === 'D') pd = pd.plus(amount);
      else pc = pc.plus(amount);
    }
  }

  return {
    gl: {
      entries: Number(textAt(glNode, 'NumberOfEntries') || '0'),
      debit: dec(textAt(glNode, 'TotalDebit')),
      credit: dec(textAt(glNode, 'TotalCredit')),
    },
    turnover,
    accounts,
    parties,
    sales: invoices(child(sd, 'SalesInvoices')),
    purchases: invoices(child(sd, 'PurchaseInvoices')),
    payments: { debit: pd, credit: pc, byCode },
  };
}

/** Ledger columns (vat-ledger.ts) and the tax codes whose sum they hold. */
type Columns = { codes: string[]; base: string[]; vat: string[] };
const T = SAFT_VAT_TAX_CODE;
const SALES_COLUMNS: Columns[] = [
  { codes: [T.domestic_20], base: ['02-11'], vat: ['02-21'] },
  { codes: [T.domestic_9], base: ['02-13'], vat: ['02-24'] },
  { codes: [T.zero_ch3], base: ['02-14'], vat: [] },
  { codes: [T.zero_icd], base: ['02-15'], vat: [] },
  { codes: [T.zero_140_146_173], base: ['02-16'], vat: [] },
  { codes: [T.services_21_2], base: ['02-17'], vat: [] },
  { codes: [T.supply_69_2], base: ['02-18'], vat: [] },
  { codes: [T.exempt], base: ['02-19'], vat: [] },
  { codes: [T.triangular_sale], base: ['02-25'], vat: [] },
  // Protocols by чл. 117: two columns for the base, one for the tax of both.
  { codes: ['100212', '100220'], base: ['02-12'], vat: [] },
  { codes: ['100226', '100227', '100228'], base: ['02-26'], vat: [] },
];
const PROTOCOL_CODES = ['100212', '100220', '100226', '100227', '100228'];
// 03-30 holds base AND tax of the purchases without credit: the code's base + tax is 03-30.
const PURCHASE_COLUMNS: Columns[] = [
  { codes: [T.no_credit], base: ['03-30'], vat: [] },
  { codes: [T.full_credit], base: ['03-31'], vat: ['03-41'] },
  { codes: [T.partial_credit], base: ['03-32'], vat: ['03-42'] },
  { codes: [T.triangular_purchase], base: ['03-44'], vat: [] },
];

export type SaftBooks = {
  /** Posted entries of the month. */
  entries: number;
  /** Trial balance rows: signed opening and closing (Дт − Кт), turnover of the month. */
  accounts: {
    code: string;
    saftCode: string | null;
    opening: string;
    debit: string;
    credit: string;
    closing: string;
  }[];
  /** Analytic report by counterparty of the accounts kept by counterparty, keyed as the file. */
  parties: { key: string; opening: string; debit: string; credit: string; closing: string }[];
  /** VAT ledgers of the month: the totals by column and the number of records. */
  sales: { records: number; totals: Record<string, string> };
  purchases: { records: number; totals: Record<string, string> };
};

export type SaftDifference = { what: string; file: string; books: string };

/**
 * Every place where the file and the books disagree; [] means reconciled. Each difference
 * names the item, the file's figure and the books' figure.
 */
export function saftReconcileMonthly(f: SaftFigures, b: SaftBooks): SaftDifference[] {
  const out: SaftDifference[] = [];
  const same = (what: string, file: Decimal, books: Decimal.Value) => {
    if (!file.eq(books)) out.push({ what, file: money(file), books: money(new Decimal(books)) });
  };

  // General ledger: count, totals and every account's turnover.
  if (f.gl.entries !== b.entries) {
    out.push({ what: 'Брой статии', file: String(f.gl.entries), books: String(b.entries) });
  }
  const td = b.accounts.reduce((s, a) => s.plus(a.debit), ZERO);
  const tc = b.accounts.reduce((s, a) => s.plus(a.credit), ZERO);
  same('Главна книга: общо дебит', f.gl.debit, td);
  same('Главна книга: общо кредит', f.gl.credit, tc);
  const booksCodes = new Set(b.accounts.map((a) => a.code));
  for (const a of b.accounts) {
    const t = f.turnover.get(a.code) ?? { debit: ZERO, credit: ZERO };
    same(`Сметка ${a.code}: оборот дебит`, t.debit, a.debit);
    same(`Сметка ${a.code}: оборот кредит`, t.credit, a.credit);
    const acc = f.accounts.get(a.code);
    if (!acc) {
      if (!new Decimal(a.opening).isZero() || !new Decimal(a.closing).isZero()) {
        out.push({ what: `Сметка ${a.code}: липсва във файла`, file: '—', books: a.closing });
      }
      continue;
    }
    same(`Сметка ${a.code}: начално салдо`, acc.opening, a.opening);
    same(`Сметка ${a.code}: крайно салдо`, acc.closing, a.closing);
  }
  for (const [code, t] of f.turnover) {
    if (!booksCodes.has(code)) {
      out.push({
        what: `Сметка ${code}: има оборот само във файла`,
        file: money(t.debit.minus(t.credit)),
        books: '0.00',
      });
    }
  }

  // Customers and suppliers: each (party, account) as in the analytic report.
  const booksParties = new Map(b.parties.map((p) => [p.key, p]));
  for (const [key, p] of f.parties) {
    const bp = booksParties.get(key);
    same(`Контрагент ${key}: начално салдо`, p.opening, bp?.opening ?? '0');
    same(`Контрагент ${key}: крайно салдо`, p.closing, bp?.closing ?? '0');
  }
  for (const p of b.parties) {
    const moved = !new Decimal(p.debit).isZero() || !new Decimal(p.credit).isZero();
    if (moved && !f.parties.has(p.key)) {
      out.push({ what: `Контрагент ${p.key}: липсва във файла`, file: '—', books: p.closing });
    }
  }

  // Invoices: each tax code against its ledger columns; counts against the records.
  const ledger = (
    label: string,
    fig: SaftFigures['sales'],
    books: SaftBooks['sales'],
    columns: Columns[],
    together: boolean,
  ) => {
    if (fig.count !== books.records) {
      out.push({
        what: `${label}: брой документи`,
        file: String(fig.count),
        books: String(books.records),
      });
    }
    const col = (ks: string[]) => ks.reduce((s, k) => s.plus(books.totals[k] ?? '0'), ZERO);
    const known = new Set<string>();
    for (const c of columns) {
      const code = c.codes.join('+');
      let v = { base: ZERO, vat: ZERO };
      for (const k of c.codes) {
        known.add(k);
        const x = fig.byCode.get(k);
        if (x) v = { base: v.base.plus(x.base), vat: v.vat.plus(x.vat) };
      }
      if (together && c.vat.length === 0) {
        same(
          `${label}: код ${code}, основа и данък (${c.base.join('+')})`,
          v.base.plus(v.vat),
          col(c.base),
        );
      } else {
        same(`${label}: код ${code}, основа (${c.base.join('+')})`, v.base, col(c.base));
        // The tax of the protocol codes is compared together, with 02-22, below.
        if (!c.codes.some((k) => PROTOCOL_CODES.includes(k))) {
          same(`${label}: код ${code}, данък (${c.vat.join('+') || 'няма'})`, v.vat, col(c.vat));
        }
      }
    }
    for (const [code, v] of fig.byCode) {
      if (!known.has(code)) {
        out.push({
          what: `${label}: код ${code} не е в дневника`,
          file: money(v.base),
          books: '0.00',
        });
      }
    }
  };
  ledger('Продажби', f.sales, b.sales, SALES_COLUMNS, false);
  ledger('Покупки', f.purchases, b.purchases, PURCHASE_COLUMNS, true);
  // The totals of the sales ledger: 02-10 is the taxable bases, 02-20 the tax charged.
  const taxable = [
    T.domestic_20,
    T.domestic_9,
    T.zero_ch3,
    T.zero_icd,
    T.zero_140_146_173,
    ...PROTOCOL_CODES,
  ];
  const salesTaxable = taxable.reduce(
    (s, code) => s.plus(f.sales.byCode.get(code)?.base ?? ZERO),
    ZERO,
  );
  same(
    'Продажби: ДДС по протоколите (02-22)',
    PROTOCOL_CODES.reduce((s, code) => s.plus(f.sales.byCode.get(code)?.vat ?? ZERO), ZERO),
    b.sales.totals['02-22'] ?? '0',
  );
  same('Продажби: облагаеми основи (02-10)', salesTaxable, b.sales.totals['02-10'] ?? '0');
  same(
    'Продажби: начислен ДДС (02-20)',
    [...f.sales.byCode.values()].reduce((s, v) => s.plus(v.vat), ZERO),
    b.sales.totals['02-20'] ?? '0',
  );

  // Payments: the turnover of the money accounts (NRA group 50), by NRA code.
  const money50 = new Map<string, DC>();
  for (const a of b.accounts) {
    if (!a.saftCode?.startsWith('50')) continue;
    const v = money50.get(a.saftCode) ?? { debit: ZERO, credit: ZERO };
    money50.set(a.saftCode, { debit: v.debit.plus(a.debit), credit: v.credit.plus(a.credit) });
  }
  for (const code of new Set([...money50.keys(), ...f.payments.byCode.keys()])) {
    const fv = f.payments.byCode.get(code) ?? { debit: ZERO, credit: ZERO };
    const bv = money50.get(code) ?? { debit: ZERO, credit: ZERO };
    same(`Плащания ${code}: постъпления`, fv.debit, bv.debit);
    same(`Плащания ${code}: изплащания`, fv.credit, bv.credit);
  }

  return out;
}
