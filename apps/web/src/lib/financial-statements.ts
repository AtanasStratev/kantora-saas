import type { FsState, FsStatement } from '@kantora/db';
import type { FsForm, FsUnit } from '@kantora/domain';
import type { ReportTable } from './export/table';

export const FORM_LABEL: Record<FsForm, string> = {
  full: 'Пълен',
  small: 'Съкратен (малко предприятие)',
  micro: 'Съкратен (микропредприятие)',
};

export const CATEGORY_LABEL = {
  micro: 'Микропредприятие',
  small: 'Малко предприятие',
  medium: 'Средно предприятие',
  large: 'Голямо предприятие',
} as const;

export const STATEMENT_LABEL: Record<FsStatement, string> = {
  balance: 'Счетоводен баланс',
  income: 'Отчет за приходите и разходите',
};

export function unitLabel(unit: FsUnit, currency: string): string {
  const cur = currency === 'EUR' ? 'евро' : 'лв.';
  return unit === 'thousands' ? `хил. ${cur}` : cur;
}

/** Code shown next to a line: the НСИ row code; derived rows of the abbreviated forms have none. */
export function nsiCode(code: string): string {
  return /^\d{5}$/.test(code) ? code : '';
}

/**
 * One statement as the export table (ADR-0040): the same rows as the screen, so the two
 * cannot differ.
 */
export function fsTable(st: FsState, statement: FsStatement, company: string): ReportTable {
  const rows = st[statement];
  const prev = st.previous;
  const tpl = st.templates?.[statement];
  const strong = rows.flatMap((r, i) => (r.kind !== 'item' ? [i] : []));
  return {
    fileName: `${st.set === 'ifrs' ? 'msfo-' : ''}${statement === 'balance' ? 'balans' : 'opr'}-${st.year.year}-${st.form}`,
    sheetName: `${statement === 'balance' ? 'Баланс' : 'ОПР'} ${st.year.year}`,
    title: `${tpl?.name ?? STATEMENT_LABEL[statement]} за ${st.year.year} г. — ${company}`,
    subtitle: [
      `${st.set === 'ifrs' ? 'МСФО' : FORM_LABEL[st.form]} · в ${unitLabel(st.unit, st.currency)}`,
      prev?.converted ? `${prev.year} г. е превалутирана от лева в евро по ЗВЕРБ, ред по ред` : '',
      tpl && st.set === 'nas' ? `Форма: ${tpl.name}, ГОД ${tpl.formYear} на НСИ` : '',
      tpl?.reviewNote ?? '',
    ]
      .filter(Boolean)
      .join(' · '),
    columns: [
      { header: 'Раздели, групи, статии', kind: 'text', width: 60 },
      { header: 'Код на реда', kind: 'text', width: 10 },
      { header: `${st.year.year} г.`, kind: 'amount', width: 16 },
      ...(prev ? [{ header: `${prev.year} г.`, kind: 'amount' as const, width: 16 }] : []),
    ],
    rows: rows.map((r) => [
      `${'  '.repeat(r.level)}${r.label}`,
      nsiCode(r.code),
      r.current,
      ...(prev ? [r.previous ?? ''] : []),
    ]),
    strong,
    note:
      st.checks.unmapped.length > 0 || st.checks.unequal.length > 0
        ? 'Внимание: има сметки без ред или неравенство. Отчетът не е готов.'
        : 'Всички сметки със салдо са на ред; активът е равен на пасива.',
  };
}

/**
 * The import template for the filed statements of the previous year (ADR-0043): both
 * statements of the full form on one sheet, with the line codes. The accountant types the
 * article amounts as filed; totals may be left empty (they are only compared).
 */
export function fsPriorTemplate(st: FsState, company: string): ReportTable {
  const year = st.year.year - 1;
  const rows = [...st.balance, ...st.income];
  return {
    fileName: `${st.set === 'ifrs' ? 'msfo-' : ''}gfo-${year}-obrazec`,
    sheetName: `ГФО ${year}`,
    title: `Подаден ГФО за ${year} г. — ${company}`,
    subtitle: [
      `Попълнете колоната „${year} г.“ със сумите на статиите от подадения отчет, в лева или в хиляди лева, както са подадени.`,
      'Редовете „сбор“ може да останат празни: те само се сравняват със сбора на статиите.',
    ].join(' '),
    columns: [
      { header: 'Статия', kind: 'text', width: 60 },
      { header: 'Код на реда', kind: 'text', width: 12 },
      { header: `${year} г.`, kind: 'amount', width: 16 },
    ],
    rows: rows
      .filter((r) => r.kind !== 'heading')
      .map((r) => [
        `${'  '.repeat(r.level)}${r.label}${r.kind === 'item' ? '' : ' (сбор)'}`,
        r.code,
        '',
      ]),
    strong: rows
      .filter((r) => r.kind !== 'heading')
      .flatMap((r, i) => (r.kind !== 'item' ? [i] : [])),
  };
}
