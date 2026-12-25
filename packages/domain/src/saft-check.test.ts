import { describe, expect, it } from 'vitest';
import {
  saftBusinessRules,
  saftLinedXml,
  saftLinePaths,
  saftNodesAt,
  saftRefOf,
  saftSchemaMessage,
  type SaftCheckCodes,
} from './saft-check';
import { parseXml, type XmlNode } from './xml-tree';

const codes: SaftCheckCodes = {
  account: new Set(['101', '411', '501', '703', '60101']),
  tax: new Map([['100211', '100']]),
  invoiceType: new Set(['01']),
  paymentMethod: new Set(['01', '03']),
  paymentMechanism: new Set(['10', '42']),
  stockMovement: new Set(['10', '30']),
  assetMovement: new Set(['10', '30']),
  vatTaxType: new Set(['100010']),
  inventoryType: new Set(['30']),
  uom: new Set(['H87']),
  country: new Set(['BG']),
  region: new Set(['BG-22']),
  currency: new Set(['EUR']),
  cn8: new Set(['01012100']),
  ibanLength: new Map([['BG', 22]]),
};

const amount = (tag: string, v: string) =>
  `<${tag}><Amount>${v}</Amount><CurrencyCode>EUR</CurrencyCode><CurrencyAmount>${v}</CurrencyAmount></${tag}>`;

const line = (account: string, side: 'D' | 'C', v: string, customer = '0') =>
  `<TransactionLine><RecordID>1</RecordID><AccountID>${account}</AccountID><CustomerID>${customer}</CustomerID><SupplierID>0</SupplierID>${amount(side === 'D' ? 'DebitAmount' : 'CreditAmount', v)}<TaxInformation><TaxType>000</TaxType><TaxCode>000000</TaxCode></TaxInformation></TransactionLine>`;

type Opts = {
  comment?: string;
  entries?: string;
  totalDebit?: string;
  transactions?: string;
  accounts?: string;
  iban?: string;
  sales?: string;
  payments?: string;
};

