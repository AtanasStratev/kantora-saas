import { describe, expect, it } from 'vitest';
import { LEGAL_PARAMETERS, toRecheck, yearCoverage, type ParameterVersion } from './legal-watch';

const all = (o: Partial<ParameterVersion> = {}): ParameterVersion[] =>
  Object.keys(LEGAL_PARAMETERS).map((key) => ({
    key,
    validFrom: '2026-01-01',
    validTo: LEGAL_PARAMETERS[key]?.renewal === 'yearly' ? '2026-12-31' : null,
    verifiedAt: '2026-12-01',
    ...o,
  }));
const without = (key: string) => all().filter((r) => r.key !== key);

describe('what a year still lacks (ADR-0076)', () => {
  it('a full year lacks nothing; the next one lacks everything set yearly', () => {
    expect(yearCoverage(all(), 2026)).toEqual({ year: 2026, missing: [], ending: [] });
    const next = yearCoverage(all(), 2027);
    expect(next.missing).toEqual(
      Object.keys(LEGAL_PARAMETERS).filter((k) => LEGAL_PARAMETERS[k]?.renewal === 'yearly'),
    );
    expect(next.missing).toContain('min_wage_monthly');
    expect(next.ending).toEqual([]);
  });

  it('two periods in a year are whole only when nothing is between them', () => {
    const v = (validFrom: string, validTo: string) => ({
      key: 'max_insurable_income',
      validFrom,
      validTo,
      verifiedAt: '2026-12-01',
    });
    const rest = without('max_insurable_income');
    const whole = [...rest, v('2026-08-01', '2026-12-31'), v('2026-01-01', '2026-07-31')];
    expect(yearCoverage(whole, 2026).missing).toEqual([]);
    const gap = [...rest, v('2026-08-02', '2026-12-31'), v('2026-01-01', '2026-07-31')];
    expect(yearCoverage(gap, 2026).missing).toEqual(['max_insurable_income']);
    const tail = [...rest, v('2026-01-01', '2026-07-31')];
    expect(yearCoverage(tail, 2026).missing).toEqual(['max_insurable_income']);
  });

  it('a rule with an end is named in its last year and after it, unless it continues', () => {
    const key = 'vat_reverse_charge_annex2_part2';
    const v = (validFrom: string, validTo: string | null) => ({
      key,
      validFrom,
      validTo,
      verifiedAt: '2026-12-01',
    });
    const until2026 = [...without(key), v('2014-01-01', '2026-12-31')];
    expect(yearCoverage(until2026, 2025).ending).toEqual([]);
    expect(yearCoverage(until2026, 2026).ending).toEqual([{ key, on: '2026-12-31' }]);
    expect(yearCoverage(until2026, 2027).ending).toEqual([{ key, on: '2026-12-31' }]);
    const extended = [...until2026, v('2027-01-01', '2030-12-31')];
    expect(yearCoverage(extended, 2026).ending).toEqual([]);
    expect(yearCoverage(extended, 2027).ending).toEqual([]);
  });

  it('asks for a new look after a year, only at lasting values in force', () => {
    expect(toRecheck(all(), '2027-12-01')).toEqual([]);
    const late = toRecheck(all(), '2027-12-02');
    expect(late).toContain('vat_rate_standard');
    expect(late).not.toContain('min_wage_monthly');
    expect(late).not.toContain('tax_asset_threshold_bgn');
    expect(toRecheck(all({ validFrom: '2028-01-01' }), '2027-12-02')).toEqual([]);
  });
});
