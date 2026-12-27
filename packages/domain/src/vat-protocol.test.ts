import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { saftVatTaxCode } from './saft-mapping';
import type { VatLine, VatSettings } from './vat';
import {
  FOREIGN_COUNTERPARTY_CODE,
  ledgerCounterpartyId,
  purchaseLedgerFields,
  salesLedgerFields,
  type VatTreatment,
} from './vat-ledger';
import { protocolDates, protocolPostingLines, protocolProblems } from './vat-protocol';

// The terms are those of legal_parameter (ЗДДС чл. 63, ал. 3 and чл. 117, ал. 3); the rate and
// the amounts are illustrative.
const TERMS = { issueDays: 15, chargeableDay: 15 };
const dates = (over: Partial<Parameters<typeof protocolDates>[0]> = {}) =>
  protocolDates(
    {
      basis: 'acquisition',
      taxEventDate: '2026-11-05',
      issueDate: '2026-11-20',
      supplierDocDate: null,
      supplierDocAdvance: false,
      isChange: false,
      ...over,
    },
    TERMS,
  );
const settings: VatSettings = {
  inputVatAccountId: 'in-vat',
  outputVatAccountId: 'out-vat',
  supplierAccountId: 'suppliers',
  customerAccountId: 'customers',
};
const line = (
  net: string,
  treatment: VatTreatment,
  vat: string,
  ratePercent = '20',
): VatLine & { treatment: VatTreatment } => ({
  accountId: `acc-${treatment}`,
  accountCode: 'x',
  description: 'Стока',
  net,
  rateKey: 'vat_rate_standard',
  ratePercent,
  vat,
  treatment,
});

describe('protocolDates: when the tax is chargeable and for which month', () => {
  it('goods from the EU: the 15th of the next month (чл. 63, ал. 3), also over the year end', () => {
    expect(dates({ issueDate: '2026-12-16' })).toEqual({
      chargeableDate: '2026-12-15',
      dueDate: '2026-12-30',
      late: false,
      early: false,
      chargeMonth: '2026-12-01',
    });
    expect(dates({ taxEventDate: '2026-12-31', issueDate: '2027-01-15' }).chargeableDate).toBe(
      '2027-01-15',
    );
  });
  it('the invoice date when it is earlier (ал. 4), but not for an advance payment (ал. 5)', () => {
    expect(dates({ supplierDocDate: '2026-11-07' }).chargeableDate).toBe('2026-11-07');
    expect(dates({ supplierDocDate: '2026-12-20' }).chargeableDate).toBe('2026-12-15');
    expect(dates({ supplierDocDate: '2026-11-07', supplierDocAdvance: true }).chargeableDate).toBe(
      '2026-12-15',
    );
  });
  it('is too early before the tax is chargeable (чл. 86, ал. 1)', () => {
    expect(dates().early).toBe(true);
    expect(dates({ supplierDocDate: '2026-11-20' }).early).toBe(false);
  });
  it('services and чл. 163а: the tax event itself', () => {
    expect(dates({ basis: 'foreign_supplier' }).chargeableDate).toBe('2026-11-05');
    expect(dates({ basis: 'annex2_part1' }).chargeableDate).toBe('2026-11-05');
    expect(dates({ isChange: true }).chargeableDate).toBe('2026-11-05');
  });
  it('the 15th day is still in time; the next day is late and goes to the month of the tax', () => {
    const s = { basis: 'foreign_supplier' as const, taxEventDate: '2026-10-25' };
    expect(dates({ ...s, issueDate: '2026-11-09' })).toMatchObject({
      dueDate: '2026-11-09',
      late: false,
      chargeMonth: '2026-11-01',
    });
    expect(dates({ ...s, issueDate: '2026-11-10' })).toMatchObject({
      late: true,
      chargeMonth: '2026-10-01',
    });
  });
});

