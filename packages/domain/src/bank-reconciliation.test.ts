import { describe, expect, it } from 'vitest';
import { reconcileBank } from './bank-reconciliation';

// Illustrative amounts.
describe('reconcileBank', () => {
  it('books plus lines not yet posted equal the closing balance', () => {
    expect(reconcileBank({ ledger: '1000.00', unposted: '-300', closing: '700.00' })).toEqual({
      ledger: '1000.00',
      unposted: '-300.00',
      expected: '700.00',
      closing: '700.00',
      difference: '0.00',
      ok: true,
    });
  });
  it('shows the difference as closing − expected', () => {
    const r = reconcileBank({ ledger: '1000.00', unposted: '0', closing: '995.50' });
    expect([r.difference, r.ok]).toEqual(['-4.50', false]);
  });
  it('works with negative balances (overdraft)', () => {
    expect(reconcileBank({ ledger: '-50.10', unposted: '20.10', closing: '-30' }).ok).toBe(true);
  });
});
