import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { assertTable, contentDisposition, type ReportTable } from './table';
import { colName, toXlsx, xmlText } from './xlsx';

const table: ReportTable = {
  fileName: 'oborotna-vedomost-2025-12',
  sheetName: 'Оборотна ведомост',
  title: 'Оборотна ведомост — „Алфа & Бета“ <ООД>',
  subtitle: 'дек 2025 · в BGN',
  columns: [
    { header: 'Сметка', kind: 'text', width: 10 },
    { header: 'Наименование', kind: 'text', width: 30 },
    { header: 'Дебит', group: 'Обороти', kind: 'amount', width: 14 },
    { header: 'Кредит', group: 'Обороти', kind: 'amount', width: 14 },
  ],
  rows: [
    ['401', 'Доставчици', '', '1234567890123.45'],
    ['601', 'Разходи за материали', '1234567890123.45', ''],
  ],
  total: ['Общо', '', '1234567890123.45', '1234567890123.45'],
  note: 'Равнява се.',
};

describe('xlsx writer', async () => {
  const files = unzipSync(await toXlsx(table));
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml'] ?? new Uint8Array());

  it('has the parts Excel requires', () => {
    expect(Object.keys(files).sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
    ]);
    expect(strFromU8(files['xl/workbook.xml'] ?? new Uint8Array())).toContain(
      'name="Оборотна ведомост"',
    );
  });

  it('writes amounts as the exact decimal text, in numeric cells with a money format', () => {
    // 15 significant digits: a JS number would already round here.
    expect(sheet).toContain('<c r="D6" s="1"><v>1234567890123.45</v></c>');
    expect(sheet).toContain('<c r="C8" s="3"><v>1234567890123.45</v></c>');
    expect(sheet).not.toMatch(/<v>[^<]*e[+-]/i);
  });

  it('escapes text and merges the group header', () => {
    expect(sheet).toContain('„Алфа &amp; Бета“ &lt;ООД&gt;');
    expect(sheet).toContain('<mergeCell ref="C4:D4"/>');
    expect(sheet).toContain('ySplit="5"');
  });

  it('refuses a malformed amount instead of writing a wrong figure', async () => {
    await expect(toXlsx({ ...table, rows: [['1', 'x', '1 234,50', '']] })).rejects.toThrow(
      /not a decimal amount/,
    );
    expect(() => assertTable({ ...table, rows: [['1', 'x']] })).toThrow(/2 cells, expected 4/);
  });

  it('helpers', () => {
    expect([0, 25, 26, 51, 52, 701].map(colName)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ']);
    expect(xmlText('a\u0001b"<')).toBe('ab&quot;&lt;');
    expect(contentDisposition('картон-601', 'pdf')).toBe(
      `attachment; filename="601.pdf"; filename*=UTF-8''${encodeURIComponent('картон-601.pdf')}`,
    );
  });

  // A real file for opening in Excel/LibreOffice by hand (not compared byte by byte).
  it('writes a long sheet in pieces, every row once and in order', async () => {
    const rows = Array.from({ length: 1234 }, (_, i) => [String(i), 'Я', `${i}.25`, '']);
    const long = strFromU8(
      unzipSync(await toXlsx({ ...table, rows }))['xl/worksheets/sheet1.xml'] ?? new Uint8Array(),
    );
    const found = [...long.matchAll(/<row r="(\d+)"><c r="A\d+"[^>]*><is><t[^>]*>(\d+)</g)];
    expect(found.map((m) => Number(m[2]))).toEqual(rows.map((_, i) => i));
    expect(found.map((m) => Number(m[1]))).toEqual(rows.map((_, i) => i + 6));
    expect(long.trimEnd().endsWith('</worksheet>')).toBe(true);
  });

  it('writes a sample for manual inspection', async () => {
    const dir = join(process.cwd(), 'test-results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'sample.xlsx'), await toXlsx(table));
  });
});

describe('bold rows (general ledger sections)', () => {
  it('marks only the listed rows bold, text and amounts alike', async () => {
    const sheet = strFromU8(
      unzipSync(await toXlsx({ ...table, strong: [1] }))['xl/worksheets/sheet1.xml'] ??
        new Uint8Array(),
    );
    expect(sheet).toContain('<c r="A6" t="inlineStr" s="0">');
    expect(sheet).toContain('<c r="A7" t="inlineStr" s="2">');
    expect(sheet).toContain('<c r="C7" s="3"><v>1234567890123.45</v></c>');
  });
});