describe('protocolPostingLines', () => {
  const lines = [line('100.00', 'full_credit', '20.00'), line('50.00', 'no_credit', '10.00')];
  const sum = (ls: { side: string; amount: string }[], side: string) =>
    ls
      .filter((l) => l.side === side)
      .reduce((s, l) => s.plus(l.amount), new Decimal(0))
      .toFixed(2);

  it('the supplier is owed the net; the VAT is charged and deducted, or is a cost', () => {
    const { supply, charge } = protocolPostingLines(false, lines, settings);
    expect(supply.at(-1)).toMatchObject({ accountId: 'suppliers', side: 'C', amount: '150.00' });
    expect([sum(supply, 'D'), sum(supply, 'C')]).toEqual(['150.00', '150.00']);
    expect(charge.map((l) => [l.accountId, l.side, l.amount])).toEqual([
      ['in-vat', 'D', '20.00'],
      ['acc-no_credit', 'D', '10.00'],
      ['out-vat', 'C', '30.00'],
    ]);
  });
  it('a decrease swaps the sides; no tax, no second entry', () => {
    const { supply, charge } = protocolPostingLines(true, lines, settings);
    expect(supply.at(-1)).toMatchObject({ accountId: 'suppliers', side: 'D' });
    expect(charge.at(-1)).toMatchObject({ accountId: 'out-vat', side: 'D', amount: '30.00' });
    expect(
      protocolPostingLines(false, [line('100.00', 'no_credit', '0', '0')], settings).charge,
    ).toEqual([]);
  });
  it('the tax is the computed one, to the cent; an exempt acquisition has none', () => {
    const codes = (...a: Parameters<typeof protocolProblems>) =>
      protocolProblems(...a).map((p) => p.code);
    expect(codes('acquisition', lines, settings)).toEqual([]);
    expect(codes('acquisition', [line('100.00', 'full_credit', '20.01')], settings)).toEqual([
      'VAT_MISMATCH',
    ]);
    expect(codes('acquisition_exempt', lines, settings)).toEqual(['EXEMPT', 'EXEMPT']);
    expect(codes('acquisition', [], { ...settings, outputVatAccountId: null })).toEqual([
      'NO_LINES',
      'NO_SETTING',
    ]);
  });
});

describe('the ledgers', () => {
  const l = [{ treatment: 'full_credit' as const, net: '100.00', vat: '20.00' }];
  it('sales: ВОП in 02-12, чл. 82 and чл. 163а in 02-26, the tax in 02-22, all in the sums', () => {
    const f = salesLedgerFields('protocol', l, 'acquisition');
    expect([f['02-12'], f['02-26'], f['02-22'], f['02-10'], f['02-20'], f['02-21']]).toEqual([
      '100.00',
      '0.00',
      '20.00',
      '100.00',
      '20.00',
      '0.00',
    ]);
    expect(salesLedgerFields('protocol', l, 'annex2_part1')['02-26']).toBe('100.00');
    const e = salesLedgerFields(
      'protocol',
      [{ treatment: 'no_credit', net: '100.00', vat: '0' }],
      'acquisition_exempt',
    );
    expect([e['02-19'], e['02-10']]).toEqual(['100.00', '0.00']);
  });
  it('a decrease and an annulment are negative; annulled in its own month is zero, not −0', () => {
    expect(purchaseLedgerFields('protocol_decrease', l)['03-31']).toBe('-100.00');
    expect(purchaseLedgerFields('protocol', l, -1)['03-41']).toBe('-20.00');
    expect(new Set(Object.values(salesLedgerFields('protocol', l, 'acquisition', 0)))).toEqual(
      new Set(['0.00']),
    );
  });
  it('identifies the counterparty: EU or BG VAT number, ЕИК, or the code for foreign persons', () => {
    const id = (vatNumber: string | null, eik: string | null, country: string) =>
      ledgerCounterpartyId({ vatNumber, eik, country });
    expect(id('DE999999999', null, 'DE')).toBe('DE999999999');
    expect(id('BG999900031', '999900031', 'BG')).toBe('BG999900031');
    expect(id(null, '999900031', 'BG')).toBe('999900031');
    expect(id('US123456', null, 'US')).toBe(FOREIGN_COUNTERPARTY_CODE);
    expect(id(null, null, 'US')).toBe(FOREIGN_COUNTERPARTY_CODE);
    expect(id(null, null, 'BG')).toBe('');
  });
});

describe('SAF-T tax code of a protocol', () => {
  const code = (
    book: 'sale' | 'purchase',
    basis: Parameters<typeof saftVatTaxCode>[0]['basis'],
    rateKey = 'vat_rate_standard',
  ) => saftVatTaxCode({ book, basis, rateKey, treatment: 'full_credit' });
  it('by its ground in the sales, by the credit in the purchases', () => {
    expect(code('sale', 'acquisition')).toBe('100212');
    expect(code('sale', 'acquisition', 'vat_rate_reduced_9')).toBe('100220');
    expect(code('sale', 'foreign_supplier')).toBe('100226');
    expect(code('sale', 'annex2_part1')).toBe('100227');
    expect(code('purchase', 'acquisition')).toBe('100331');
  });
});
