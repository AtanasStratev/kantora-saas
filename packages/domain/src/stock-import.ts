/**
 * Warehouse import from Excel (phase 8 step 4, ADR-0056): sheets "Складове", "Артикули"
 * and "Начални наличности". Pure parsing; the checks that need the database (accounts,
 * NRA codes, existing codes, the valuation) are in packages/db.
 */
import { parseAmount } from './input-format';
import { cellMoney, type ImportCell, type ImportIssue, type ImportSheet } from './import';

export const STOCK_IMPORT = {
  warehouses: {
    sheet: 'Складове',
    columns: ['Код', 'Наименование'],
    required: ['Код', 'Наименование'],
  },
  items: {
    sheet: 'Артикули',
    columns: ['Код', 'Наименование', 'Вид запас', 'Мярка', 'Код по КН', 'Група', 'Сметка'],
    required: ['Код', 'Наименование', 'Вид запас', 'Мярка', 'Сметка'],
  },
  opening: {
    sheet: 'Начални наличности',
    columns: ['Склад', 'Артикул', 'Количество', 'Стойност'],
    required: ['Склад', 'Артикул', 'Количество', 'Стойност'],
  },
} as const;

export type ImportedWarehouse = { row: number; code: string; name: string };
export type ImportedItem = {
  row: number;
  code: string;
  name: string;
  /** NRA code (10–50) or the name of the inventory type, resolved in packages/db. */
  inventoryType: string;
  uomCode: string;
  commodityCode: string;
  productGroup: string | null;
  account: string;
};
export type ImportedOpening = {
  row: number;
  warehouse: string;
  item: string;
  quantity: string;
  value: string;
};
export type ParsedStockImport = {
  warehouses: ImportedWarehouse[];
  items: ImportedItem[];
  opening: ImportedOpening[];
  issues: ImportIssue[];
};

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const text = (c: ImportCell | undefined) => (c ? c.value.trim() : '');

type Kind = keyof typeof STOCK_IMPORT;

function rowsOf<K extends Kind>(
  sheets: readonly ImportSheet[],
  kind: K,
  out: ParsedStockImport,
): {
  row: number;
  at: (c: (typeof STOCK_IMPORT)[K]['columns'][number]) => ImportCell | undefined;
  sheet: string;
}[] {
  const t = STOCK_IMPORT[kind];
  const sh = sheets.find((s) => norm(s.name) === norm(t.sheet));
  if (!sh) return [];
  const headerIdx = sh.rows.findIndex((r) => r.some((c) => text(c) !== ''));
  if (headerIdx < 0) return [];
  const header = (sh.rows[headerIdx] ?? []).map((c) => norm(text(c)));
  const col = new Map<string, number>();
  for (const name of t.columns) {
    const i = header.indexOf(norm(name));
    if (i >= 0) col.set(name, i);
  }
  const missing = t.required.filter((n) => !col.has(n));
  if (missing.length) {
    out.issues.push({
      sheet: sh.name,
      row: headerIdx + 1,
      message: `Липсват колони: ${missing.join(', ')}.`,
    });
    return [];
  }
  const res = [];
  for (let i = headerIdx + 1; i < sh.rows.length; i++) {
    const r = sh.rows[i] ?? [];
    if (!r.some((c) => text(c) !== '')) continue;
    const errorCell = r.find((c) => c?.type === 'error');
    if (errorCell) {
      out.issues.push({
        sheet: sh.name,
        row: i + 1,
        message: `Клетка с грешка от Excel (${errorCell.value}).`,
      });
      continue;
    }
    res.push({
      row: i + 1,
      sheet: sh.name,
      at: (name: string) => {
        const k = col.get(name);
        return k === undefined ? undefined : r[k];
      },
    });
  }
  return res;
}

/** A code typed as a number in Excel ("304" → "304", not "304.0"). */
const code = (c: ImportCell | undefined) => {
  const v = text(c);
  return c?.type === 'number' && /^\d+\.0+$/.test(v) ? v.replace(/\.0+$/, '') : v;
};

