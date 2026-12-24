import { describe, expect, it } from 'vitest';
import { PayrollSlipData, payrollTotals } from './payroll-register';

const slip = (over: Partial<PayrollSlipData>): PayrollSlipData => ({
  kind: 'labor',
  employeeName: 'Петя Отпускова',
  contractLabel: 'ТД № 1',
  summary: '',
  gross: '2000.00',
  insurableIncome: '2000.00',
  employeeContributions: '275.60',
  employerContributions: '378.40',
  tax: '172.44',
  net: '1551.96',
  payable: '1551.96',
  lines: [],
  ...over,
});

describe('payroll register totals (ADR-0049)', () => {
  it('the totals are the sums of the slips, to the cent', () => {
    const t = payrollTotals([
      slip({}),
      slip({
        kind: 'civil',
        gross: '1000.00',
        insurableIncome: '750.00',
        employeeContributions: '89.85',
        employerContributions: '118.65',
        tax: '66.02',
        net: '844.13',
        payable: '844.13',
      }),
    ]);
    expect(t).toEqual({
      gross: '3000.00',
      insurableIncome: '2750.00',
      employeeContributions: '365.45',
      employerContributions: '497.05',
      tax: '238.46',
      net: '2396.09',
      payable: '2396.09',
    });
    expect(payrollTotals([]).gross).toBe('0.00');
  });

  it('the slip data are checked', () => {
    expect(PayrollSlipData.safeParse(slip({})).success).toBe(true);
    expect(PayrollSlipData.safeParse({ ...slip({}), gross: '12.5' }).success).toBe(false);
  });
});
