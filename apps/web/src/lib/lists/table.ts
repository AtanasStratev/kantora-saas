import {
  applyList,
  isFiltered,
  listDescription,
  listText,
  listTotals,
  visibleColumns,
  type ListColumn,
  type ListDef,
  type ListQuery,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import type { ReportTable } from '../export/table';

export type ListSheet = { title: string; subtitle: string; fileName: string; sheetName: string };

const fileKind = <T>(c: ListColumn<T>): 'text' | 'amount' | 'quantity' =>
  c.text ? 'text' : c.kind === 'amount' ? 'amount' : c.kind === 'count' ? 'quantity' : 'text';

/** The file of a list: the same rows, order, columns and totals as on the screen, all pages. */
export function listFile<T>(
  def: ListDef<T>,
  rows: readonly T[],
  query: ListQuery,
  hidden: readonly string[],
  sheet: ListSheet,
): ReportTable {
  const columns = visibleColumns(def, hidden);
  const found = applyList(def, rows, query);
  const cells = found.map((r) =>
    columns.map((c) => {
      if (fileKind(c) === 'text') return listText(c, r);
      const v = c.value(r);
      if (!v) return '';
      return c.kind === 'amount' ? new Decimal(v).toFixed(2) : v;
    }),
  );
  const totals = columns.some((c) => c.total) ? listTotals(def, found) : [];
  // „Общо“ in the first column, what is summed in the first wide one.
  const wide = columns.findIndex((c, i) => i > 0 && fileKind(c) === 'text' && c.width >= 20);
  const totalRows = totals.map((t) =>
    columns.map((c, i) => {
      const sum = t.sums[c.key];
      if (sum !== undefined) return sum;
      if (i === 0) return wide < 0 && t.group ? `Общо ${t.group}` : 'Общо';
      return i === wide ? t.group : '';
    }),
  );
  const filters = isFiltered(query)
    ? ` · ${listDescription(def, query).join(', ')} · ${found.length} от ${rows.length} реда`
    : '';
  const only = totalRows.length === 1 ? totalRows[0] : undefined;
  return {
    ...sheet,
    subtitle: `${sheet.subtitle}${filters}`,
    columns: columns.map((c) => ({ header: c.header, kind: fileKind(c), width: c.width })),
    rows: only ? cells : [...cells, ...totalRows],
    ...(only ? { total: only } : { strong: totalRows.map((_, i) => cells.length + i) }),
  };
}
