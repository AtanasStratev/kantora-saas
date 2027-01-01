/**
 * The SAF-T monthly file (phase 8 step 5, ADR-0057). Pure: it turns rows the database layer
 * reads into XML text, piece by piece, so the file can be written as a stream.
 *
 * Sources (docs/legal/saf-t):
 *  - BG_SAFT_Schema_V_1.0.3.xsd: element names, order, cardinality and lengths;
 *  - SAF-T_BG_Structure_Definition_V_1.0.3.xlsx (Приложение № 2): the notes to each element
 *    (cited as MF.*, GL.*, SD.*, S.*);
 *  - SAF-T_BG_Format_Reporting+_V_1.0.1.pdf (Приложение № 3): the file name (I.2), what the
 *    monthly file contains (III.1), ProductCode "0" (IV.6–7), tax codes (IV.8);
 *  - SAF-T+Blank_QA_версия+2.pdf („Въпроси и отговори“): IV.2.6 (a section with nothing in
 *    the period), III.5 S.I.47 and SD.P.26 (debit/credit indicators), IV.2.3 ("000"/"000000").
 */
import Decimal from 'decimal.js';
import type { SaftAccountType } from './saft-mapping';
import { isProtocol, type VatDocumentKind } from './vat';
import type { LedgerSign } from './vat-ledger';

/** The namespace of the XSD (targetNamespace) and of the NRA sample files. */
export const SAFT_NS = 'mf:nra:dgti:dxxxx:declaration:v1';
const P = 'nsSAFT:';

/** TAX-IMP sheet note: where no code applies, TaxType "000" and TaxCode "000000". */
export const SAFT_NO_TAX_TYPE = '000';
export const SAFT_NO_TAX_CODE = '000000';
/** TAX-IMP: TaxType 100 is ДДС. */
export const SAFT_VAT_TAX_TYPE = '100';
/** VAT_TaxType nomenclature: "Данъчно задължено лице, регистрирано за целите на ДДС". */
export const SAFT_VAT_REGISTERED = '100010';
/**
 * Nom_PaymentMethod: 01 "Пари в брой", 03 "Безкасово плащане". Cash is told from the NRA
 * code of the account: 501 and 502 are "Каса в местна/чуждестранна валута".
 */
export const SAFT_PAYMENT_CASH = '01';
export const SAFT_PAYMENT_NONCASH = '03';
export const isSaftCashAccount = (nraCode: string) => /^50[12]/.test(nraCode);
/** NRA group 50 "Парични средства": the lines a payment is made of (SD.P.20 note). */
export const isSaftMoneyAccount = (nraCode: string) => nraCode.startsWith('50');

/**
 * The account code QA IV.2.6 uses in the placeholder record of a section with nothing in the
 * period. It is the NRA's own example; ADR-0057 notes that it is not in nomenclature 1.0.3.
 */
export const SAFT_PLACEHOLDER_ACCOUNT = '998';

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/** Escapes text for XML and drops characters XML 1.0 does not allow. */
export function xmlText(s: string): string {
  return (
    s
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  );
}

/** Collapses whitespace and cuts to `max` characters (the XSD lengths count characters). */
export function clip(s: string | null | undefined, max: number): string {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  const chars = [...t];
  return chars.length <= max ? t : chars.slice(0, max).join('').trimEnd();
}

/** SAFmiddle1textType 35, SAFmiddle2textType 70, SAFlongtextType 256, SAFshorttextType 18. */
export const SAFT_LEN = { short: 18, middle1: 35, middle2: 70, long: 256 } as const;

/** <nsSAFT:name>text</nsSAFT:name>; children are already XML. */
export function el(name: string, content: string | readonly string[]): string {
  const inner = typeof content === 'string' ? content : content.join('');
  return `<${P}${name}>${inner}</${P}${name}>`;
}
/** An element with escaped text. */
export function tx(name: string, value: string): string {
  return el(name, xmlText(value));
}
/** An optional element: nothing if the value is empty ("Опционални ... не се подават"). */
export function opt(name: string, value: string | null | undefined): string {
  return value == null || value === '' ? '' : tx(name, value);
}

/** Money: a decimal with two digits after the point (SAFmonetaryType). */
export function saftMoney(v: Decimal.Value): string {
  return new Decimal(v).toFixed(2);
}

