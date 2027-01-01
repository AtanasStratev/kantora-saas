import { describe, expect, it } from 'vitest';
import {
  PayrollPosting,
  payrollPosting,
  PostingError,
  postingSides,
  rolesInUse,
} from './payroll-posting';
import type { PayrollSlipData } from './payroll-register';

const line = (code: string, amount: string) => ({ code, label: code, amount, basis: '' });
// 2000 for a full month (ADR-0046): 275.60 withheld, 378.40 employer, 172.44 tax.
const labor: PayrollSlipData = {
  kind: 'labor',
  employeeName: 'Анна Трудова',
  contractLabel: 'Трудов договор № 1',
  summary: '',
  gross: '2000.00',
  insurableIncome: '2000.00',
  employeeContributions: '275.60',
  employerContributions: '378.40',
  tax: '172.44',
  net: '1551.96',
  payable: '1551.96',
  lines: [
    line('base', '2000.00'),
    line('employee_doo', '167.60'),
    line('employee_upf', '44.00'),
    line('employee_health', '64.00'),
    line('employer_doo', '218.40'),
    line('employer_tzpb', '8.00'),
    line('employer_gvrs', '0.00'),
    line('employer_upf', '56.00'),
    line('employer_health', '96.00'),
  ],
};
// 1000 under a civil contract (ADR-0048): 89.85 withheld, 118.65 employer, 66.02 tax.
const civil: PayrollSlipData = {
  kind: 'civil',
  employeeName: 'Борис Граждански',
  contractLabel: 'ГД № 1',
  summary: '',
  gross: '1000.00',
  insurableIncome: '750.00',
  employeeContributions: '89.85',
  employerContributions: '118.65',
  tax: '66.02',
  net: '844.13',
  payable: '844.13',
  lines: [
    line('employee_pension', '49.35'),
    line('employee_upf', '16.50'),
    line('employee_health', '24.00'),
    line('employer_pension', '61.65'),
    line('employer_upf', '21.00'),
    line('employer_health', '36.00'),
  ],
};

describe('payroll posting (ADR-0050)', () => {
  it('sums by role; Dt = Кт', () => {
    const p = payrollPosting([labor, civil]);
    expect(p).toEqual({
      laborExpense: '2000.00',
      sickExpense: '0.00',
      civilExpense: '1000.00',
      contributionExpense: '497.05',
      personnelPayable: '1551.96',
      civilPayable: '844.13',
      // 167.60 + 218.40 + 8.00 + 49.35 + 61.65
      dooPayable: '505.00',
      // 44 + 56 + 16.50 + 21
      upfPayable: '137.50',
      // 64 + 96 + 24 + 36
      healthPayable: '220.00',
      taxPayable: '238.46',
      advanceReceivable: '0.00',
      garnishmentPayable: '0.00',
      staffReceivable: '0.00',
      withheldPayable: '0.00',
    });
    const [d, c] = postingSides(p);
    expect(d.toFixed(2)).toBe('3497.05');
    expect(c.toFixed(2)).toBe('3497.05');
    expect(rolesInUse(p)).not.toContain('sickExpense');
  });

  it('the employer’s sick pay is an expense of its own', () => {
    const p = payrollPosting([
      {
        ...labor,
        net: '1691.96',
        payable: '1691.96',
        lines: [...labor.lines, line('sick_employer1', '140.00')],
      },
    ]);
    expect(p.sickExpense).toBe('140.00');
    expect(p.personnelPayable).toBe('1691.96');
  });

  it('deductions leave what is due to the person and go to their own roles (ADR-0081)', () => {
    const slip = {
      ...labor,
      payable: '1001.96',
      lines: [
        ...labor.lines,
        line('deduction_advance1', '300.00'),
        line('deduction_garnishment2', '150.00'),
        line('deduction_staff3', '60.00'),
        line('deduction_third4', '40.00'),
      ],
    };
    const p = payrollPosting([slip]);
    expect(p).toMatchObject({
      personnelPayable: '1001.96',
      advanceReceivable: '300.00',
      garnishmentPayable: '150.00',
      staffReceivable: '60.00',
      withheldPayable: '40.00',
    });
    const [d, c] = postingSides(p);
    expect(d.equals(c)).toBe(true);
    expect(() => payrollPosting([{ ...slip, payable: '1551.96' }])).toThrow('Удръжките във фиша');
  });

  it('a register approved before the deductions existed still reads', () => {
    const { advanceReceivable, garnishmentPayable, staffReceivable, withheldPayable, ...old } =
      payrollPosting([labor]);
    expect([advanceReceivable, garnishmentPayable, staffReceivable, withheldPayable]).toEqual(
      Array(4).fill('0.00'),
    );
    expect(PayrollPosting.parse(old)).toEqual(payrollPosting([labor]));
  });

  it('a slip that does not add up is refused', () => {
    expect(() => payrollPosting([{ ...labor, net: '1551.95' }])).toThrow(PostingError);
    expect(() => payrollPosting([{ ...labor, employerContributions: '378.41' }])).toThrow(
      'не се равняват по фондове',
    );
  });
});
