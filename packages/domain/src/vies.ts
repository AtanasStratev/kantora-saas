import Decimal from 'decimal.js';
import { field, FieldError, joinRecords, type Fmt } from './vat-return';

/**
 * VIES-декларация and VIES.TXT (ППЗДДС чл. 117, 118 and приложение № 15; ADR-0021).
 * The rows are the sales ledger summed per foreign counterparty (чл. 118, ал. 3: one row
 * per recipient for the period):
 *   к3 — intra-Community supplies of goods  = ledger column 02-15
 *   к4 — supplies as intermediary in triangular operations = 02-25
 *   к5 — services by чл. 21, ал. 2 ЗДДС in another member state = 02-17
 * Sections in file order: VHR, VDR, VTR, TTR, VIR… (CHR/COS for call-off stock are not
 * supported: the app has no such operations).
 */
export type ViesLedgerRecord = {
  seq: number;
  number: string;
  counterpartyId: string;
  counterpartyName: string;
  fields: Record<string, string>;
};
export type ViesRow = {
  line: number;
  vatNumber: string;
  name: string;
  goods: string; // к3
  triangular: string; // к4
  services: string; // к5
};
export type Vies = {
  rows: ViesRow[];
  /** TTR: к3 + к4 + к5 and к3 over all rows. */
  total: string;
  totalGoods: string;
  problems: string[];
};

const VIES_COLUMNS = ['02-15', '02-25', '02-17'] as const;
const money = (d: Decimal) => d.toFixed(2);

export function viesFromSales(records: readonly ViesLedgerRecord[]): Vies {
  const problems: string[] = [];
  const byVat = new Map<string, { name: string; g: Decimal; t: Decimal; s: Decimal }>();
  for (const r of records) {
    const [g, t, s] = VIES_COLUMNS.map((c) => new Decimal(r.fields[c] ?? '0')) as [
      Decimal,
      Decimal,
      Decimal,
    ];
    if (g.isZero() && t.isZero() && s.isZero()) continue;
    const vat = r.counterpartyId.replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{2}[0-9A-Z]{2,13}$/.test(vat) || vat.startsWith('BG')) {
      problems.push(
        `Дневник за продажбите, № ${r.seq} (${r.number}): контрагентът няма ДДС номер от друга държава членка.`,
      );
      continue;
    }
    const cur = byVat.get(vat) ?? {
      name: r.counterpartyName,
      g: new Decimal(0),
      t: new Decimal(0),
      s: new Decimal(0),
    };
    byVat.set(vat, { name: cur.name, g: cur.g.plus(g), t: cur.t.plus(t), s: cur.s.plus(s) });
  }
  const rows = [...byVat.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([vatNumber, v], i) => ({
      line: i + 1,
      vatNumber,
      name: v.name,
      goods: money(v.g),
      triangular: money(v.t),
      services: money(v.s),
    }));
  const sum = (k: 'goods' | 'triangular' | 'services') =>
    rows.reduce((a, r) => a.plus(r[k]), new Decimal(0));
  return {
    rows,
    total: money(sum('goods').plus(sum('triangular')).plus(sum('services'))),
    totalGoods: money(sum('goods')),
    problems,
  };
}

/** The person submitting (section VDR). The ЕГН/ЛНЧ is never stored (ADR-0021). */
export type ViesDeclarant = {
  personalId: string;
  name: string;
  city: string;
  postcode: string;
  address: string;
  /** A — пълномощник, R — представляващ (latin letters, приложение № 15). */
  capacity: 'A' | 'R';
};

const sym = (len: number): Fmt => ({ kind: 'sym', len });
const num = (len: number): Fmt => ({ kind: 'num', len });

export const VIES_SECTIONS = {
  VHR: [sym(3), sym(7), num(5)],
  VDR: [sym(3), sym(15), sym(150), sym(50), num(4), sym(150), sym(1)],
  VTR: [sym(3), sym(15), sym(150), sym(200)],
  TTR: [sym(3), num(12), num(12)],
  VIR: [sym(3), num(5), sym(15), num(12), num(12), num(12), sym(7)],
} as const satisfies Record<string, readonly Fmt[]>;

export const sectionLength = (s: keyof typeof VIES_SECTIONS) =>
  VIES_SECTIONS[s].reduce((a, f) => a + f.len, 0);

const line = (s: keyof typeof VIES_SECTIONS, values: readonly string[], names: readonly string[]) =>
  VIES_SECTIONS[s].map((f, i) => field(values[i] ?? '', f, names[i] ?? s)).join('');

/** Problems with the submitter's data; the messages never repeat the ЕГН/ЛНЧ. */
export function declarantProblems(d: ViesDeclarant): string[] {
  const p: string[] = [];
  if (!/^[0-9A-Za-z]{1,15}$/.test(d.personalId.trim())) {
    p.push('ЕГН/ЛНЧ/служебен номер: до 15 цифри или латински букви, без интервали.');
  }
  if (!d.name.trim()) p.push('Въведете трите имена на подаващия.');
  if (!d.city.trim()) p.push('Въведете града от адреса за кореспонденция на подаващия.');
  if (!/^\d{4}$/.test(d.postcode.trim())) p.push('Пощенският код е 4 цифри.');
  if (!d.address.trim()) p.push('Въведете адреса за кореспонденция на подаващия.');
  if (d.capacity !== 'A' && d.capacity !== 'R') p.push('Изберете качеството на подаващия.');
  return p;
}

/**
 * VIES.TXT as text (encode with encodeCp1251). `month` is YYYY-MM-DD of the period.
 * Throws FieldError on a value that does not fit; the declarant's personal ID is checked
 * by declarantProblems first, so it never reaches an error message.
 */
export function viesFile(
  month: string,
  company: { vatNumber: string; name: string; address: string },
  declarant: ViesDeclarant,
  vies: Vies,
): string {
  const dp = declarantProblems(declarant);
  if (dp.length) throw new FieldError(dp.join(' '));
  const period = `${month.slice(5, 7)}/${month.slice(0, 4)}`;
  return joinRecords([
    line(
      'VHR',
      ['VHR', period, String(vies.rows.length)],
      ['VHR', 'Данъчен период', 'Брой редове'],
    ),
    line(
      'VDR',
      [
        'VDR',
        declarant.personalId.trim(),
        declarant.name.trim(),
        declarant.city.trim(),
        declarant.postcode.trim(),
        declarant.address.trim(),
        declarant.capacity,
      ],
      [
        'VDR',
        'ЕГН',
        'Имена на подаващия',
        'Град',
        'Пощенски код',
        'Адрес на подаващия',
        'Качество',
      ],
    ),
    line(
      'VTR',
      ['VTR', company.vatNumber, company.name, company.address],
      ['VTR', 'ДДС номер на фирмата', 'Име на фирмата', 'Адрес на фирмата'],
    ),
    line('TTR', ['TTR', vies.total, vies.totalGoods], ['TTR', 'Данъчна основа общо', 'ВОД общо']),
    ...vies.rows.map((r) =>
      line(
        'VIR',
        ['VIR', String(r.line), r.vatNumber, r.goods, r.triangular, r.services, ''],
        ['VIR', 'Номер на ред', `ДДС номер (ред ${r.line})`, 'к3', 'к4', 'к5', 'Период'],
      ),
    ),
  ]);
}
