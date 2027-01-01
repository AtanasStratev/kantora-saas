import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import {
  customsPostingLines,
  lineVat,
  nextReportNumber,
  salesReportPostingLines,
  settledDocumentProblems,
  splitGross,
  VAT_ENTRY_KINDS,
  vatDocumentProblems,
  vatPostingLines,
  vatTotals,
  type VatLine,
  type VatSettings,
} from './vat';

// Rates and accounts are FICTITIOUS test data (10 % and 7 % are not Bulgarian rates):
// real rates come only from legal_parameter with their official source.
const settings: VatSettings = {
  inputVatAccountId: 'in-vat',
  outputVatAccountId: 'out-vat',
  supplierAccountId: 'suppliers',
  customerAccountId: 'customers',
};
const line = (net: string, rate: string, vat = lineVat(net, rate)): VatLine => ({
  accountId: `acc-${rate}`,
  accountCode: 'x',
  description: '',
  net,
  rateKey: `test_${rate}`,
  ratePercent: rate,
  vat,
});
const balance = (ls: ReturnType<typeof vatPostingLines>) =>
  ls
    .reduce((s, l) => (l.side === 'D' ? s.plus(l.amount) : s.minus(l.amount)), new Decimal(0))
    .toFixed(2);

describe('VAT of a line and totals', () => {
  it('net × rate %, to the cent', () => {
    expect(lineVat('100.00', '10')).toBe('10.00');
    expect(lineVat('0.05', '10')).toBe('0.01'); // 0.005 → 0.01
    expect(lineVat('19.99', '7')).toBe('1.40'); // 1.3993
    expect(vatTotals([line('100.00', '10'), line('19.99', '7')])).toEqual({
      net: '119.99',
      vat: '11.40',
      gross: '131.39',
    });
  });
});

describe('vatDocumentProblems', () => {
  it('a sale must have the computed VAT; a purchase may differ by one cent per line', () => {
    expect(
      vatDocumentProblems('sale', [line('19.99', '7', '1.39')], settings).map((p) => p.code),
    ).toEqual(['VAT_MISMATCH']);
    expect(vatDocumentProblems('purchase', [line('19.99', '7', '1.39')], settings)).toEqual([]);
    expect(
      vatDocumentProblems('purchase', [line('19.99', '7', '1.37')], settings).map((p) => p.code),
    ).toEqual(['VAT_MISMATCH']);
  });
  it('needs lines, a positive base and the accounts of the settings', () => {
    expect(
      vatDocumentProblems('purchase', [line('0', '10')], {
        ...settings,
        inputVatAccountId: null,
      }).map((p) => p.message),
    ).toEqual([
      'Ред 1: данъчната основа трябва да е положителна.',
      'В настройките на ДДС липсва сметка за ДДС за покупките.',
    ]);
    expect(vatDocumentProblems('sale', [], settings).map((p) => p.code)).toEqual(['NO_LINES']);
  });
});

describe('vatPostingLines', () => {
  it('purchase invoice: Дт the line accounts and input VAT, Кт the supplier (total)', () => {
    const ls = vatPostingLines(
      'purchase',
      'invoice',
      [line('100.00', '10'), line('50.00', '7')],
      settings,
    );
    expect(ls.map((l) => [l.accountId, l.side, l.amount, l.withDocument])).toEqual([
      ['acc-10', 'D', '100.00', false],
      ['acc-7', 'D', '50.00', false],
      ['in-vat', 'D', '13.50', true],
      ['suppliers', 'C', '163.50', true],
    ]);
    expect(balance(ls)).toBe('0.00');
  });
  it('sale invoice: Дт the customer, Кт the revenue and output VAT; a credit note swaps sides', () => {
    const inv = vatPostingLines('sale', 'invoice', [line('200.00', '10')], settings);
    expect(inv.map((l) => [l.accountId, l.side, l.amount])).toEqual([
      ['customers', 'D', '220.00'],
      ['acc-10', 'C', '200.00'],
      ['out-vat', 'C', '20.00'],
    ]);
    const cn = vatPostingLines('sale', 'credit_note', [line('200.00', '10')], settings);
    expect(cn.map((l) => l.side)).toEqual(['C', 'D', 'D']);
    expect(balance(cn)).toBe('0.00');
  });
  it('a zero-rate line posts no VAT line', () => {
    const ls = vatPostingLines('purchase', 'invoice', [line('80.00', '0')], settings);
    expect(ls.map((l) => l.accountId)).toEqual(['acc-0', 'suppliers']);
  });
});

