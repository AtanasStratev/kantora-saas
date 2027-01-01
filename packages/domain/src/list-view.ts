import Decimal from 'decimal.js';
import { formatAmount, formatDate, parseAmount } from './input-format';
import { searchKey } from './search';
import { compareCodes, compareNames } from './sorting';

/**
 * Search, filters, sorting, columns and totals of every list (ADR-0080). One definition of a list
 * makes both the screen and the file, so the file is exactly what is seen. All state is in the
 * address: a list can be saved, and opened again with Back.
 */
export type ListColumnKind =
  /** Words: sorted as Bulgarian names. */
  | 'text'
  /** Numbers of documents and codes: 9 before 10. */
  | 'code'
  /** "YYYY-MM-DD". */
  | 'date'
  /** A decimal string; found by the filter for an amount. */
  | 'amount'
  /** How many: a whole number, not money. */
  | 'count';

export type ListColumn<T> = {
  key: string;
  header: string;
  kind: ListColumnKind;
  /** What the cell says, as data. Empty is null or ''. */
  value: (row: T) => string | null;
  /** What the reader sees, when it is not simply the value (sorting stays by `value`). */
  text?: (row: T) => string;
  /** Width in the file, in characters. */
  width: number;
  /** Always shown: the one that names the row. */
  fixed?: true;
  /** Summed in the footer, by `totalGroup`. */
  total?: true;
  /** Not searched: what is found goes into the address, and an IBAN must not. */
  noSearch?: true;
};

export type ListChoice<T> = {
  /** Name in the address. */
  key: string;
  label: string;
  /** The first option: „всички“. */
  all: string;
  value: (row: T) => string;
};

export type ListDef<T> = {
  id: string;
  columns: readonly ListColumn<T>[];
  choices?: readonly ListChoice<T>[];
  /** More words by which a row is found, besides its columns. */
  words?: (row: T) => readonly string[];
  /** The column of the date filter. */
  dateKey?: string;
  /** Rows summed together; null for a row that is not counted. Without it: one total of all. */
  totalGroup?: (row: T) => string | null;
};

export type ListQuery = {
  q: string;
  from: string;
  to: string;
  min: string;
  max: string;
  choices: Record<string, string>;
  sort: { key: string; desc: boolean } | null;
  /** What could not be understood. Nothing is left out silently. */
  problems: string[];
};

type Params = Readonly<Record<string, string | string[] | undefined>>;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: string) => {
  if (!ISO.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
};

/** The query of a list from the address. Anything unknown there is ignored or said. */
export function readListQuery<T>(def: ListDef<T>, params: Params): ListQuery {
  const text = (k: string) => {
    const v = params[k];
    return typeof v === 'string' ? v.trim().slice(0, 200) : '';
  };
  const problems: string[] = [];
  const dates = def.dateKey !== undefined;
  const amounts = def.columns.some((c) => c.kind === 'amount');
  const query: ListQuery = {
    q: text('q'),
    from: dates ? text('from') : '',
    to: dates ? text('to') : '',
    min: amounts ? text('min') : '',
    max: amounts ? text('max') : '',
    choices: {},
    sort: null,
    problems,
  };
  for (const k of ['from', 'to'] as const) {
    if (query[k] && !isDate(query[k])) problems.push(`Датата „${query[k]}“ не е разбрана.`);
  }
  if (query.from && query.to && query.from > query.to) {
    problems.push('„От дата“ е след „До дата“.');
  }
  for (const k of ['min', 'max'] as const) {
    if (query[k] && !parseAmount(query[k]).ok) problems.push(`Сумата „${query[k]}“ не е разбрана.`);
  }
  const min = parseAmount(query.min);
  const max = parseAmount(query.max);
  if (min.ok && max.ok && new Decimal(min.value).gt(max.value)) {
    problems.push('„Сума от“ е по-голяма от „до“.');
  }
  for (const c of def.choices ?? []) {
    const v = text(c.key);
    if (v) query.choices[c.key] = v;
  }
  const sort = text('sort');
  const key = sort.replace(/^-/, '');
  if (def.columns.some((c) => c.key === key)) query.sort = { key, desc: sort.startsWith('-') };
  return query;
}

/** The query as it goes into an address; the same one comes back from `readListQuery`. */
export function listParams(query: ListQuery): Record<string, string> {
  const all: Record<string, string> = {
    q: query.q,
    from: query.from,
    to: query.to,
    min: query.min,
    max: query.max,
    ...query.choices,
    sort: query.sort ? `${query.sort.desc ? '-' : ''}${query.sort.key}` : '',
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== ''));
}