/** A small monthly file: one sale on credit, 411/703, 240.00, customer 10999900022. */
function monthly(o: Opts = {}): XmlNode {
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?><nsSAFT:AuditFile xmlns:nsSAFT="mf:nra:dgti:dxxxx:declaration:v1">` +
    `<nsSAFT:Header><nsSAFT:AuditFileCountry>BG</nsSAFT:AuditFileCountry><nsSAFT:AuditFileRegion>BG-22</nsSAFT:AuditFileRegion>` +
    `<nsSAFT:Company><nsSAFT:RegistrationNumber>999900001</nsSAFT:RegistrationNumber><nsSAFT:TaxRegistration><nsSAFT:TaxRegistrationNumber>BG999900001</nsSAFT:TaxRegistrationNumber><nsSAFT:TaxType>100010</nsSAFT:TaxType></nsSAFT:TaxRegistration>` +
    `<nsSAFT:BankAccount><nsSAFT:IBANNumber>${o.iban ?? 'BG08TEST00000000000001'}</nsSAFT:IBANNumber></nsSAFT:BankAccount></nsSAFT:Company>` +
    `<nsSAFT:DefaultCurrencyCode>EUR</nsSAFT:DefaultCurrencyCode>` +
    `<nsSAFT:SelectionCriteria><nsSAFT:SelectionStartDate>2026-12-01</nsSAFT:SelectionStartDate><nsSAFT:SelectionEndDate>2026-12-31</nsSAFT:SelectionEndDate></nsSAFT:SelectionCriteria>` +
    `<nsSAFT:HeaderComment>${o.comment ?? 'M'}</nsSAFT:HeaderComment></nsSAFT:Header>` +
    `<MasterFilesMonthly><GeneralLedgerAccounts>${
      o.accounts ??
      `<Account><AccountID>411</AccountID><OpeningDebitBalance>0.00</OpeningDebitBalance><ClosingDebitBalance>240.00</ClosingDebitBalance></Account>` +
        `<Account><AccountID>703</AccountID><OpeningCreditBalance>0.00</OpeningCreditBalance><ClosingCreditBalance>240.00</ClosingCreditBalance></Account>`
    }</GeneralLedgerAccounts>` +
    `<Customers><Customer><CustomerID>10999900022</CustomerID><AccountID>411</AccountID></Customer></Customers>` +
    `<Products><Product><ProductCode>0</ProductCode><UOMBase>H87</UOMBase><UOMStandard>H87</UOMStandard><UOMToUOMBaseConversionFactor>1</UOMToUOMBaseConversionFactor></Product></Products>` +
    `</MasterFilesMonthly>` +
    `<GeneralLedgerEntries><NumberOfEntries>${o.entries ?? '1'}</NumberOfEntries><TotalDebit>${o.totalDebit ?? '240.00'}</TotalDebit><TotalCredit>240.00</TotalCredit><Journal><JournalID>GL</JournalID>${
      o.transactions ??
      `<Transaction><TransactionID>7</TransactionID><TransactionDate>2026-12-05</TransactionDate>${line('411', 'D', '240.00', '10999900022')}${line('703', 'C', '240.00', '10999900022')}</Transaction>`
    }</Journal></GeneralLedgerEntries>` +
    `<SourceDocumentsMonthly>${
      o.sales ??
      `<SalesInvoices><NumberOfEntries>1</NumberOfEntries><TotalDebit>200.00</TotalDebit><TotalCredit>0.00</TotalCredit>` +
        `<Invoice><InvoiceNo>0000000001</InvoiceNo><InvoiceDate>2026-12-05</InvoiceDate><InvoiceType>01</InvoiceType><TransactionID>7</TransactionID>` +
        `<InvoiceLine><ProductCode>0</ProductCode>${amount('InvoiceLineAmount', '200.00')}<DebitCreditIndicator>D</DebitCreditIndicator>` +
        `<TaxInformation><TaxType>100</TaxType><TaxCode>100211</TaxCode>${amount('TaxAmount', '40.00')}</TaxInformation></InvoiceLine>` +
        `<InvoiceDocumentTotals><TaxInformationTotals><TaxType>100</TaxType><TaxCode>100211</TaxCode>${amount('TaxAmount', '40.00')}</TaxInformationTotals>` +
        `<NetTotal>200.00</NetTotal><GrossTotal>240.00</GrossTotal></InvoiceDocumentTotals></Invoice></SalesInvoices>`
    }${
      o.payments ??
      `<Payments><NumberOfEntries>0</NumberOfEntries><TotalDebit>0.00</TotalDebit><TotalCredit>0.00</TotalCredit>` +
        `<Payment><PaymentRefNo>0</PaymentRefNo><TransactionID>0</TransactionID><TransactionDate>1900-01-01</TransactionDate><PaymentMethod>03</PaymentMethod>` +
        `<PaymentLine><AccountID>998</AccountID><CustomerID>0</CustomerID><SupplierID>0</SupplierID><DebitCreditIndicator>D</DebitCreditIndicator>${amount('PaymentLineAmount', '0.00')}</PaymentLine></Payment></Payments>`
    }</SourceDocumentsMonthly></nsSAFT:AuditFile>`;
  const p = parseXml(xml);
  if (!p.ok) throw new Error(p.error);
  return p.root;
}

const rules = (root: XmlNode, kind: 'M' | 'A' | 'D' = 'M') =>
  saftBusinessRules(root, kind, codes).map((i) => i.rule);

describe('saftBusinessRules', () => {
  it('passes a consistent file, its placeholder section included', () => {
    expect(saftBusinessRules(monthly(), 'M', codes)).toEqual([]);
  });

  it('catches control totals that do not match the records', () => {
    const out = saftBusinessRules(monthly({ entries: '2', totalDebit: '250.00' }), 'M', codes);
    expect(out.map((i) => i.rule)).toEqual(['GL.1', 'GL.2']);
    expect(out[0]?.message).toBe('Записи в главната книга: обявени са 2, а във файла има 1.');
  });

  it('catches an unbalanced entry and points at it', () => {
    const t = `<Transaction><TransactionID>9</TransactionID><TransactionDate>2026-12-05</TransactionDate>${line('411', 'D', '240.00')}${line('703', 'C', '230.00')}</Transaction>`;
    const out = saftBusinessRules(monthly({ transactions: t }), 'M', codes);
    const gl = out.find((i) => i.message.startsWith('Запис 9'));
    expect(gl?.ref).toEqual({ kind: 'entry', number: '9' });
    expect(gl?.message).toBe('Запис 9: дебит 240.00 не е равен на кредит 230.00.');
  });

  it('rolls each account forward: closing − opening = turnover', () => {
    const accounts =
      `<Account><AccountID>411</AccountID><OpeningDebitBalance>0.00</OpeningDebitBalance><ClosingDebitBalance>200.00</ClosingDebitBalance></Account>` +
      `<Account><AccountID>703</AccountID><OpeningCreditBalance>0.00</OpeningCreditBalance><ClosingCreditBalance>240.00</ClosingCreditBalance></Account>`;
    const out = saftBusinessRules(monthly({ accounts }), 'M', codes);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ rule: 'MF.GLA.12', ref: { kind: 'account', code: '411' } });
  });

  it('flags a balance given on both sides and an account missing from the list', () => {
    const accounts = `<Account><AccountID>411</AccountID><OpeningDebitBalance>0.00</OpeningDebitBalance><OpeningCreditBalance>0.00</OpeningCreditBalance><ClosingDebitBalance>240.00</ClosingDebitBalance></Account>`;
    expect(rules(monthly({ accounts }))).toEqual(['MF.GLA.9', 'GL.24']);
  });

  it('checks codes against the nomenclatures, placeholders allowed', () => {
    const t = `<Transaction><TransactionID>7</TransactionID><TransactionDate>2026-12-05</TransactionDate>${line('412', 'D', '240.00', '10999900022')}${line('703', 'C', '240.00', '10999900022')}</Transaction>`;
    const out = saftBusinessRules(monthly({ transactions: t }), 'M', codes);
    const unknown = out.find((i) => i.rule === 'MF.GLA.2');
    expect(unknown?.message).toBe('Непозната сметка „412“: няма я в номенклатурата на НАП.');
    expect(unknown?.ref).toEqual({ kind: 'account', code: '412' });
  });

  it('checks the IBAN check digits and the length of its country', () => {
    expect(rules(monthly({ iban: 'BG09TEST00000000000001' }))).toEqual(['S.BA.1']);
    const out = saftBusinessRules(monthly({ iban: 'BG85TEST000000000000001' }), 'M', codes);
    expect(out[0]?.message).toBe('IBAN с дължина 23, а за BG е 22.');
  });

  it('checks the kind of file and the invoice totals', () => {
    expect(rules(monthly({ comment: 'A' }))).toEqual(['S.H.11']);
    const sales =
      `<SalesInvoices><NumberOfEntries>1</NumberOfEntries><TotalDebit>200.00</TotalDebit><TotalCredit>0.00</TotalCredit>` +
      `<Invoice><InvoiceNo>0000000001</InvoiceNo><InvoiceDate>2026-12-05</InvoiceDate><TransactionID>7</TransactionID>` +
      `<InvoiceLine>${amount('InvoiceLineAmount', '200.00')}<DebitCreditIndicator>D</DebitCreditIndicator></InvoiceLine>` +
      `<InvoiceDocumentTotals><TaxInformationTotals>${amount('TaxAmount', '40.00')}</TaxInformationTotals>` +
      `<NetTotal>200.00</NetTotal><GrossTotal>250.00</GrossTotal></InvoiceDocumentTotals></Invoice></SalesInvoices>`;
    const out = saftBusinessRules(monthly({ sales }), 'M', codes);
    expect(out.map((i) => i.rule)).toEqual(['S.I.67']);
    expect(out[0]?.ref).toEqual({ kind: 'entry', number: '7' });
  });

  it('counts the lines of payments, not the payments (SD.P.1)', () => {
    const payments =
      `<Payments><NumberOfEntries>1</NumberOfEntries><TotalDebit>50.00</TotalDebit><TotalCredit>50.00</TotalCredit>` +
      `<Payment><TransactionID>8</TransactionID><TransactionDate>2026-12-10</TransactionDate>` +
      `<PaymentLine><AccountID>501</AccountID><DebitCreditIndicator>D</DebitCreditIndicator>${amount('PaymentLineAmount', '50.00')}</PaymentLine>` +
      `<PaymentLine><AccountID>501</AccountID><DebitCreditIndicator>C</DebitCreditIndicator>${amount('PaymentLineAmount', '50.00')}</PaymentLine>` +
      `</Payment></Payments>`;
    expect(rules(monthly({ payments }))).toEqual(['SD.P.1']);
  });

  it('accepts the filer itself for an operation without a counterparty (Q&A GL.19)', () => {
    const t = `<Transaction><TransactionID>7</TransactionID><TransactionDate>2026-12-05</TransactionDate>${line('411', 'D', '240.00', '10999900001')}${line('703', 'C', '240.00', '10999900001')}</Transaction>`;
    expect(rules(monthly({ transactions: t }))).toEqual([]);
  });

  it('flags a customer that a record names but the master files do not have', () => {
    const t = `<Transaction><TransactionID>7</TransactionID><TransactionDate>2026-12-05</TransactionDate>${line('411', 'D', '240.00', '10999900099')}${line('703', 'C', '240.00', '10999900099')}</Transaction>`;
    const out = saftBusinessRules(monthly({ transactions: t }), 'M', codes);
    expect(out.map((i) => i.rule)).toEqual(['MF.C.3']);
    expect(out[0]?.ref).toEqual({ kind: 'party', id: '10999900099' });
  });
});

describe('schema findings', () => {
  it('puts every opening tag on its own line without touching values', () => {
    const lined = saftLinedXml('<?xml version="1.0"?><a><b> x </b><c/><d></d></a>');
    expect(lined).toBe('<?xml version="1.0"?>\n<a>\n<b> x </b>\n<c/>\n<d></d></a>');
    expect(saftLinePaths(lined)).toEqual(['', 'a', 'a/b[1]', 'a/c[1]', 'a/d[1]']);
  });

  it('finds the record behind a line', () => {
    const root = monthly();
    const lined = saftLinedXml(
      '<AuditFile><GeneralLedgerEntries><Journal><Transaction><TransactionID>7</TransactionID></Transaction></Journal></GeneralLedgerEntries></AuditFile>',
    );
    const paths = saftLinePaths(lined);
    expect(paths[4]).toBe(
      'AuditFile/GeneralLedgerEntries[1]/Journal[1]/Transaction[1]/TransactionID[1]',
    );
    expect(saftRefOf(saftNodesAt(root, paths[4] ?? ''))).toEqual({ kind: 'entry', number: '7' });
  });

  it('translates the common libxml2 messages', () => {
    const ns = '{mf:nra:dgti:dxxxx:declaration:v1}';
    expect(
      saftSchemaMessage(
        `Schemas validity error : Element '${ns}AccountID': This element is not expected. Expected is ( ${ns}AssetID ).`,
      ),
    ).toBe('Елементът „AccountID“ не е на мястото си: очаква се „AssetID“.');
    expect(
      saftSchemaMessage(
        `Element '${ns}Name': [facet 'maxLength'] The value 'xxxx' has a length of '4'; this exceeds the allowed maximum length of '3'.`,
      ),
    ).toBe('„Name“: стойността е дълга 4 знака, а са позволени до 3.');
    expect(
      saftSchemaMessage(
        `Element '${ns}TransactionDate': '2026-13-01' is not a valid value of the atomic type 'xs:date'.`,
      ),
    ).toBe('„TransactionDate“: „2026-13-01“ не е валидна дата.');
    expect(saftSchemaMessage(`Element '${ns}X': Something new.`)).toBe(
      '„X“: несъответствие със схемата (Something new.).',
    );
  });
});
