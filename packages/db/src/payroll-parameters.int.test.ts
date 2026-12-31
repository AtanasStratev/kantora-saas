/**
 * The 2026 payroll parameters in the DATABASE (migration 20261224110000, ADR-0045): every
 * month of 2026 has all of them; the values match the texts in docs/legal/payroll/; the
 * calendar equals the Labour Code rules plus the one-off day; a year is refused until its
 * budget is in. Since 2026-12-30 also 2027 (migration 20261231100000, ADR-0076).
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

  it('2028 is refused until its budget and calendar are entered', async () => {
    const r = await payrollParametersOn(app, '2028-01-01');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.missing).toEqual(
        expect.arrayContaining([
          'min_wage_monthly',
          'min_wage_hourly',
          'max_insurable_income',
          'min_insurable_income_table',
          'health_contribution_rate',
          'non_working_days',
        ]),
      );
    }
  });
});

describe('payroll parameters 2027 (ADR-0076)', () => {
  it('one period for the whole year, as in ЗБДОО 2027, ПМС № 235/2026 and ЗБНЗОК 2027', async () => {
    for (let m = 1; m <= 12; m++) {
      const p = await get(`2027-${String(m).padStart(2, '0')}-01`);
      expect(p.minWageMonthly).toBe('660');
      expect(p.minWageHourly).toBe('3.98');
      expect(p.maxInsurableIncome).toBe('2400');
      expect(p.minSelfInsured).toBe('660');
      expect(p.guaranteedClaimsRate).toBe('0');
      expect(p.health).toEqual({ employer: '4.8', employee: '3.2' });
    }
    expect((await get('2026-12-31')).minWageMonthly).toBe('620.2');
    expect((await get('2027-12-31')).maxInsurableIncome).toBe('2400');
  });

  it('the tables, checked against the page of Държавен вестник', async () => {
    const p = await get('2027-01-15');
    const dec = await get('2026-12-15');
    expect(p.minIncome.rows).toHaveLength(86);
    // The same activities under the same numbers: the row in the company settings stays right.
    const plain = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^а-яa-z0-9]/g, '')
        .slice(0, 20);
    expect(p.minIncome.rows.map((r) => [r.n, plain(r.label)])).toEqual(
      dec.minIncome.rows.map((r) => [r.n, plain(r.label)]),
    );
    // Row 1: 996,00 879,00 820,00 762,00 660,00 660,00 703,00 703,00 660,00.
    expect(p.minIncome.rows[0]?.amounts).toEqual([
      '996.00',
      '879.00',
      '820.00',
      '762.00',
      '660.00',
      '660.00',
      '703.00',
      '703.00',
      '660.00',
    ]);
    expect(minInsurableIncome(p.minIncome, 84, 1)).toBe('1020.00');
    expect(minInsurableIncome(p.minIncome, 84, 2)).toBeNull();
    expect(minInsurableIncome(p.minIncome, 86, 2)).toBe('879.00');
    // No minimum is below the minimum wage.
    for (const r of p.minIncome.rows)
      for (const a of r.amounts) if (a) expect(new Decimal(a).gte(660)).toBe(true);
    expect(p.workAccident.rows).toHaveLength(87);
    // КСО, чл. 6, ал. 1, т. 7: from 0,4 to 1,1.
    for (const r of p.workAccident.rows)
      expect(new Decimal(r.rate).gte('0.4') && new Decimal(r.rate).lte('1.1')).toBe(true);
    expect(workAccidentRate(p.workAccident, '28')).toBe('1.1');
    expect(workAccidentRate(p.workAccident, '06')).toBe('0.4');
    expect(workAccidentRate(p.workAccident, '69')).toBe('0.4');
  });

  it('the calendar is the Labour Code rules, without a one-off day', async () => {
    const p = await get('2027-05-01');
    expect(p.nonWorkingDays.map((d) => d.date)).toEqual(
      laborCodeNonWorkingDays(2027).map((d) => d.date),
    );
  });
});
