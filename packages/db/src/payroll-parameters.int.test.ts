/**
 * The 2026 payroll parameters in the DATABASE (migration 20261224110000, ADR-0045): every
 * month of 2026 has all of them; the values match the texts in docs/legal/payroll/; the
 * calendar equals the Labour Code rules plus the one-off day; 2027 is refused until its
 * budget is in.
 */
import Decimal from 'decimal.js';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { laborCodeNonWorkingDays, minInsurableIncome, workAccidentRate } from '@kantora/domain';
import { payrollParametersOn } from './payroll-parameters';

const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
afterAll(() => app.end());

const get = async (on: string) => {
  const r = await payrollParametersOn(app, on);
  if (!r.ok) throw new Error(`missing ${r.missing.join(', ')}`);
  return r.params;
};

describe('payroll parameters 2026 (ADR-0045)', () => {
  it('every month of 2026 has all parameters, with the change on 1 August', async () => {
    for (let m = 1; m <= 12; m++) {
      const p = await get(`2026-${String(m).padStart(2, '0')}-01`);
      expect(p.minWageMonthly).toBe('620.2');
      expect(p.maxInsurableIncome).toBe(m <= 7 ? '2111.64' : '2300');
    }
    expect((await get('2026-07-31')).maxInsurableIncome).toBe('2111.64');
    expect((await get('2026-08-01')).maxInsurableIncome).toBe('2300');
  });

  it('the contribution rates add up to the totals in the texts', async () => {
    const p = await get('2026-03-01');
    const total = (s: { employer: string; employee: string }) =>
      new Decimal(s.employer).plus(s.employee).toString();
    expect(total(p.social.pensionBornBefore1960)).toBe('19.8'); // 17,8 + 2 (КСО, чл. 6, ал. 1)
    expect(total(p.social.pensionBornAfter1959)).toBe('14.8'); // 12,8 + 2
    expect(total(p.social.illnessMaternity)).toBe('3.5');
    expect(total(p.social.unemployment)).toBe('1');
    expect(total(p.social.universalPensionFund)).toBe('5');
    expect(total(p.health)).toBe('8');
    // 60:40 (КСО, чл. 6, ал. 3, т. 7; ЗЗО, чл. 40, ал. 1, т. 1).
    expect(new Decimal(p.health.employer).div(p.health.employee).toString()).toBe('1.5');
    expect(p.incomeTaxRate).toBe('10');
    expect(p.civilContractExpenseRate).toBe('25');
    expect(p.guaranteedClaimsRate).toBe('0');
  });

  it('the budget tables, checked against the PDF', async () => {
    const jan = await get('2026-01-15');
    const aug = await get('2026-08-15');
    expect(jan.minIncome.rows).toHaveLength(86);
    expect(aug.minIncome.rows).toHaveLength(86);
    // Row 11 (08.12), August: 936,00 826,00 771,00 716,00 620,20 620,20 661,00 661,00 620,20.
    expect(aug.minIncome.rows[10]?.amounts).toEqual([
      '936.00',
      '826.00',
      '771.00',
      '716.00',
      '620.20',
      '620.20',
      '661.00',
      '661.00',
      '620.20',
    ]);
    expect(minInsurableIncome(jan.minIncome, 11, 1)).toBe('550.66');
    // Row 84, head of a hospital ward: managers only.
    expect(minInsurableIncome(aug.minIncome, 84, 1)).toBe('959.00');
    expect(minInsurableIncome(aug.minIncome, 84, 2)).toBeNull();
    // Row 86, religious organisations: specialists only.
    expect(minInsurableIncome(aug.minIncome, 86, 2)).toBe('826.00');
    expect(jan.workAccident.rows).toHaveLength(87);
    expect(workAccidentRate(jan.workAccident, '69')).toBe('0.4');
    expect(workAccidentRate(jan.workAccident, '82')).toBe('0.4');
    expect(workAccidentRate(aug.workAccident, '82')).toBe('0.5');
    expect(workAccidentRate(jan.workAccident, '02')).toBe('1.1');
  });

  it('the calendar is the Labour Code rules plus the one-off 2 January', async () => {
    const p = await get('2026-05-01');
    const fromRules = laborCodeNonWorkingDays(2026).map((d) => d.date);
    expect(p.nonWorkingDays.map((d) => d.date)).toEqual(
      [...fromRules, '2026-01-02'].sort((a, b) => a.localeCompare(b)),
    );
  });

  it('2027 is refused until its budget and calendar are entered', async () => {
    const r = await payrollParametersOn(app, '2027-01-01');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.missing).toEqual(
        expect.arrayContaining([
          'max_insurable_income',
          'min_insurable_income_table',
          'health_contribution_rate',
          'non_working_days',
        ]),
      );
      expect(r.missing).not.toContain('min_wage_monthly');
    }
  });
});
