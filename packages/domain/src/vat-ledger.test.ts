import { describe, expect, it } from 'vitest';
import {
  defaultTreatment,
  purchaseLedgerFields,
  salesLedgerFields,
  treatmentRate,
  VAT_KIND_CODE,
} from './vat-ledger';

// Amounts are illustrative; the column codes and sums are those of ППЗДДС приложение № 12.
describe('salesLedgerFields', () => {
  it('puts each treatment in its column; 02-10 and 02-20 are the annex sums', () => {
    const f = salesLedgerFields('invoice', [
      { treatment: 'domestic_20', net: '100.00', vat: '20.00' },
      { treatment: 'domestic_9', net: '50.00', vat: '4.50' },
      { treatment: 'zero_icd', net: '30.00', vat: '0.00' },
      { treatment: 'exempt', net: '7.00', vat: '0.00' },
      { treatment: 'services_21_2', net: '11.00', vat: '0.00' },
    ]);
    expect([
      f['02-11'],
      f['02-21'],
      f['02-13'],
      f['02-24'],
      f['02-15'],
      f['02-19'],
      f['02-17'],
    ]).toEqual(['100.00', '20.00', '50.00', '4.50', '30.00', '7.00', '11.00']);
    // 02-10 = 11 + 12 + 13 + 14 + 15 + 16 + 26: the exempt (19) and the services (17) are not in it.
    expect(f['02-10']).toBe('180.00');
    expect(f['02-20']).toBe('24.50');
  });

  it('a credit note is recorded with negative values in every column', () => {
    const f = salesLedgerFields('credit_note', [
      { treatment: 'domestic_20', net: '10.00', vat: '2.00' },
    ]);
    expect([f['02-10'], f['02-11'], f['02-20'], f['02-21'], f['02-19']]).toEqual([
      '-10.00',
      '-10.00',
      '-2.00',
      '-2.00',
      '0.00',
    ]);
  });

  it('refuses a purchase treatment', () => {
    expect(() =>
      salesLedgerFields('invoice', [{ treatment: 'full_credit', net: '1', vat: '0' }]),
    ).toThrow();
  });
});

describe('purchaseLedgerFields', () => {
  it('full and partial credit split base and tax; without credit base and tax go together', () => {
    const f = purchaseLedgerFields('invoice', [
      { treatment: 'full_credit', net: '100.00', vat: '20.00' },
      { treatment: 'partial_credit', net: '40.00', vat: '8.00' },
      { treatment: 'no_credit', net: '10.00', vat: '2.00' },
      { treatment: 'triangular_purchase', net: '5.00', vat: '0.00' },
    ]);
    expect(f).toEqual({
      '03-30': '12.00',
      '03-31': '100.00',
      '03-41': '20.00',
      '03-32': '40.00',
      '03-42': '8.00',
      '03-43': '0.00',
      '03-44': '5.00',
    });
  });
});

describe('treatments', () => {
  it('rates by treatment, defaults, and the annex codes for the document kinds', () => {
    expect(treatmentRate('domestic_20')).toBe('vat_rate_standard');
    expect(treatmentRate('zero_icd')).toBe('vat_rate_zero');
    expect(treatmentRate('exempt')).toBeNull();
    expect(treatmentRate('full_credit')).toBe('any');
    expect(defaultTreatment('sale', 'vat_rate_reduced_9')).toBe('domestic_9');
    expect(defaultTreatment('purchase', 'vat_rate_standard')).toBe('full_credit');
    expect(VAT_KIND_CODE).toEqual({
      invoice: '01',
      debit_note: '02',
      credit_note: '03',
      protocol: '09',
      protocol_decrease: '09',
      customs: '07',
      sales_report: '81',
    });
  });
});
