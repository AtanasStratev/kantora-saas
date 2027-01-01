import { describe, expect, it } from 'vitest';
import {
  applyList,
  isFiltered,
  listDescription,
  listOptions,
  listParams,
  listText,
  listTotals,
  readListQuery,
  visibleColumns,
  type ListDef,
} from './list-view';

type Doc = {
  no: string;
  date: string;
  who: string | null;
  kind: string;
  net: string;
  iban: string;
};
const doc = (no: string, date: string, who: string | null, kind: string, net: string): Doc => ({
  no,
  date,
  who,
  kind,
  net,
  iban: 'BG00TEST',
});
const DOCS = [
  doc('10', '2027-01-15', 'Щастие ООД', 'Продажба', '1234.50'),
  doc('9', '2027-01-03', 'Алфа ЕООД', 'Покупка', '200.00'),
  doc('0000000123', '2027-02-01', null, 'Продажба', '1234.00'),
  doc('11', '2027-01-03', 'Бета АД', 'Покупка', '-100.00'),
  doc('12', '2027-01-20', 'Алфа ЕООД', 'Анулиран', '999.99'),
];
const DEF: ListDef<Doc> = {
  id: 'docs',
  dateKey: 'date',
  columns: [
    { key: 'no', header: '№', kind: 'code', value: (d) => d.no, width: 10, fixed: true },
    { key: 'date', header: 'Дата', kind: 'date', value: (d) => d.date, width: 11 },
    { key: 'who', header: 'Контрагент', kind: 'text', value: (d) => d.who, width: 30 },
    { key: 'net', header: 'Основа', kind: 'amount', value: (d) => d.net, width: 14, total: true },
    { key: 'iban', header: 'IBAN', kind: 'text', value: (d) => d.iban, width: 24, noSearch: true },
  ],
  choices: [{ key: 'kind', label: 'Вид', all: 'всички', value: (d) => d.kind }],
  words: (d) => [d.kind],
  totalGroup: (d) => (d.kind === 'Анулиран' ? null : d.kind),
};
const run = (params: Record<string, string>) =>
  applyList(DEF, DOCS, readListQuery(DEF, params)).map((d) => d.no);

describe('search in a list', () => {
  it.each([
    ['', ['10', '9', '0000000123', '11', '12']],
    ['алфа', ['9', '12']],
    ['shtastie', ['10']], // Latin letters find Cyrillic
    ['алфа покупка', ['9']], // every word, in any column
    ['123', ['0000000123']],
    ['1234,50', ['10']], // the amount to the cent
    ['1 234,50', ['10']],
    ['1234', ['10', '0000000123']], // without cents
    ['100', ['11']], // a credit note is found without its minus
    ['03.01', ['9', '11']],
    ['15.01.2027', ['10']],
    ['BG00TEST', []], // an IBAN is never looked for: it would stay in the address
    ['няма такъв', []],
    ['„“', []],
  ])('„%s“', (q, expected) => {
    expect(run({ q })).toEqual(expected);
  });
});

describe('filters', () => {
  it('by date, both ends included', () => {
    expect(run({ from: '2027-01-03', to: '2027-01-15' })).toEqual(['10', '9', '11']);
  });
  it('by amount, the sign does not matter', () => {
    expect(run({ min: '100', max: '200,00' })).toEqual(['9', '11']);
    expect(run({ min: '1 234,50' })).toEqual(['10']);
  });
  it('by choice, and all together', () => {
    expect(run({ kind: 'Покупка' })).toEqual(['9', '11']);
    expect(run({ kind: 'Покупка', q: 'бета', max: '150', from: '2027-01-01' })).toEqual(['11']);
    expect(run({ kind: 'Няма' })).toEqual([]);
  });
  it('says what it does not understand, and shows no rows instead of all', () => {
    for (const p of [
      { min: 'abc' },
      { from: '2027-02-30' },
      { from: '2027-02-01', to: '2027-01-01' },
      { min: '5', max: '4' },
    ]) {
      const q = readListQuery(DEF, p);
      expect(q.problems).toHaveLength(1);
      expect(applyList(DEF, DOCS, q)).toEqual([]);
    }
  });
  it('ignores filters the list does not have', () => {
    const names: ListDef<Doc> = { id: 'n', columns: DEF.columns.slice(0, 1) };
    const q = readListQuery(names, { from: 'x', min: 'x', kind: 'x', sort: 'net', q: ['a', 'b'] });
    expect(q.problems).toEqual([]);
    expect(isFiltered(q)).toBe(false);
    expect(applyList(names, DOCS, q)).toHaveLength(5);
  });
});

describe('sorting', () => {
  it.each([
    ['no', ['9', '10', '11', '12', '0000000123']],
    ['-date', ['0000000123', '12', '10', '9', '11']], // equal dates keep their order
    ['who', ['9', '12', '11', '10', '0000000123']], // empty is last
    ['-who', ['10', '11', '9', '12', '0000000123']], // in both directions
    ['net', ['11', '9', '12', '0000000123', '10']],
    ['unknown', ['10', '9', '0000000123', '11', '12']],
  ])('by %s', (sort, expected) => {
    expect(run({ sort })).toEqual(expected);
  });
  it('leaves the given rows as they were', () => {
    const before = [...DOCS];
    run({ sort: 'no' });
    expect(DOCS).toEqual(before);
  });
});

describe('address, columns, options and totals', () => {
  it('the address gives the same query back', () => {
    const params = { q: 'алфа', from: '2027-01-01', min: '1 000', kind: 'Покупка', sort: '-net' };
    const q = readListQuery(DEF, params);
    expect(listParams(q)).toEqual(params);
    expect(readListQuery(DEF, listParams(q))).toEqual(q);
  });
  it('the filters in words, for the file', () => {
    const q = readListQuery(DEF, { q: 'алфа', from: '2027-01-03', max: '5', kind: 'Покупка' });
    expect(listDescription(DEF, q)).toEqual([
      'търсене „алфа“',
      'дата от 03.01.2027',
      'сума до 5',
      'вид: Покупка',
    ]);
    expect(listDescription(DEF, readListQuery(DEF, { sort: 'no' }))).toEqual([]);
  });
  it('a fixed column stays', () => {
    expect(visibleColumns(DEF, ['no', 'who', 'iban', 'x']).map((c) => c.key)).toEqual([
      'no',
      'date',
      'net',
    ]);
  });
  it('options are what the rows have, and the chosen one', () => {
    const q = readListQuery(DEF, { kind: 'Стара' });
    expect(listOptions(DEF.choices![0]!, DOCS, q)).toEqual([
      'Анулиран',
      'Покупка',
      'Продажба',
      'Стара',
    ]);
  });
  it('sums by group and leaves out what is not counted', () => {
    expect(listTotals(DEF, DOCS)).toEqual([
      { group: 'Продажба', count: 2, sums: { net: '2468.50' } },
      { group: 'Покупка', count: 2, sums: { net: '100.00' } },
    ]);
    expect(listTotals({ id: 'n', columns: DEF.columns.slice(0, 1) }, DOCS)).toEqual([]);
  });
  it('text of a cell is as on the screen', () => {
    expect(DEF.columns.map((c) => listText(c, DOCS[0]!))).toEqual([
      '10',
      '15.01.2027',
      'Щастие ООД',
      '1\u202f234,50',
      'BG00TEST',
    ]);
  });
});