describe('a customs document (ADR-0079)', () => {
  const withCredit = { ...line('1000.00', '10'), credit: true };
  const noCredit = { ...line('200.00', '10'), accountId: 'goods', credit: false };
  it('posts only the VAT: the credit, the cost without credit, and the debt to customs', () => {
    const ls = customsPostingLines([withCredit, noCredit], 'customs', settings);
    expect(ls.map((l) => [l.accountId, l.side, l.amount])).toEqual([
      ['in-vat', 'D', '100.00'],
      ['goods', 'D', '20.00'],
      ['customs', 'C', '120.00'],
    ]);
    expect(balance(ls)).toBe('0.00');
    // The debt is to the customs, not to the supplier.
    expect(ls[2]?.withoutCounterparty).toBe(true);
    expect(ls[0]?.withoutCounterparty).toBeUndefined();
  });
  it('takes the VAT of the customs, but not a typing error, and not an import without VAT', () => {
    const problems = (vat: string) =>
      vatDocumentProblems('purchase', [line('1000.00', '10', vat)], settings, 'customs').map(
        (p) => p.code,
      );
    expect(problems('100.07')).toEqual([]);
    expect(problems('101.01')).toEqual(['VAT_MISMATCH']);
    expect(
      vatDocumentProblems('purchase', [line('10.00', '0', '0')], settings, 'customs').map(
        (p) => p.code,
      ),
    ).toEqual(['NO_VAT']);
  });
  it('checks the number and that the document is not later than its ledger', () => {
    const check = (number: string, issueDate = '2026-03-05', ledgerMonth = '2026-03-01') =>
      settledDocumentProblems({
        kind: 'customs',
        number,
        issueDate,
        taxEventDate: '2026-03-05',
        ledgerMonth,
      }).map((p) => p.code);
    expect(check('26BG001000123456R7')).toEqual([]);
    expect(check('BG/5800-4/123')).toEqual([]);
    expect(check('26BG 001')).toEqual(['BAD_NUMBER']);
    expect(check('1'.repeat(21))).toEqual(['BAD_NUMBER']);
    expect(check('1', '2026-04-01')).toEqual(['BAD_DATE']);
    expect(check('1', '2026-04-01', '2026-04-01')).toEqual([]);
  });
});

describe('a report of the sales without an invoice (ADR-0079)', () => {
  it('splits a turnover with VAT; base and tax add up to it', () => {
    expect(splitGross('110.00', '10')).toEqual({ net: '100.00', vat: '10.00' });
    expect(splitGross('0.03', '10')).toEqual({ net: '0.03', vat: '0.00' });
    expect(splitGross('100.00', '0')).toEqual({ net: '100.00', vat: '0.00' });
    for (const gross of ['0.01', '9.99', '1234.57', '99999.99']) {
      const s = splitGross(gross, '7');
      expect(new Decimal(s.net).plus(s.vat).toFixed(2)).toBe(gross);
      expect(new Decimal(lineVat(s.net, '7')).minus(s.vat).abs().lte('0.01')).toBe(true);
    }
  });
  it('posts to the chosen account, without a customer', () => {
    const ls = salesReportPostingLines([line('100.00', '10')], 'cash', settings);
    expect(ls.map((l) => [l.accountId, l.side, l.amount])).toEqual([
      ['cash', 'D', '110.00'],
      ['acc-10', 'C', '100.00'],
      ['out-vat', 'C', '10.00'],
    ]);
    expect(ls.filter((l) => l.withDocument).every((l) => l.withoutCounterparty)).toBe(true);
    expect(balance(ls)).toBe('0.00');
  });
  it('sums of receipts may differ from base × rate; no customer account is needed', () => {
    const s = { ...settings, customerAccountId: null };
    const problems = (vat: string) =>
      vatDocumentProblems('sale', [line('1000.00', '10', vat)], s, 'sales_report').map(
        (p) => p.code,
      );
    expect(problems('99.60')).toEqual([]);
    expect(problems('98.99')).toEqual(['VAT_MISMATCH']);
  });
  it('is drawn up by the last day of its month', () => {
    const check = (issueDate: string) =>
      settledDocumentProblems({
        kind: 'sales_report',
        number: '1',
        issueDate,
        taxEventDate: '2026-03-30',
        ledgerMonth: '2026-03-01',
      }).map((p) => p.code);
    expect(check('2026-03-31')).toEqual([]);
    expect(check('2026-04-01')).toEqual(['BAD_DATE']);
    expect(check('2026-03-29')).toEqual(['BAD_DATE']);
  });
  it('proposes the next number', () => {
    expect(nextReportNumber(null)).toBe('1');
    expect(nextReportNumber('9')).toBe('10');
    expect(nextReportNumber('0000000099')).toBe('0000000100');
    expect(nextReportNumber('ОБ1-009')).toBe('ОБ1-010');
    expect(nextReportNumber('каса')).toBe('1');
    expect(nextReportNumber('9'.repeat(20))).toBe('');
  });
  it('is offered only as a sale, the customs document only as a purchase', () => {
    expect(VAT_ENTRY_KINDS.sale).toContain('sales_report');
    expect(VAT_ENTRY_KINDS.sale).not.toContain('customs');
    expect(VAT_ENTRY_KINDS.purchase).toContain('customs');
    expect(VAT_ENTRY_KINDS.purchase).not.toContain('sales_report');
  });
});
