import { describe, expect, it } from 'vitest';
import { saftFigures, saftReconcileMonthly, type SaftBooks } from './saft-reconcile';
import { parseXml } from './xml-tree';

const amt = (name: string, v: string) => `<n:${name}><n:Amount>${v}</n:Amount></n:${name}>`;
const line = (code: string, nra: string, side: 'D' | 'C', v: string) =>
  `<n:TransactionLine><n:AccountID>${nra}</n:AccountID><n:TaxpayerAccountID>${code}</n:TaxpayerAccountID>${amt(side === 'D' ? 'DebitAmount' : 'CreditAmount', v)}</n:TransactionLine>`;
const account = (code: string, nra: string, open: string, close: string) =>
  `<n:Account><n:AccountID>${nra}</n:AccountID><n:TaxpayerAccountID>${code}</n:TaxpayerAccountID>` +
  `<n:OpeningDebitBalance>${open}</n:OpeningDebitBalance><n:ClosingDebitBalance>${close}</n:ClosingDebitBalance></n:Account>`;
const invLine = (ind: 'D' | 'C', net: string, code: string, vat: string) =>
  `<n:InvoiceLine>${amt('InvoiceLineAmount', net)}<n:DebitCreditIndicator>${ind}</n:DebitCreditIndicator>` +
  `<n:TaxInformation><n:TaxCode>${code}</n:TaxCode>${amt('TaxAmount', vat)}</n:TaxInformation></n:InvoiceLine>`;

/** A month: a sale 100 + 20 VAT and an exempt 30, a credit note 10 + 2, a no-credit purchase 50 + 10, cash 60 in. */
function file(o: { saleNet?: string; cashIn?: string } = {}) {
  const saleNet = o.saleNet ?? '100.00';
  const cashIn = o.cashIn ?? '60.00';
  const xml = `<n:AuditFile xmlns:n="urn:t">
<n:MasterFilesMonthly><n:GeneralLedgerAccounts>
${account('411', '411', '0.00', '78.00')}${account('501', '501', '0.00', '60.00')}
</n:GeneralLedgerAccounts>
<n:Customers><n:Customer><n:CustomerID>10999</n:CustomerID><n:AccountID>411</n:AccountID>
<n:OpeningDebitBalance>0.00</n:OpeningDebitBalance><n:ClosingDebitBalance>78.00</n:ClosingDebitBalance></n:Customer></n:Customers>
<n:Suppliers><n:Supplier><n:SupplierID>0</n:SupplierID><n:AccountID>998</n:AccountID></n:Supplier></n:Suppliers>
</n:MasterFilesMonthly>
<n:GeneralLedgerEntries><n:NumberOfEntries>2</n:NumberOfEntries><n:TotalDebit>198.00</n:TotalDebit><n:TotalCredit>198.00</n:TotalCredit>
<n:Journal><n:Transaction>${line('411', '411', 'D', '138.00')}${line('703', '703', 'C', '138.00')}</n:Transaction>
<n:Transaction>${line('501', '501', 'D', cashIn)}${line('411', '411', 'C', '60.00')}</n:Transaction></n:Journal>
</n:GeneralLedgerEntries>
<n:SourceDocumentsMonthly>
<n:SalesInvoices><n:Invoice><n:AccountID>411</n:AccountID>${invLine('D', saleNet, '100211', '20.00')}${invLine('D', '30.00', '100219', '0.00')}</n:Invoice>
<n:Invoice><n:AccountID>411</n:AccountID>${invLine('C', '10.00', '100211', '2.00')}</n:Invoice></n:SalesInvoices>
<n:Payments><n:Payment><n:PaymentLine><n:AccountID>501</n:AccountID><n:DebitCreditIndicator>D</n:DebitCreditIndicator>${amt('PaymentLineAmount', cashIn)}</n:PaymentLine></n:Payment></n:Payments>
<n:PurchaseInvoices><n:Invoice><n:AccountID>401</n:AccountID>${invLine('D', '50.00', '100330', '10.00')}</n:Invoice></n:PurchaseInvoices>
</n:SourceDocumentsMonthly></n:AuditFile>`;
  const r = parseXml(xml);
  if (!r.ok) throw new Error(r.error);
  return saftFigures(r.root);
}

const books = (): SaftBooks => ({
  entries: 2,
  accounts: [
    {
      code: '411',
      saftCode: '411',
      opening: '0.00',
      debit: '138.00',
      credit: '60.00',
      closing: '78.00',
    },
    {
      code: '501',
      saftCode: '501',
      opening: '0.00',
      debit: '60.00',
      credit: '0.00',
      closing: '60.00',
    },
    {
      code: '703',
      saftCode: '703',
      opening: '0.00',
      debit: '0.00',
      credit: '138.00',
      closing: '-138.00',
    },
  ],
  parties: [
    { key: '10999|411', opening: '0.00', debit: '138.00', credit: '60.00', closing: '78.00' },
  ],
  sales: {
    records: 2,
    totals: {
      '02-10': '90.00',
      '02-11': '90.00',
      '02-19': '30.00',
      '02-20': '18.00',
      '02-21': '18.00',
    },
  },
  purchases: { records: 1, totals: { '03-30': '60.00' } },
});

describe('saftReconcileMonthly', () => {
  it('a file that agrees with the books has no differences', () => {
    // 703 has turnover only (no account record): its balance is not in this small file.
    const b = books();
    expect(saftReconcileMonthly(file(), b).filter((d) => !d.what.startsWith('Сметка 703'))).toEqual(
      [],
    );
  });

  it('reads credit notes as negative and the no-credit purchases as base plus tax', () => {
    const f = file();
    expect(f.sales.byCode.get('100211')?.base.toFixed(2)).toBe('90.00');
    expect(f.sales.byCode.get('100211')?.vat.toFixed(2)).toBe('18.00');
    expect(f.sales.count).toBe(2);
    expect(f.parties.size).toBe(1); // the supplier placeholder is left out
    expect(
      f.purchases.byCode.get('100330')?.base.plus(f.purchases.byCode.get('100330')!.vat).toFixed(2),
    ).toBe('60.00');
  });

  it('names each place where the file and the books differ', () => {
    const d = saftReconcileMonthly(file({ saleNet: '101.00', cashIn: '61.00' }), books());
    const what = d.map((x) => x.what);
    expect(what).toContain('Продажби: код 100211, основа (02-11)');
    expect(what).toContain('Продажби: облагаеми основи (02-10)');
    expect(what).toContain('Сметка 501: оборот дебит');
    expect(what).toContain('Плащания 501: постъпления');
    expect(d.find((x) => x.what === 'Сметка 501: оборот дебит')).toEqual({
      what: 'Сметка 501: оборот дебит',
      file: '61.00',
      books: '60.00',
    });
  });

  it('catches a counterparty, an account or a document that only one side has', () => {
    const b = books();
    b.parties.push({
      key: '10777|411',
      opening: '0.00',
      debit: '5.00',
      credit: '0.00',
      closing: '5.00',
    });
    b.accounts = b.accounts.filter((a) => a.code !== '501');
    b.sales.records = 3;
    b.entries = 3;
    const what = saftReconcileMonthly(file(), b).map((x) => x.what);
    expect(what).toContain('Контрагент 10777|411: липсва във файла');
    expect(what).toContain('Сметка 501: има оборот само във файла');
    expect(what).toContain('Продажби: брой документи');
    expect(what).toContain('Брой статии');
  });
});