/** Are some rows left out? (Sorting leaves none out.) */
export const isFiltered = (q: ListQuery): boolean =>
  Boolean(q.q || q.from || q.to || q.min || q.max || Object.keys(q.choices).length);

/** The filters in words, for the file: a part of a list must not pass for the whole. */
export function listDescription<T>(def: ListDef<T>, query: ListQuery): string[] {
  const date = def.columns.find((c) => c.key === def.dateKey)?.header.toLowerCase() ?? 'дата';
  const range = (name: string, from: string, to: string) =>
    from || to
      ? [[name, from && `от ${from}`, to && `до ${to}`].filter((x) => x !== '').join(' ')]
      : [];
  const day = (v: string) => (isDate(v) ? formatDate(v) : v);
  return [
    ...(query.q ? [`търсене „${query.q}“`] : []),
    ...range(date, day(query.from), day(query.to)),
    ...range('сума', query.min, query.max),
    ...(def.choices ?? []).flatMap((c) => {
      const v = query.choices[c.key];
      return v ? [`${c.label.toLowerCase()}: ${v}`] : [];
    }),
  ];
}

/** A cell as text: what the reader sees, what search finds and what the file says. */
export function listText<T>(column: ListColumn<T>, row: T): string {
  if (column.text) return column.text(row);
  const v = column.value(row);
  if (v === null || v === '') return '';
  if (column.kind === 'date') return formatDate(v);
  if (column.kind === 'amount') return formatAmount(v);
  return v;
}

/** "15.01" and "1234,50": the signs between the digits matter. */
const separated = (word: string) => /\d[.,]\d/.test(word);

/** One word of the search box: an amount, a part of a date or number, or letters. */
function wordTest<T>(
  def: ListDef<T>,
  word: string,
): (row: T, texts: string[], keys: string[]) => boolean {
  const amount = parseAmount(word);
  const wanted = amount.ok ? new Decimal(amount.value).abs() : null;
  // "1234" finds 1 234,56 too; "1234,5" only that amount.
  const whole = wanted !== null && !/[.,]/.test(word);
  const amountColumns = wanted ? def.columns.filter((c) => c.kind === 'amount') : [];
  const isAmount = (row: T) =>
    amountColumns.some((c) => {
      const v = c.value(row);
      if (!v || !wanted) return false;
      const d = new Decimal(v).abs();
      return whole ? d.floor().eq(wanted) : d.eq(wanted);
    });
  const literal = word.toLowerCase();
  const key = searchKey(word);
  // With a separator ("15.01", "1234,50") the signs matter; otherwise spaces, quotes and dashes
  // do not, and Latin letters find Cyrillic.
  const asText = separated(word) || key === '';
  return (row, texts, keys) =>
    (asText ? texts.some((t) => t.includes(literal)) : keys.some((t) => t.includes(key))) ||
    isAmount(row);
}

