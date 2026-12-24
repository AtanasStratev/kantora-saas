/**
 * Comparing the payroll with the pilot's (docs/phase7-plan.md step 12, ADR-0053): reading the
 * CSV files the pilot fills in and comparing the results field by field, to the cent.
 * Pure; the pilot's data never enters Git (pilot-data/ is ignored).
 */
import Decimal from 'decimal.js';

export class PilotDataError extends Error {}

/** CSV as saved by Excel: `;` or `,` separated, quotes, optional BOM. Headers lower-cased. */
export function parsePilotCsv(text: string): Record<string, string>[] {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const sep =
    (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim() !== ''));
  const [header, ...body] = nonEmpty;
  if (!header) return [];
  const keys = header.map((h) => h.trim().toLowerCase());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

/** „1 234,56“, „1234.56“, „1.234,56“ → „1234.56“ (two decimals, exact). */
export function parsePilotAmount(raw: string, where: string): string {
  let s = raw.replace(/[\s\u00a0\u202f€]/g, '');
  if (s === '' || s === '-') return '0.00';
  if (s.includes(',') && s.includes('.')) {
    s =
      s.lastIndexOf(',') > s.lastIndexOf('.')
        ? s.replace(/\./g, '').replace(',', '.')
        : s.replace(/,/g, '');
  } else s = s.replace(',', '.');
  if (!/^-?\d+(\.\d{1,2})?$/.test(s))
    throw new PilotDataError(`Невалидна сума „${raw}“ (${where}).`);
  return new Decimal(s).toFixed(2);
}

/** Dates as ISO or as Bulgarian „дд.мм.гггг“. */
export function parsePilotDate(raw: string, where: string): string {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2]?.padStart(2, '0')}-${m[1]?.padStart(2, '0')}`;
  throw new PilotDataError(`Невалидна дата „${raw}“ (${where}); пише се дд.мм.гггг.`);
}

/** The fields compared, with the column names of rezultati.csv. */
export const PILOT_FIELDS = {
  gross: 'брутно',
  employeeContributions: 'осигуровки_служител',
  employerContributions: 'осигуровки_работодател',
  taxBase: 'данъчна_основа',
  tax: 'данък',
  net: 'нетно',
} as const;
export type PilotField = keyof typeof PILOT_FIELDS;
export type PilotResult = { month: string; code: string } & Record<PilotField, string>;

export function parsePilotResults(rows: Record<string, string>[]): PilotResult[] {
  return rows.map((r, i) => {
    const where = `rezultati.csv, ред ${i + 2}`;
    const month = (r['месец'] ?? '').trim();
    if (!/^\d{4}-\d{2}$/.test(month)) throw new PilotDataError(`Месецът е гггг-мм (${where}).`);
    const code = (r['код'] ?? '').trim();
    if (code === '') throw new PilotDataError(`Липсва кодът на служителя (${where}).`);
    const out = { month, code } as PilotResult;
    for (const [f, col] of Object.entries(PILOT_FIELDS) as [PilotField, string][]) {
      if (!(col in r)) throw new PilotDataError(`Липсва колона „${col}“ (rezultati.csv).`);
      out[f] = parsePilotAmount(r[col] ?? '', `${where}, ${col}`);
    }
    return out;
  });
}

export type PilotDiff = {
  month: string;
  code: string;
  field: PilotField | 'missing';
  expected: string;
  actual: string;
};

/** Every field that differs, and every person-month that one side does not have. */
export function comparePilot(
  expected: readonly PilotResult[],
  actual: readonly PilotResult[],
): { diffs: PilotDiff[]; compared: number } {
  const diffs: PilotDiff[] = [];
  const key = (x: { month: string; code: string }) => `${x.month}|${x.code}`;
  const ours = new Map(actual.map((x) => [key(x), x]));
  let compared = 0;
  for (const e of expected) {
    const a = ours.get(key(e));
    if (!a) {
      diffs.push({
        month: e.month,
        code: e.code,
        field: 'missing',
        expected: 'има фиш',
        actual: 'няма фиш',
      });
      continue;
    }
    for (const f of Object.keys(PILOT_FIELDS) as PilotField[]) {
      compared++;
      if (!new Decimal(e[f]).equals(a[f])) {
        diffs.push({ month: e.month, code: e.code, field: f, expected: e[f], actual: a[f] });
      }
    }
  }
  const theirs = new Set(expected.map(key));
  for (const a of actual) {
    if (!theirs.has(key(a))) {
      diffs.push({
        month: a.month,
        code: a.code,
        field: 'missing',
        expected: 'няма фиш',
        actual: 'има фиш',
      });
    }
  }
  return { diffs, compared };
}

/** A Markdown report of the comparison (Bulgarian; for pilot-data/, not Git). */
export function pilotReport(
  expected: readonly PilotResult[],
  r: { diffs: PilotDiff[]; compared: number },
): string {
  const months = [...new Set(expected.map((x) => x.month))].sort();
  const people = new Set(expected.map((x) => x.code)).size;
  const lines = [
    '# Сравнение с ведомостта на пилота',
    '',
    `Месеци: ${months.join(', ')} · служители: ${people} · сравнени суми: ${r.compared}`,
    '',
    r.diffs.length === 0 ? '**Всичко съвпада до цент.**' : `**Разлики: ${r.diffs.length}**`,
  ];
  if (r.diffs.length > 0) {
    lines.push(
      '',
      '| Месец | Код | Поле | Пилот | Програмата | Разлика |',
      '|---|---|---|---|---|---|',
    );
    for (const d of r.diffs) {
      const label = d.field === 'missing' ? 'фиш' : PILOT_FIELDS[d.field];
      const diff = d.field === 'missing' ? '' : new Decimal(d.actual).minus(d.expected).toFixed(2);
      lines.push(`| ${d.month} | ${d.code} | ${label} | ${d.expected} | ${d.actual} | ${diff} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}
