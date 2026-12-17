/**
 * The "Активи" sheet: assets taken over from another program with the depreciation it
 * had charged up to a date (Phase 5 step 8, ADR-0036). Pure parsing; the checks that need
 * the database (groups, thresholds, norms, inventory numbers) are in packages/db.
 */
import { cellDate, cellMoney, type ImportCell, type ImportIssue, type ImportSheet } from './import';
import { parseAmount } from './input-format';
import { TAX_CATEGORIES, type TaxCategory } from './fixed-assets';

export const ASSET_IMPORT_SHEET = 'Активи';
export const ASSET_IMPORT_COLUMNS = [
  'Инв. №',
  'Наименование',
  'Група',
  'Дата на придобиване',
  'В употреба от',
  'Отчетна стойност',
  'Остатъчна стойност',
  'Полезен живот, месеци',
  'Данъчна категория',
  'Данъчна норма, %',
  'Документ',
  'Натрупана амортизация',
  'Натрупана данъчна амортизация',
] as const;
const REQUIRED = [
  'Инв. №',
  'Наименование',
  'Група',
  'Дата на придобиване',
  'Отчетна стойност',
] as const;

export type ImportedAsset = {
  row: number;
  inventoryNo: string;
  name: string;
  group: string;
  acquisitionDate: string;
  putInUseDate: string | null;
  cost: string;
  residualValue: string;
  /** Null: the group's. */
  usefulLifeMonths: number | null;
  /** 'group': the group's category; null: not a tax depreciable asset. */
  taxCategory: TaxCategory | null | 'group';
  taxRate: string | null;
  document: string | null;
  accumulated: string | null;
  taxAccumulated: string | null;
};

export type ParsedAssetImport = { assets: ImportedAsset[]; issues: ImportIssue[] };

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const text = (c: ImportCell | undefined) => (c ? c.value.trim() : '');
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

/** "4", "IV" → 4; "без", "не", "0" → null; empty → the group's; else undefined. */
function category(v: string): TaxCategory | null | 'group' | undefined {
  const s = v.trim().toUpperCase();
  if (s === '') return 'group';
  if (['БЕЗ', 'НЕ', '0', '-'].includes(s)) return null;
  const n = /^\d+$/.test(s) ? Number(s) : ROMAN.indexOf(s) + 1;
  return (TAX_CATEGORIES as readonly number[]).includes(n) ? (n as TaxCategory) : undefined;
}