/** The rows that answer the query, in its order. Equal rows keep the order of the list. */
export function applyList<T>(def: ListDef<T>, rows: readonly T[], query: ListQuery): T[] {
  // A filter that is not understood must not look like an answer.
  if (query.problems.length) return [];
  const tests: ((row: T) => boolean)[] = [];
  const column = (key: string | undefined) => def.columns.find((c) => c.key === key);

  const date = column(def.dateKey);
  if (date && (query.from || query.to)) {
    tests.push((r) => {
      const v = date.value(r);
      return !!v && (!query.from || v >= query.from) && (!query.to || v <= query.to);
    });
  }
  if (query.min || query.max) {
    const min = parseAmount(query.min);
    const max = parseAmount(query.max);
    const amounts = def.columns.filter((c) => c.kind === 'amount');
    tests.push((r) =>
      amounts.some((c) => {
        const v = c.value(r);
        if (!v) return false;
        const d = new Decimal(v).abs(); // A credit note of 100 is looked for as 100.
        return (!min.ok || d.gte(min.value)) && (!max.ok || d.lte(max.value));
      }),
    );
  }
  for (const c of def.choices ?? []) {
    const wanted = query.choices[c.key];
    if (wanted) tests.push((r) => c.value(r) === wanted);
  }
  if (query.q) {
    const searched = def.columns.filter((c) => !c.noSearch && c.kind !== 'amount');
    // „1 234,50“ is one amount, not two words.
    const phrase = parseAmount(query.q).ok ? wordTest(def, query.q) : null;
    const words = query.q
      .split(/\s+/)
      .filter((w) => /[\p{L}\p{N}]/u.test(w))
      .map((w) => wordTest(def, w));
    const letters = !phrase || !separated(query.q) || words.length > 1;
    tests.push((r) => {
      const texts = [
        ...searched.map((c) => listText(c, r).toLowerCase()),
        ...(def.words?.(r) ?? []).map((w) => w.toLowerCase()),
      ];
      const keys = letters ? texts.map(searchKey) : [];
      if (phrase?.(r, texts, keys)) return true;
      return words.length > 0 && words.every((w) => w(r, texts, keys));
    });
  }
  const found = rows.filter((r) => tests.every((t) => t(r)));

  const by = column(query.sort?.key);
  if (!by || !query.sort) return found;
  const sign = query.sort.desc ? -1 : 1;
  const numeric = by.kind === 'amount' || by.kind === 'count';
  const compare = by.kind === 'text' ? compareNames : compareCodes;
  return found
    .map((row) => {
      const v = by.value(row) ?? '';
      return { row, v, n: numeric && v !== '' ? new Decimal(v) : null };
    })
    .sort((a, b) => {
      // Empty cells are last in both directions.
      if (a.v === '' || b.v === '') return (a.v === '' ? 1 : 0) - (b.v === '' ? 1 : 0);
      if (a.n && b.n) return sign * a.n.cmp(b.n);
      if (by.kind === 'date') return sign * (a.v < b.v ? -1 : a.v > b.v ? 1 : 0);
      return sign * compare(a.v, b.v);
    })
    .map((x) => x.row);
}

/** The options of a choice: what the rows have, and the chosen one even if no row has it. */
export function listOptions<T>(
  choice: ListChoice<T>,
  rows: readonly T[],
  query: ListQuery,
): string[] {
  const values = new Set(rows.map(choice.value));
  const chosen = query.choices[choice.key];
  if (chosen) values.add(chosen);
  values.delete('');
  return [...values].sort(compareNames);
}

export type ListTotal = {
  /** '' when all rows are summed together. */
  group: string;
  count: number;
  /** By key of column. */
  sums: Record<string, string>;
};

/** Sums of the columns marked `total`, for each group in the order it is first met. */
export function listTotals<T>(def: ListDef<T>, rows: readonly T[]): ListTotal[] {
  const columns = def.columns.filter((c) => c.total);
  if (!columns.length) return [];
  const groups = new Map<string, { count: number; sums: Decimal[] }>();
  for (const r of rows) {
    const group = def.totalGroup ? def.totalGroup(r) : '';
    if (group === null) continue;
    const g = groups.get(group) ?? { count: 0, sums: columns.map(() => new Decimal(0)) };
    g.count += 1;
    columns.forEach((c, i) => {
      const v = c.value(r);
      if (v) g.sums[i] = (g.sums[i] ?? new Decimal(0)).plus(v);
    });
    groups.set(group, g);
  }
  return [...groups].map(([group, g]) => ({
    group,
    count: g.count,
    sums: Object.fromEntries(
      columns.map((c, i) => [c.key, (g.sums[i] ?? new Decimal(0)).toFixed(2)]),
    ),
  }));
}

/** The columns left after hiding some; a fixed one is never hidden, an unknown key means nothing. */
export const visibleColumns = <T>(def: ListDef<T>, hidden: readonly string[]): ListColumn<T>[] =>
  def.columns.filter((c) => c.fixed || !hidden.includes(c.key));
