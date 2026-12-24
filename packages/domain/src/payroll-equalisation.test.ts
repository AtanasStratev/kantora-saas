import { describe, expect, it } from 'vitest';
import {
  calculateEqualisation,
  EMPTY_EQUALISATION_INPUT,
  EqualisationError,
  type EqualisationParams,
} from './payroll-equalisation';

// ЗДДФЛ, чл. 19, 22, 48 (docs/legal/payroll/ZDDFL-lex-bg-2026-12-18.txt)
const P: EqualisationParams = {
  incomeTaxRate: '10',
  voluntaryCapPercent: '10',
  donationGeneralPercent: '5',
  donationCulturePercent: '15',
  donationHealthFundPercent: '50',
  donationTotalPercent: '65',
};
const docs = { documentsOn: '2026-12-10', publicDebtsDeclared: true };
const amount = (r: { lines: { code: string; amount: string }[] }, code: string) =>
  r.lines.find((l) => l.code === code)?.amount;

describe('annual tax equalisation (ADR-0051)', () => {
  it('without reliefs: cents from the monthly rounding are settled', () => {
    // 12 months × 1724.40 base; the monthly tax 172.44 each = 2069.28 = 10 % exactly.
    const r = calculateEqualisation(
      2026,
      { base: '20692.80', tax: '2069.28' },
      EMPTY_EQUALISATION_INPUT,
      P,
    );
    expect([r.annualBase, r.annualTax, r.withheld, r.difference]).toEqual([
      '20692.80',
      '2069.28',
      '2069.28',
      '0.00',
    ]);
    const odd = calculateEqualisation(
      2026,
      { base: '1000.05', tax: '100.00' },
      EMPTY_EQUALISATION_INPUT,
      P,
    );
    // 10 % of 1000.05 = 100.005 → 100.01 (по третия знак)
    expect(odd.difference).toBe('0.01');
    expect(amount(odd, 'withhold')).toBe('0.01');
  });

  it('another employer’s income and reliefs within their limits', () => {
    const r = calculateEqualisation(
      2026,
      { base: '10000.00', tax: '1000.00' },
      {
        ...EMPTY_EQUALISATION_INPUT,
        ...docs,
        otherEmployerBase: '2000',
        otherEmployerTax: '200',
        voluntaryPension: '1500', // cap 10 % of 12 000 = 1200
        donationsGeneral: '300', // cap 5 % = 600
        retirementContributions: '100',
      },
      P,
    );
    expect(r.annualBase).toBe('12000.00');
    expect(amount(r, 'relief_pension')).toBe('1200.00');
    expect(r.reliefs).toBe('1600.00');
    expect(r.annualTax).toBe('1040.00');
    expect(r.withheld).toBe('1200.00');
    expect(r.difference).toBe('-160.00');
    expect(amount(r, 'refund')).toBe('160.00');
  });

  it('donations: the 65 % limit in total', () => {
    const r = calculateEqualisation(
      2026,
      { base: '1000.00', tax: '100.00' },
      { ...EMPTY_EQUALISATION_INPUT, ...docs, donationsHealthFund: '600', donationsCulture: '200' },
      P,
    );
    // 500 (50 %) + 150 (15 %) = 650 = 65 %: no cut
    expect(r.reliefs).toBe('650.00');
    const over = calculateEqualisation(
      2026,
      { base: '1000.00', tax: '100.00' },
      {
        ...EMPTY_EQUALISATION_INPUT,
        ...docs,
        donationsHealthFund: '600',
        donationsCulture: '200',
        donationsGeneral: '50',
      },
      P,
    );
    expect(over.reliefs).toBe('650.00');
    expect(amount(over, 'relief_donation_cap')).toBe('-50.00');
  });

  it('reliefs need the documents in time and the declaration', () => {
    const late = calculateEqualisation(
      2026,
      { base: '1000.00', tax: '100.00' },
      {
        ...EMPTY_EQUALISATION_INPUT,
        voluntaryPension: '50',
        documentsOn: '2027-01-05',
        publicDebtsDeclared: true,
      },
      P,
    );
    expect(late.reliefs).toBe('0.00');
    expect(late.notes[0]).toContain('30 ноември');
    const noDecl = calculateEqualisation(
      2026,
      { base: '1000.00', tax: '100.00' },
      {
        ...EMPTY_EQUALISATION_INPUT,
        voluntaryPension: '50',
        documentsOn: '2026-12-01',
        publicDebtsDeclared: false,
      },
      P,
    );
    expect(noDecl.notes[0]).toContain('т. 9');
  });

  it('fixed reliefs without their amount for the year are refused', () => {
    expect(() =>
      calculateEqualisation(
        2026,
        { base: '1000.00', tax: '100.00' },
        { ...EMPTY_EQUALISATION_INPUT, ...docs, children: 1 },
        P,
      ),
    ).toThrow(EqualisationError);
    const r = calculateEqualisation(
      2026,
      { base: '1000.00', tax: '100.00' },
      { ...EMPTY_EQUALISATION_INPUT, ...docs, children: 2 },
      { ...P, childRelief: { one: '400', two: '800', three: '1200' } },
    );
    expect(r.reliefs).toBe('800.00');
    // Reliefs over the base: up to the base, no negative tax.
    const all = calculateEqualisation(
      2026,
      { base: '500.00', tax: '50.00' },
      { ...EMPTY_EQUALISATION_INPUT, ...docs, children: 3 },
      { ...P, childRelief: { one: '400', two: '800', three: '1200' } },
    );
    expect([all.reliefs, all.annualTax, all.difference]).toEqual(['500.00', '0.00', '-50.00']);
  });
});

describe('advance child relief at the equalisation', () => {
  it('without the annual relief the tax on it is withheld; with it, nothing', () => {
    // 12 × 1724.40 = 20692.80; monthly relief 255.65 × 12 = 3067.80 → tax withheld 1762.50
    const own = { base: '20692.80', tax: '1762.50', advanceChildRelief: '3067.80' };
    const without = calculateEqualisation(2026, own, EMPTY_EQUALISATION_INPUT, P);
    expect(without.difference).toBe('306.78');
    expect(without.notes[0]).toContain('се удържа');
    const withIt = calculateEqualisation(
      2026,
      own,
      { ...EMPTY_EQUALISATION_INPUT, ...docs, children: 1 },
      { ...P, childRelief: { one: '3067.75', two: '6135.50', three: '9203.25' } },
    );
    // (20692.80 − 3067.75) × 10 % = 1762.505 → 1762.51; 0.01 from rounding the months
    expect(withIt.difference).toBe('0.01');
    expect(withIt.notes[0]).toContain('приложено');
  });
});
