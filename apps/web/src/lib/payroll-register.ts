import 'server-only';
import { PAYROLL_STATUS_LABEL } from '@kantora/domain';
import type { PayrollRunDetail, PayrollSlip } from '@kantora/db';
import type { ReportTable } from './export/table';

/**
 * The payroll register and the pay slips as report tables (ADR-0049): the screen, Excel and
 * PDF show the same figures. The total row is the register's totals, i.e. the sums of the
 * slips (payrollTotals in @kantora/domain).
 */
const MONTHS = [
  'януари',
  'февруари',
  'март',
  'април',
  'май',
  'юни',
  'юли',
  'август',
  'септември',
  'октомври',
  'ноември',
  'декември',
];
export const monthName = (year: number, month: number) => `${MONTHS[month - 1] ?? ''} ${year} г.`;

const versionLabel = (r: PayrollRunDetail) =>
  `версия ${r.version} (${PAYROLL_STATUS_LABEL[r.status]})${r.reason ? `, ${r.reason}` : ''}`;

export function registerTable(r: PayrollRunDetail, company: string): ReportTable {
  return {
    fileName: `vedomost-${r.year}-${String(r.month).padStart(2, '0')}-v${r.version}`,
    sheetName: 'Ведомост',
    title: `Ведомост за заплати за ${monthName(r.year, r.month)}`,
    subtitle: `${company} · ${versionLabel(r)} · EUR`,
    columns: [
      { header: '№', kind: 'text', width: 4 },
      { header: 'Служител', kind: 'text', width: 26 },
      { header: 'Договор', kind: 'text', width: 18 },
      { header: 'Брутно', kind: 'amount', width: 12 },
      { header: 'Осиг. доход', kind: 'amount', width: 12 },
      { header: 'Осиг. служител', kind: 'amount', width: 12 },
      { header: 'Данък', kind: 'amount', width: 11 },
      { header: 'Нетно', kind: 'amount', width: 12 },
      { header: 'За получаване', kind: 'amount', width: 12 },
      { header: 'Осиг. работодател', kind: 'amount', width: 13 },
    ],
    rows: r.slips.map((s) => [
      String(s.position),
      s.employeeName,
      s.contractLabel,
      s.gross,
      s.insurableIncome,
      s.employeeContributions,
      s.tax,
      s.net,
      s.payable,
      s.employerContributions,
    ]),
    total: [
      '',
      'Общо',
      `${r.slips.length} ${r.slips.length === 1 ? 'фиш' : 'фиша'}`,
      r.totals.gross,
      r.totals.insurableIncome,
      r.totals.employeeContributions,
      r.totals.tax,
      r.totals.net,
      r.totals.payable,
      r.totals.employerContributions,
    ],
    note: 'Сборовете са сумите на фишовете. Осигуровките на работодателя не се удържат от служителите.',
  };
}

export function slipTable(r: PayrollRunDetail, s: PayrollSlip, company: string): ReportTable {
  return {
    fileName: `fish-${r.year}-${String(r.month).padStart(2, '0')}-v${r.version}-${s.position}`,
    sheetName: 'Фиш',
    title: `Фиш за ${monthName(r.year, r.month)}: ${s.employeeName}`,
    subtitle: `${company} · ${s.contractLabel} · ${versionLabel(r)} · EUR`,
    columns: [
      { header: 'Ред', kind: 'text', width: 40 },
      { header: 'Сума (€)', kind: 'amount', width: 11 },
      { header: 'Основание', kind: 'text', width: 49 },
    ],
    rows: s.lines.map((l) => [l.label, l.amount, l.basis]),
    strong: s.lines.flatMap((l, i) =>
      ['gross', 'net', 'payable', 'employee_total', 'employer_total'].includes(l.code) ? [i] : [],
    ),
    note: s.summary,
  };
}