export function parseStockWorkbook(sheets: readonly ImportSheet[]): ParsedStockImport {
  const out: ParsedStockImport = { warehouses: [], items: [], opening: [], issues: [] };
  const fail = (sheet: string, row: number, problems: string[]) =>
    out.issues.push({
      sheet,
      row,
      message: `${problems.join('; ')}.`.replace(/^./, (ch) => ch.toUpperCase()),
    });

  const seenWh = new Map<string, number>();
  for (const { row, at, sheet } of rowsOf(sheets, 'warehouses', out)) {
    const p: string[] = [];
    const c = code(at('Код'));
    const name = text(at('Наименование'));
    if (!c) p.push('липсва „Код“');
    else if (c.length > 35) p.push('кодът на склада е до 35 знака');
    if (!name) p.push('липсва „Наименование“');
    else if (name.length > 100) p.push('наименованието е до 100 знака');
    const first = seenWh.get(c);
    if (c && first !== undefined) p.push(`кодът „${c}“ се повтаря (първо на ред ${first})`);
    else if (c) seenWh.set(c, row);
    if (p.length) fail(sheet, row, p);
    else out.warehouses.push({ row, code: c, name });
  }

  const seenIt = new Map<string, number>();
  for (const { row, at, sheet } of rowsOf(sheets, 'items', out)) {
    const p: string[] = [];
    const c = code(at('Код'));
    const name = text(at('Наименование'));
    const inventoryType = code(at('Вид запас'));
    const uomCode = text(at('Мярка')).toUpperCase();
    let commodityCode = code(at('Код по КН')).replace(/\s/g, '') || '0';
    // Excel drops leading zeros of a CN code typed as a number.
    if (/^\d{7}$/.test(commodityCode)) commodityCode = `0${commodityCode}`;
    const account = code(at('Сметка'));
    if (!c) p.push('липсва „Код“');
    else if (c.length > 70) p.push('кодът на артикула е до 70 знака');
    if (!name) p.push('липсва „Наименование“');
    else if (name.length > 256) p.push('наименованието е до 256 знака');
    if (!inventoryType) p.push('липсва „Вид запас“');
    if (!uomCode) p.push('липсва „Мярка“');
    else if (uomCode.length > 9) p.push('мярката е код на НАП до 9 знака');
    if (!/^(\d{8}|0)$/.test(commodityCode)) p.push('кодът по КН е 8 цифри или 0');
    if (!account) p.push('липсва „Сметка“');
    const group = text(at('Група'));
    if (group.length > 70) p.push('групата е до 70 знака');
    const first = seenIt.get(c);
    if (c && first !== undefined) p.push(`кодът „${c}“ се повтаря (първо на ред ${first})`);
    else if (c) seenIt.set(c, row);
    if (p.length) fail(sheet, row, p);
    else
      out.items.push({
        row,
        code: c,
        name,
        inventoryType,
        uomCode,
        commodityCode,
        productGroup: group || null,
        account,
      });
  }

  for (const { row, at, sheet } of rowsOf(sheets, 'opening', out)) {
    const p: string[] = [];
    const warehouse = code(at('Склад'));
    const item = code(at('Артикул'));
    if (!warehouse) p.push('липсва „Склад“');
    if (!item) p.push('липсва „Артикул“');
    const qText = text(at('Количество'));
    const q = parseAmount(qText, 6);
    if (!qText) p.push('липсва „Количество“');
    else if (!q.ok) p.push(`Количество: ${q.error}`);
    else if (q.value.startsWith('-') || /^0(\.0+)?$/.test(q.value))
      p.push('количеството е положително');
    const v = cellMoney(at('Стойност'));
    if (!v.ok) p.push(`Стойност: ${v.error}`);
    else if (v.value === null) p.push('липсва „Стойност“');
    else if (v.value.startsWith('-')) p.push('стойността не е отрицателна');
    if (p.length || !q.ok || !v.ok || v.value === null) fail(sheet, row, p);
    else out.opening.push({ row, warehouse, item, quantity: q.value, value: v.value });
  }

  if (!out.warehouses.length && !out.items.length && !out.opening.length && !out.issues.length) {
    out.issues.push({
      sheet: STOCK_IMPORT.items.sheet,
      row: 0,
      message: `Във файла няма данни на листовете „${STOCK_IMPORT.warehouses.sheet}“, „${STOCK_IMPORT.items.sheet}“ и „${STOCK_IMPORT.opening.sheet}“.`,
    });
  }
  return out;
}
