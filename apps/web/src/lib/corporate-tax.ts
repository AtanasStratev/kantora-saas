import type { CorporateTaxState } from '@kantora/db';
import type { ReportTable } from './export/table';

export const DIFFERENCE_LABEL = {
  permanent: 'постоянна разлика',
  temporary: 'временна разлика',
  other: 'друго',
} as const;

/**
 * The rows of the tax result, in the order of ЗКПО, чл. 22 (ADR-0039). The same list is the
 * screen and the export, so the two cannot differ.
 */
export function corporateTaxRows(st: CorporateTaxState): {
  rows: [string, string, string][];
  strong: number[];
} {
  const c = st.calc;
  const rows: [string, string, string][] = [];
  const strong: number[] = [];
  const push = (label: string, basis: string, amount: string, bold = false) => {
    if (bold) strong.push(rows.length);
    rows.push([label, basis, amount]);
  };
  push('Приходи (сметките, които се приключват)', '', st.revenue);
  push('Разходи без корпоративния данък', '', st.expense);
  push('Счетоводен финансов резултат', 'ЗКПО, чл. 22', st.accountingResult, true);
  if (!c) return { rows, strong };
  for (const dir of ['increase', 'decrease'] as const) {
    for (const l of st.lines.filter((x) => x.direction === dir)) {
      push(
        `${dir === 'increase' ? 'Увеличение' : 'Намаление'}: ${l.description || DIFFERENCE_LABEL[l.difference]}`,
        l.legalBasis,
        l.amount,
      );
    }
    push(
      dir === 'increase' ? 'Общо увеличения' : 'Общо намаления',
      'ЗКПО, чл. 23–24',
      dir === 'increase' ? c.increases : c.decreases,
      true,
    );
  }
  push('Данъчен финансов резултат преди приспадане на загуби', 'ЗКПО, чл. 22', c.beforeLoss, true);
  for (const d of c.lossDeducted) {
    push(`Приспадната данъчна загуба от ${d.year} г.`, 'ЗКПО, чл. 70–72', d.amount);
  }
  push('Данъчен финансов резултат', 'ЗКПО, чл. 18', c.taxResult, true);
  push(`Корпоративен данък (${st.params?.ratePercent ?? ''} %)`, 'ЗКПО, чл. 20', c.tax, true);
  if (c.newLoss !== '0.00') push('Данъчна загуба за пренасяне', 'ЗКПО, чл. 70', c.newLoss, true);
  return { rows, strong };
}

export function corporateTaxTable(st: CorporateTaxState, company: string): ReportTable {
  const { rows, strong } = corporateTaxRows(st);
  return {
    fileName: `danachen-rezultat-${st.year.year}`,
    sheetName: `Данъчен резултат ${st.year.year}`,
    title: `Данъчен финансов резултат за ${st.year.year} г. — ${company}`,
    subtitle: `в ${st.year.currency} · данни за годишната данъчна декларация по ЗКПО, чл. 92 · редовете са по членове на ЗКПО, не по номерата на образеца`,
    columns: [
      { header: 'Показател', kind: 'text', width: 52 },
      { header: 'Основание', kind: 'text', width: 20 },
      { header: 'Сума', kind: 'amount', width: 16 },
    ],
    rows,
    strong,
    note: st.live
      ? `Записан${st.live.number ? ` със статия № ${st.live.number}` : ' (без статия: данъкът е нула)'}.${st.live.stale ? ' Внимание: числата са се променили след записа.' : ''}`
      : 'Данъчният резултат не е записан.',
  };
}