/** Quantity: up to 6 decimals, no trailing zeros (SAFquantityType). */
export function saftQuantity(v: Decimal.Value): string {
  return new Decimal(v).toDecimalPlaces(6).toFixed();
}

/** AmountStructure in the file's currency: Amount, CurrencyCode, CurrencyAmount. */
export function amountXml(
  name: string,
  amount: Decimal.Value,
  currency = 'EUR',
  currencyAmount: Decimal.Value = amount,
): string {
  return el(name, [
    tx('Amount', saftMoney(amount)),
    tx('CurrencyCode', currency),
    tx('CurrencyAmount', saftMoney(currencyAmount)),
  ]);
}

/**
 * The file name of Приложение № 3, I.2: ЕИК_MM_YYYY.xml for the monthly file.
 */
export function saftMonthlyFileName(eik: string, year: number, month: number): string {
  return `${eik}_${String(month).padStart(2, '0')}_${year}.xml`;
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

export type SaftAddress = {
  street?: string | null;
  number?: string | null;
  city: string;
  postalCode?: string | null;
  region?: string | null;
  country: string;
};

/** AddressStructure (S.AD.*): City and Country are mandatory. */
export function addressXml(name: string, a: SaftAddress, type?: 'StreetAddress'): string {
  return el(name, [
    opt('StreetName', clip(a.street, SAFT_LEN.middle2)),
    opt('Number', clip(a.number, SAFT_LEN.short)),
    tx('City', clip(a.city, SAFT_LEN.middle1)),
    opt('PostalCode', clip(a.postalCode, SAFT_LEN.short)),
    opt('Region', a.region ?? null),
    tx('Country', a.country),
    type ? tx('AddressType', type) : '',
  ]);
}

/** S.O.1 IsPartOfGroup, with the values as Приложение № 2 lists them. */
export const SAFT_GROUP_STATUS_LABEL = {
  '1': 'Централа на местна група',
  '2': 'Централа на мултинационална група',
  '3': 'Част от местна група',
  '4': 'Част от мултинационална група',
  '5': 'Не е част от група',
} as const;

export type SaftOwnership = {
  /** S.O.1: 1 local group head, 2 multinational head, 3/4 part of a group, 5 none. */
  groupStatus: '1' | '2' | '3' | '4' | '5';
  parentNameBg: string | null;
  parentEikBg: string | null;
  parentNameForeign: string | null;
  parentNameForeignLatin: string | null;
  parentCountry: string | null;
};

/**
 * OwnershipStructure. The beneficial owners (S.O.2–S.O.6) are optional and left out
 * (ADR-0057). S.O.7–S.O.11 are mandatory in the XSD: for 1, 2 and 5 each carries "00", and a
 * Bulgarian parent fills the Bulgarian pair with "00" in the foreign ones (and vice versa).
 */
export function ownershipXml(o: SaftOwnership): string {
  const part = o.groupStatus === '3' || o.groupStatus === '4';
  const bg = part && o.parentNameBg;
  const foreign = part && o.parentNameForeign;
  return el('Ownership', [
    tx('IsPartOfGroup', o.groupStatus),
    tx('UltimateOwnerNameCyrillicBG', bg ? clip(o.parentNameBg, SAFT_LEN.middle2) : '00'),
    tx('UltimateOwnerUICBG', bg ? (o.parentEikBg ?? '00') : '00'),
    tx(
      'UltimateOwnerNameCyrillicForeign',
      foreign ? clip(o.parentNameForeign, SAFT_LEN.middle2) : '00',
    ),
    tx(
      'UltimateOwnerNameLatinForeign',
      foreign ? clip(o.parentNameForeignLatin, SAFT_LEN.middle2) : '00',
    ),
    tx('CountryForeign', foreign ? (o.parentCountry ?? '00') : '00'),
  ]);
}

export type SaftHeaderInput = {
  /** AuditFileVersion (S.H.1): the version of the Bulgarian SAF-T specification. */
  version: string;
  created: string;
  software: { company: string; id: string; version: string };
  company: {
    eik: string;
    name: string;
    vatNumber: string | null;
    address: SaftAddress;
    contact: { firstName: string; lastName: string; phone: string; email: string };
    ibans: readonly string[];
  };
  ownership: SaftOwnership;
  from: string;
  to: string;
  /** HeaderComment (S.H.11): M monthly, A annual, D on demand. */
  kind: 'M' | 'A' | 'D';
};

/** The Header (H.*, S.H.*) of any of the three files. */
export function headerXml(h: SaftHeaderInput): string {
  const c = h.company;
  return el('Header', [
    tx('AuditFileVersion', h.version),
    tx('AuditFileCountry', 'BG'),
    opt('AuditFileRegion', c.address.region ?? null),
    tx('AuditFileDateCreated', h.created),
    tx('SoftwareCompanyName', clip(h.software.company, SAFT_LEN.middle2)),
    tx('SoftwareID', clip(h.software.id, SAFT_LEN.long)),
    tx('SoftwareVersion', clip(h.software.version, SAFT_LEN.short)),
    el('Company', [
      tx('RegistrationNumber', c.eik),
      tx('Name', clip(c.name, SAFT_LEN.middle2)),
      addressXml('Address', c.address, 'StreetAddress'),
      el('Contact', [
        el('ContactPerson', [
          tx('FirstName', clip(c.contact.firstName, SAFT_LEN.middle1)),
          tx('LastName', clip(c.contact.lastName, SAFT_LEN.middle2)),
        ]),
        tx('Telephone', clip(c.contact.phone, SAFT_LEN.short)),
        tx('Email', clip(c.contact.email, SAFT_LEN.middle2)),
      ]),
      c.vatNumber
        ? el('TaxRegistration', [
            tx('TaxRegistrationNumber', c.vatNumber),
            tx('TaxType', SAFT_VAT_REGISTERED),
          ])
        : '',
      ...c.ibans.map((iban) => el('BankAccount', tx('IBANNumber', iban))),
    ]),
    ownershipXml(h.ownership),
    tx('DefaultCurrencyCode', 'EUR'),
    el('SelectionCriteria', [tx('SelectionStartDate', h.from), tx('SelectionEndDate', h.to)]),
    tx('HeaderComment', h.kind),
    tx('TaxAccountingBasis', 'A'),
  ]);
}

// ---------------------------------------------------------------------------
// MasterFiles
// ---------------------------------------------------------------------------

/** Balance pairs (MF.GLA.9–12, MF.C.6–9): debit if the D−C balance is ≥ 0, else credit. */
function balanceXml(prefix: 'Opening' | 'Closing', dMinusC: Decimal.Value): string {
  const v = new Decimal(dMinusC);
  return v.isNegative()
    ? tx(`${prefix}CreditBalance`, saftMoney(v.abs()))
    : tx(`${prefix}DebitBalance`, saftMoney(v));
}

export type SaftGlAccount = {
  saftCode: string;
  code: string;
  name: string;
  type: SaftAccountType;
  /** Debit minus credit, at the start and the end of the file's period. */
  opening: Decimal.Value;
  closing: Decimal.Value;
};

export function glAccountXml(a: SaftGlAccount): string {
  return el('Account', [
    tx('AccountID', a.saftCode),
    tx('AccountDescription', clip(a.name, SAFT_LEN.long) || a.code),
    tx('TaxpayerAccountID', clip(a.code, SAFT_LEN.middle2)),
    tx('AccountType', a.type),
    balanceXml('Opening', a.opening),
    balanceXml('Closing', a.closing),
  ]);
}

export type SaftPartySide = 'customer' | 'supplier';

/**
 * Whether a counterparty's balance on an account is reported under Customers or Suppliers
 * (ADR-0057). NRA group 41 "Вземания от клиенти" is a customer and 40 "Задължения към
 * доставчици" a supplier. Any other account (advances, other debtors and creditors, loans)
 * follows the counterparty: a customer if it is a customer anywhere in the file (a 41x line
 * or a sales document of the period), otherwise a supplier. QA III.2 MF.S.*: a counterparty
 * who is both goes into both, each with its own account and balance, never netted.
 */
export function saftPartySide(nraCode: string, isCustomerInFile: boolean): SaftPartySide {
  if (nraCode.startsWith('41')) return 'customer';
  if (nraCode.startsWith('40')) return 'supplier';
  return isCustomerInFile ? 'customer' : 'supplier';
}

export type SaftParty = {
  /** CustomerID / SupplierID (MF.C.3), from saftPartyId. */
  partyId: string;
  name: string;
  eik: string | null;
  vatNumber: string | null;
  street: string;
  city: string;
  country: string;
  relatedParty: boolean;
  saftCode: string;
  opening: Decimal.Value;
  closing: Decimal.Value;
};

const CYRILLIC = /[\u0400-\u04FF]/;

/** CompanyStructure (S.C.*) of a customer or supplier. */
function companyStructureXml(p: SaftParty, periodStart: string): string {
  const name = clip(p.name, SAFT_LEN.middle2);
  return el('CompanyStructure', [
    // S.C.1: ДДС номер, ЕИК, служебен номер или друг идентификатор.
    tx('RegistrationNumber', clip(p.eik ?? p.vatNumber ?? p.partyId, SAFT_LEN.middle1)),
    // S.C.2 / S.C.2.1: Cyrillic name, or the Latin one for a name without Cyrillic.
    CYRILLIC.test(name) ? tx('Name', name) : tx('NameLatin', name),
    addressXml('Address', { street: p.street, city: p.city, country: p.country }),
    p.vatNumber
      ? el('TaxRegistration', [
          tx('TaxRegistrationNumber', p.vatNumber),
          tx('TaxType', SAFT_VAT_REGISTERED),
        ])
      : '',
    tx('RelatedParty', p.relatedParty ? 'Y' : 'N'),
    // S.C.8: when the date is not known, the start of the file's period.
    p.relatedParty ? tx('RelatedPartyStartDate', periodStart) : '',
  ]);
}

export function partyXml(side: SaftPartySide, p: SaftParty, periodStart: string): string {
  const isC = side === 'customer';
  return el(isC ? 'Customer' : 'Supplier', [
    companyStructureXml(p, periodStart),
    tx(isC ? 'CustomerID' : 'SupplierID', p.partyId),
    tx('AccountID', p.saftCode),
    balanceXml('Opening', p.opening),
    balanceXml('Closing', p.closing),
  ]);
}

/**
 * The placeholder of QA IV.2.6 for a mandatory list with nothing in the period (the QA shows
 * it for payments, entries and invoices; ADR-0057 applies the same pattern to customers and
 * suppliers): zero identifiers and zero balances.
 */
export function placeholderPartyXml(side: SaftPartySide): string {
  const isC = side === 'customer';
  return el(isC ? 'Customer' : 'Supplier', [
    el('CompanyStructure', [
      tx('RegistrationNumber', '0'),
      tx('Name', ' '),
      addressXml('Address', { city: '', country: 'BG' }),
      tx('RelatedParty', 'N'),
    ]),
    tx(isC ? 'CustomerID' : 'SupplierID', '0'),
    tx('AccountID', SAFT_PLACEHOLDER_ACCOUNT),
    tx('OpeningDebitBalance', '0.00'),
    tx('ClosingDebitBalance', '0.00'),
  ]);
}

export type SaftTaxCode = {
  taxType: string;
  taxTypeName: string;
  code: string;
  name: string;
  /** The NRA "СТАВКА" column as published ("0.2", "Н/П"…). */
  rate: string | null;
};

/** TaxTable (MF.TT.*): one entry per tax type, one TaxCodeDetails per code used. */
export function taxTableXml(codes: readonly SaftTaxCode[]): string {
  const byType = new Map<string, SaftTaxCode[]>();
  for (const c of codes) byType.set(c.taxType, [...(byType.get(c.taxType) ?? []), c]);
  const entries = [...byType.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  return el(
    'TaxTable',
    entries.map(([type, list]) =>
      el('TaxTableEntry', [
        tx('TaxType', type),
        tx('Description', clip(list[0]?.taxTypeName, SAFT_LEN.long) || type),
        ...list
          .sort((a, b) => (a.code < b.code ? -1 : 1))
          .map((c) => {
            // A numeric NRA rate (a fraction: "0.2") becomes the percentage (20).
            const pct =
              c.rate && /^[0-9]+(\.[0-9]+)?$/.test(c.rate)
                ? new Decimal(c.rate).times(100).toFixed()
                : null;
            return el('TaxCodeDetails', [
              tx('TaxCode', c.code),
              opt('Description', clip(c.name, SAFT_LEN.long)),
              opt('TaxPercentage', pct),
              tx('Country', 'BG'),
            ]);
          }),
      ]),
    ),
  );
}

export type SaftUom = { code: string; name: string };

export function uomTableXml(units: readonly SaftUom[]): string {
  return el(
    'UOMTable',
    units.map((u) =>
      el('UOMTableEntry', [
        tx('UnitOfMeasure', u.code),
        tx('Description', clip(u.name, SAFT_LEN.long) || u.code),
      ]),
    ),
  );
}

export type SaftProduct = {
  code: string;
  name: string;
  group: string | null;
  commodityCode: string;
  uom: string;
  /** MF.P.8: "FIFO", "LIFO", "Average cost" or "Standard cost". */
  valuation: 'FIFO' | 'Average cost' | null;
};

/** Products (MF.P.*): the company's stock items; GoodsServicesID 01 is "продукти". */
export function productXml(p: SaftProduct): string {
  return el('Product', [
    tx('ProductCode', clip(p.code, SAFT_LEN.middle2)),
    tx('GoodsServicesID', '01'),
    opt('ProductGroup', clip(p.group, SAFT_LEN.middle2)),
    tx('Description', clip(p.name, SAFT_LEN.long)),
    tx('ProductCommodityCode', p.commodityCode),
    opt('ValuationMethod', p.valuation),
    tx('UOMBase', p.uom),
    tx('UOMStandard', p.uom),
    tx('UOMToUOMBaseConversionFactor', '1'),
  ]);
}

/**
 * A company without stock items: one product "0" (ADR-0057). Приложение № 3, IV.6–7 uses
 * ProductCode "0" for lines without a product; MF.P.6 allows commodity code "0"; H87 (piece)
 * is a valid unit of the nomenclature.
 */
export const SAFT_PLACEHOLDER_PRODUCT: SaftProduct = {
  code: '0',
  name: 'Няма материални запаси',
  group: null,
  commodityCode: '0',
  uom: 'H87',
  valuation: null,
};

// ---------------------------------------------------------------------------
// GeneralLedgerEntries
// ---------------------------------------------------------------------------

export type SaftGlLine = {
  recordId: string;
  saftCode: string;
  accountCode: string;
  documentNumber: string | null;
  customerId: string;
  supplierId: string;
  description: string;
  side: 'D' | 'C';
  amount: Decimal.Value;
  /** The document currency and amount, if the line was entered in another currency. */
  currency: string | null;
  currencyAmount: Decimal.Value | null;
};

export type SaftTransaction = {
  id: string;
  period: number;
  year: number;
  /** GL.12: the date of the document behind the entry (or the entry's date). */
  date: string;
  /** GL.17: the day the entry was entered. */
  systemDate: string;
  /** GL.18: the accounting date. */
  postingDate: string;
  description: string;
  customerId: string;
  supplierId: string;
  lines: readonly SaftGlLine[];
};

/**
 * TaxInformation of a ledger line: Приложение № 3, IV.8.2 lets a line not tied to the
 * expense tax (600) or withholding tax (700) carry the "not applicable" codes; the program
 * does not compute those taxes (ADR-0057), and the VAT detail goes with the documents.
 */
const NO_TAX = el('TaxInformation', [
  tx('TaxType', SAFT_NO_TAX_TYPE),
  tx('TaxCode', SAFT_NO_TAX_CODE),
  amountXml('TaxAmount', 0),
]);

export function transactionXml(t: SaftTransaction): string {
  return el('Transaction', [
    tx('TransactionID', clip(t.id, SAFT_LEN.middle2)),
    tx('Period', String(t.period)),
    tx('PeriodYear', String(t.year)),
    tx('TransactionDate', t.date),
    tx('Description', clip(t.description, SAFT_LEN.long) || `Статия ${t.id}`),
    tx('SystemEntryDate', t.systemDate),
    tx('GLPostingDate', t.postingDate),
    tx('CustomerID', t.customerId),
    tx('SupplierID', t.supplierId),
    ...t.lines.map((l) =>
      el('TransactionLine', [
        tx('RecordID', clip(l.recordId, SAFT_LEN.short)),
        tx('AccountID', l.saftCode),
        tx('TaxpayerAccountID', clip(l.accountCode, SAFT_LEN.middle2)),
        opt('SourceDocumentID', clip(l.documentNumber, SAFT_LEN.middle1)),
        tx('CustomerID', l.customerId),
        tx('SupplierID', l.supplierId),
        tx('Description', clip(l.description, SAFT_LEN.long) || clip(t.description, 256) || '-'),
        amountXml(
          l.side === 'D' ? 'DebitAmount' : 'CreditAmount',
          l.amount,
          l.currency ?? 'EUR',
          l.currency ? (l.currencyAmount ?? l.amount) : l.amount,
        ),
        NO_TAX,
      ]),
    ),
  ]);
}

/** QA IV.2.6: the transaction of a month without entries. */
export function placeholderTransactionXml(period: number, year: number): string {
  return el('Transaction', [
    tx('TransactionID', '1'),
    tx('Period', String(period)),
    tx('PeriodYear', String(year)),
    tx('TransactionDate', '1900-01-01'),
    tx('Description', ' '),
    tx('SystemEntryDate', '1900-01-01'),
    tx('GLPostingDate', '1900-01-01'),
    tx('CustomerID', '0'),
    tx('SupplierID', '0'),
    el('TransactionLine', [
      tx('RecordID', '1'),
      tx('AccountID', SAFT_PLACEHOLDER_ACCOUNT),
      tx('TaxpayerAccountID', '0'),
      tx('CustomerID', '0'),
      tx('SupplierID', '0'),
      tx('Description', ' '),
      amountXml('DebitAmount', 0),
      NO_TAX,
    ]),
  ]);
}

/** The opening of GeneralLedgerEntries with its control totals (GL.1–GL.3) and journal. */
export function glEntriesOpen(count: number, debit: Decimal.Value, credit: Decimal.Value): string {
  return (
    `<${P}GeneralLedgerEntries>` +
    tx('NumberOfEntries', String(count)) +
    tx('TotalDebit', saftMoney(debit)) +
    tx('TotalCredit', saftMoney(credit)) +
    `<${P}Journal>` +
    tx('JournalID', 'GL') +
    tx('Description', 'Главна книга')
  );
}
export const GL_ENTRIES_CLOSE = `</${P}Journal></${P}GeneralLedgerEntries>`;

// ---------------------------------------------------------------------------
// SourceDocuments
// ---------------------------------------------------------------------------

/** Nom_Invoice_Types: 01 фактура, 02 дебитно известие, 03 кредитно известие, 07 митническа
 * декларация, 09 протокол, 81 отчет за извършените продажби. */
export const SAFT_INVOICE_TYPE: Record<VatDocumentKind, string> = {
  invoice: '01',
  debit_note: '02',
  credit_note: '03',
  protocol: '09',
  protocol_decrease: '09',
  customs: '07',
  sales_report: '81',
};

/**
 * S.I.47 and QA III.5: "D" when the line increases the receivable (sales) or the payable
 * (purchases), "C" when a positive amount decreases it. Credit notes are kept with positive
 * amounts, so their lines are "C".
 */
export const saftInvoiceIndicator = (sign: LedgerSign): 'D' | 'C' => (sign < 0 ? 'C' : 'D');

export type SaftInvoiceLine = {
  lineNo: number;
  saftCode: string;
  description: string;
  net: Decimal.Value;
  vat: Decimal.Value;
  taxCode: string;
  ratePercent: string | null;
};

export type SaftInvoice = {
  number: string;
  direction: 'sale' | 'purchase';
  kind: VatDocumentKind;
  /** As in the VAT ledger: −1 a decrease or an annulment, 0 a protocol annulled in its month. */
  sign: LedgerSign;
  party: { id: string; name: string; street: string; city: string; country: string };
  saftCode: string;
  period: number;
  year: number;
  issueDate: string;
  taxPointDate: string;
  postingDate: string;
  transactionId: string;
  lines: readonly SaftInvoiceLine[];
};

function taxInformationXml(
  name: string,
  code: string,
  pct: string | null,
  base: Decimal.Value,
  vat: Decimal.Value,
): string {
  return el(name, [
    tx('TaxType', SAFT_VAT_TAX_TYPE),
    tx('TaxCode', code),
    opt('TaxPercentage', pct === null ? null : new Decimal(pct).toFixed()),
    tx('TaxBase', saftMoney(base)),
    amountXml('TaxAmount', vat),
  ]);
}

/**
 * InvoiceStructure (S.I.*) for a VAT document. The documents carry no products or
 * quantities: each line is ProductCode "0" (Приложение № 3, IV.6) with quantity 1 and its
 * net amount as the unit price (ADR-0057).
 */
export function invoiceXml(i: SaftInvoice): string {
  const indicator = saftInvoiceIndicator(i.sign);
  // A protocol is in both sections and names the supplier in both (QA v2, чл. 117).
  const customer = i.direction === 'sale' && !isProtocol(i.kind);
  const partyTag = customer ? 'CustomerInfo' : 'SupplierInfo';
  const idTag = customer ? 'CustomerID' : 'SupplierID';
  const lines = i.sign === 0 ? i.lines.map((l) => ({ ...l, net: 0, vat: 0 })) : i.lines;
  let net = new Decimal(0);
  let vat = new Decimal(0);
  const totals = new Map<string, { pct: string | null; base: Decimal; vat: Decimal }>();
  for (const l of lines) {
    net = net.plus(l.net);
    vat = vat.plus(l.vat);
    const key = `${l.taxCode}|${l.ratePercent ?? ''}`;
    const t = totals.get(key) ?? { pct: l.ratePercent, base: new Decimal(0), vat: new Decimal(0) };
    totals.set(key, { pct: t.pct, base: t.base.plus(l.net), vat: t.vat.plus(l.vat) });
  }
  return el('Invoice', [
    tx('InvoiceNo', clip(i.number, SAFT_LEN.middle2)),
    el(partyTag, [
      tx(idTag, i.party.id),
      tx('Name', clip(i.party.name, SAFT_LEN.middle2)),
      addressXml('BillingAddress', {
        street: i.party.street,
        city: i.party.city,
        country: i.party.country,
      }),
    ]),
    tx('AccountID', i.saftCode),
    tx('Period', String(i.period)),
    tx('PeriodYear', String(i.year)),
    tx('InvoiceDate', i.issueDate),
    tx('InvoiceType', SAFT_INVOICE_TYPE[i.kind]),
    tx('SelfBillingIndicator', 'N'),
    tx('GLPostingDate', i.postingDate),
    tx('TransactionID', clip(i.transactionId, SAFT_LEN.middle2)),
    ...lines.map((l) =>
      el('InvoiceLine', [
        tx('LineNumber', String(l.lineNo)),
        tx('AccountID', l.saftCode),
        tx('ProductCode', '0'),
        tx('Quantity', '1'),
        tx('UnitPrice', saftMoney(l.net)),
        tx('TaxPointDate', i.taxPointDate),
        tx('Description', clip(l.description, SAFT_LEN.long) || `Ред ${l.lineNo}`),
        amountXml('InvoiceLineAmount', l.net),
        tx('DebitCreditIndicator', indicator),
        taxInformationXml('TaxInformation', l.taxCode, l.ratePercent, l.net, l.vat),
      ]),
    ),
    el('InvoiceDocumentTotals', [
      ...[...totals.entries()].map(([key, t]) =>
        taxInformationXml('TaxInformationTotals', key.split('|')[0] ?? '', t.pct, t.base, t.vat),
      ),
      tx('NetTotal', saftMoney(net)),
      tx('GrossTotal', saftMoney(net.plus(vat))),
    ]),
  ]);
}

/** QA IV.2.6: the invoice of a month without documents of this direction. */
export function placeholderInvoiceXml(direction: 'sale' | 'purchase'): string {
  const isSale = direction === 'sale';
  return el('Invoice', [
    tx('InvoiceNo', '1'),
    el(isSale ? 'CustomerInfo' : 'SupplierInfo', [
      tx(isSale ? 'CustomerID' : 'SupplierID', '0'),
      tx('Name', ' '),
      addressXml('BillingAddress', { city: '', country: 'BG' }),
    ]),
    tx('AccountID', SAFT_PLACEHOLDER_ACCOUNT),
    tx('InvoiceDate', '1900-01-01'),
    tx('InvoiceType', '01'),
    tx('SelfBillingIndicator', 'N'),
    tx('TransactionID', '1'),
    el('InvoiceLine', [
      tx('LineNumber', '1'),
      tx('AccountID', SAFT_PLACEHOLDER_ACCOUNT),
      tx('ProductCode', '0'),
      tx('ProductDescription', '0'),
      tx('Quantity', '0'),
      tx('InvoiceUOM', '0'),
      tx('UOMToUOMBaseConversionFactor', '1'),
      tx('UnitPrice', '0.00'),
      tx('TaxPointDate', '1900-01-01'),
      tx('Description', isSale ? 'Продажба' : 'Покупка'),
      amountXml('InvoiceLineAmount', 0),
      tx('DebitCreditIndicator', 'D'),
      el('TaxInformation', [
        tx('TaxType', SAFT_NO_TAX_TYPE),
        tx('TaxCode', SAFT_NO_TAX_CODE),
        amountXml('TaxAmount', 0),
      ]),
    ]),
  ]);
}

export type SaftPaymentLine = {
  lineNo: number;
  saftCode: string;
  documentNumber: string | null;
  customerId: string;
  supplierId: string;
  description: string;
  /** SD.P.26: D for money coming in, C for money going out. */
  indicator: 'D' | 'C';
  amount: Decimal.Value;
};

export type SaftPayment = {
  ref: string;
  period: number;
  year: number;
  transactionId: string;
  date: string;
  method: string;
  description: string;
  lines: readonly SaftPaymentLine[];
};

export function paymentXml(p: SaftPayment): string {
  return el('Payment', [
    tx('PaymentRefNo', clip(p.ref, SAFT_LEN.middle1)),
    tx('Period', String(p.period)),
    tx('PeriodYear', String(p.year)),
    tx('TransactionID', clip(p.transactionId, SAFT_LEN.middle2)),
    tx('TransactionDate', p.date),
    tx('PaymentMethod', p.method),
    tx('Description', clip(p.description, SAFT_LEN.long) || 'Плащане'),
    ...p.lines.map((l) =>
      el('PaymentLine', [
        tx('LineNumber', String(l.lineNo)),
        opt('SourceDocumentID', clip(l.documentNumber, SAFT_LEN.middle1)),
        tx('AccountID', l.saftCode),
        tx('CustomerID', l.customerId),
        tx('SupplierID', l.supplierId),
        opt('Description', clip(l.description, SAFT_LEN.long)),
        tx('DebitCreditIndicator', l.indicator),
        amountXml('PaymentLineAmount', l.amount),
      ]),
    ),
  ]);
}

/** QA IV.2.6: the payment of a month without payments. */
export function placeholderPaymentXml(): string {
  return el('Payment', [
    tx('PaymentRefNo', '0'),
    tx('Period', '0'),
    tx('PeriodYear', '0'),
    tx('TransactionID', '0'),
    tx('TransactionDate', '1900-01-01'),
    tx('PaymentMethod', '0'),
    tx('Description', '0'),
    el('PaymentLine', [
      tx('LineNumber', '1'),
      tx('AccountID', SAFT_PLACEHOLDER_ACCOUNT),
      tx('CustomerID', '0'),
      tx('SupplierID', '0'),
      tx('DebitCreditIndicator', 'D'),
      amountXml('PaymentLineAmount', 0),
    ]),
  ]);
}

/** The opening of SalesInvoices, PurchaseInvoices or Payments with its control totals. */
export function sectionOpen(
  name: 'SalesInvoices' | 'PurchaseInvoices' | 'Payments',
  count: number,
  debit: Decimal.Value,
  credit: Decimal.Value,
): string {
  return (
    `<${P}${name}>` +
    tx('NumberOfEntries', String(count)) +
    tx('TotalDebit', saftMoney(debit)) +
    tx('TotalCredit', saftMoney(credit))
  );
}
export const sectionClose = (name: string) => `</${P}${name}>`;

export const AUDIT_FILE_OPEN =
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<${P}AuditFile xmlns:nsSAFT="${SAFT_NS}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`;
export const AUDIT_FILE_CLOSE = `</${P}AuditFile>\n`;
export const tagOpen = (name: string) => `<${P}${name}>`;
export const tagClose = (name: string) => `</${P}${name}>`;