export function parseAssetWorkbook(
  sheets: readonly ImportSheet[],
  opts: { date1904?: boolean } = {},
): ParsedAssetImport {
  const out: ParsedAssetImport = { assets: [], issues: [] };
  const sh = sheets.find((s) => norm(s.name) === norm(ASSET_IMPORT_SHEET));
  if (!sh) {
    out.issues.push({
      sheet: ASSET_IMPORT_SHEET,
      row: 0,
      message: `Във файла няма лист „${ASSET_IMPORT_SHEET}“.`,
    });
    return out;
  }
  const issue = (row: number, message: string) => out.issues.push({ sheet: sh.name, row, message });
  const headerIdx = sh.rows.findIndex((r) => r.some((c) => text(c) !== ''));
  if (headerIdx < 0) {
    issue(0, 'Листът е празен.');
    return out;
  }
  const header = (sh.rows[headerIdx] ?? []).map((c) => norm(text(c)));
  const col = new Map<string, number>();
  for (const name of ASSET_IMPORT_COLUMNS) {
    const i = header.indexOf(norm(name));
    if (i >= 0) col.set(name, i);
  }
  const missing = REQUIRED.filter((n) => !col.has(n));
  if (missing.length) {
    issue(headerIdx + 1, `Липсват колони: ${missing.join(', ')}.`);
    return out;
  }
  const date1904 = opts.date1904 ?? false;
  const seen = new Map<string, number>();

  for (let i = headerIdx + 1; i < sh.rows.length; i++) {
    const r = sh.rows[i] ?? [];
    if (!r.some((c) => text(c) !== '')) continue;
    const row = i + 1;
    const at = (name: (typeof ASSET_IMPORT_COLUMNS)[number]) => {
      const k = col.get(name);
      return k === undefined ? undefined : r[k];
    };
    const errorCell = r.find((c) => c?.type === 'error');
    if (errorCell) {
      issue(row, `Клетка с грешка от Excel (${errorCell.value}).`);
      continue;
    }
    const problems: string[] = [];
    const need = (name: string, v: string) => {
      if (v === '') problems.push(`липсва „${name}“`);
      return v;
    };
    const inventoryNo = need('Инв. №', text(at('Инв. №')));
    const name = need('Наименование', text(at('Наименование')));
    const group = need('Група', text(at('Група')));
    const dateOf = (n: 'Дата на придобиване' | 'В употреба от') => {
      const d = cellDate(at(n), date1904);
      if (!d.ok) problems.push(`${n}: ${d.error}`);
      return d.ok ? d.value : null;
    };
    const acquisitionDate = dateOf('Дата на придобиване');
    if (acquisitionDate === null && text(at('Дата на придобиване')) === '') {
      problems.push('липсва „Дата на придобиване“');
    }
    const putInUseDate = dateOf('В употреба от');
    const moneyOf = (
      n:
        | 'Отчетна стойност'
        | 'Остатъчна стойност'
        | 'Натрупана амортизация'
        | 'Натрупана данъчна амортизация',
    ) => {
      const m = cellMoney(at(n));
      if (!m.ok) problems.push(`${n}: ${m.error}`);
      else if (m.value !== null && m.value.startsWith('-')) problems.push(`${n}: отрицателна сума`);
      return m.ok ? m.value : null;
    };
    const cost = moneyOf('Отчетна стойност');
    if (cost === null && text(at('Отчетна стойност')) === '') {
      problems.push('липсва „Отчетна стойност“');
    }
    const residual = moneyOf('Остатъчна стойност');
    const accumulated = moneyOf('Натрупана амортизация');
    const taxAccumulated = moneyOf('Натрупана данъчна амортизация');
    const lifeText = text(at('Полезен живот, месеци'));
    let usefulLifeMonths: number | null = null;
    if (lifeText !== '') {
      const n = Number(lifeText);
      if (!Number.isInteger(n) || n < 1 || n > 1200) {
        problems.push('полезният живот е цяло число месеци между 1 и 1200');
      } else usefulLifeMonths = n;
    }
    const taxCategory = category(text(at('Данъчна категория')));
    if (taxCategory === undefined) {
      problems.push(
        'данъчната категория е от I до VII (или 1–7), „без“ или празно за тази на групата',
      );
    }
    const rateText = text(at('Данъчна норма, %'));
    let taxRate: string | null = null;
    if (rateText !== '') {
      const p = parseAmount(rateText, 4);
      if (!p.ok) problems.push(`Данъчна норма: ${p.error}`);
      else taxRate = p.value;
    }
    if (inventoryNo !== '') {
      const first = seen.get(inventoryNo);
      if (first !== undefined) {
        problems.push(`инвентарният номер „${inventoryNo}“ се повтаря (първо на ред ${first})`);
      } else seen.set(inventoryNo, row);
    }
    if (inventoryNo.length > 30) problems.push('инвентарният номер е до 30 знака');
    if (name.length > 200) problems.push('наименованието е до 200 знака');
    if (problems.length || acquisitionDate === null || cost === null || taxCategory === undefined) {
      issue(
        row,
        `${problems.join('; ')}.`.replace(/^./, (ch) => ch.toUpperCase()),
      );
      continue;
    }
    out.assets.push({
      row,
      inventoryNo,
      name,
      group,
      acquisitionDate,
      putInUseDate,
      cost,
      residualValue: residual ?? '0.00',
      usefulLifeMonths,
      taxCategory,
      taxRate,
      document: text(at('Документ')).slice(0, 200) || null,
      accumulated,
      taxAccumulated,
    });
  }
  if (out.assets.length === 0 && out.issues.length === 0) {
    issue(headerIdx + 1, 'На листа няма активи.');
  }
  return out;
}
