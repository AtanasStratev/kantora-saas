import { describe, expect, it } from 'vitest';
import { reconcileVat, type ReconDocument } from './vat-reconciliation';

// Illustrative amounts.
const doc = (over: Partial<ReconDocument>): ReconDocument => ({
  number: '1',
  inLedger: true,
  entryInPeriod: true,
  ledgerMonth: '2026-03-01',
  ledgerVat: '20.00',
  accountVat: '20.00',
  noCreditVat: '0.00',
  ...over,
});

describe('reconcileVat', () => {
  it('agrees when every document is in the ledger and on the account in the same month', () => {
    const r = reconcileVat(
      '30.00',
      '30.00',
      [doc({}), doc({ number: '2', ledgerVat: '10.00', accountVat: '10.00' })],
      [],
    );
    expect(r).toMatchObject({ difference: '0.00', items: [], unexplained: '0.00' });
  });

  it('explains each difference by its document or entry, leaving nothing unexplained', () => {
    const r = reconcileVat(
      // ledger: doc 1 (20) + doc 3 (15) + doc 4 (0, no credit) = 35
      // account: doc 1 (20) + doc 2 (12) + doc 4 (8) + entry 7 (5) + entry 8 (−20) = 25
      '35.00',
      '25.00',
      [
        doc({}),
        doc({
          number: '2',
          inLedger: false,
          ledgerMonth: '2026-05-01',
          ledgerVat: '0',
          accountVat: '12.00',
        }),
        doc({ number: '3', entryInPeriod: false, ledgerVat: '15.00', accountVat: '0' }),
        doc({ number: '4', ledgerVat: '0.00', accountVat: '8.00', noCreditVat: '8.00' }),
      ],
      [
        {
          entryNumber: 7,
          date: '2026-03-31',
          description: 'Корекция',
          amount: '5.00',
          reversesDocument: null,
        },
        {
          entryNumber: 8,
          date: '2026-03-31',
          description: '',
          amount: '-20.00',
          reversesDocument: '1',
        },
      ],
    );
    expect(r.items.map((i) => [i.ref, i.amount])).toEqual([
      ['Документ № 2', '12.00'],
      ['Документ № 3', '-15.00'],
      ['Документ № 4', '8.00'],
      ['Статия № 7 „Корекция“', '5.00'],
      ['Статия № 8', '-20.00'],
    ]);
    expect(r.items[0]!.reason).toMatch(/05\.2026/);
    expect(r.items[2]!.reason).toMatch(/без право на данъчен кредит/);
    expect(r.items[4]!.reason).toMatch(/сторно на статията на документ № 1/);
    expect([r.difference, r.unexplained]).toEqual(['-10.00', '0.00']);
  });

  it('a turnover no document or entry accounts for stays unexplained', () => {
    expect(reconcileVat('20.00', '30.00', [doc({})], []).unexplained).toBe('10.00');
  });
});
