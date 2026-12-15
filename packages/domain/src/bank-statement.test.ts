import { describe, expect, it } from 'vitest';
import {
  csvCells,
  mappingProblems,
  parseCsv,
  parseStatement,
  transactionKey,
  type StatementMapping,
} from './bank-statement';

// A made-up statement layout; the IBAN is fictitious with valid check digits.
const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};
const IBAN = iban('TEST00000000000009');

const split: StatementMapping = {
  headerRows: 1,
  date: 0,
  amount: null,
  debit: 1,
  credit: 2,
  counterparty: 3,
  counterpartyIban: 4,
  description: 5,
  reference: 6,
};

describe('parseCsv', () => {
  it('finds the delimiter, keeps quoted delimiters, quotes and line breaks', () => {
    expect(parseCsv('﻿а;б\r\n"x;y";"он каза ""да"""\n1;2')).toEqual([
      ['а', 'б'],
      ['x;y', 'он каза "да"'],
      ['1', '2'],
    ]);
    expect(parseCsv('a,b,c\n1,2,3')[1]).toEqual(['1', '2', '3']);
    expect(parseCsv('a\tb\n"ред 1\nред 2"\tz')[1]).toEqual(['ред 1\nред 2', 'z']);
  });
});

describe('parseStatement', () => {
  const csv = csvCells(
    parseCsv(
      [
        'Дата;Дебит;Кредит;Контрагент;IBAN;Основание;Референция',
        `02.12.2026;;1 200,50;Клиент ООД;${IBAN};Плащане по ф-ра 0000000123;REF1`,
        '03.12.2026;300,00;;Доставчик ЕООД;;Наем;REF2',
        ';;;;;;',
        '04.12.2026;10;5;Х;;;',
        '05.13.2026;;1;Х;;;',
      ].join('\r\n'),
    ),
  );

  it('reads debit/credit columns into signed amounts; skips headings and empty rows', () => {
    const r = parseStatement(csv, split);
    expect(
      r.rows.map((x) => [x.row, x.date, x.amount, x.counterparty, x.counterpartyIban, x.reference]),
    ).toEqual([
      [2, '2026-12-02', '1200.50', 'Клиент ООД', IBAN, 'REF1'],
      [3, '2026-12-03', '-300.00', 'Доставчик ЕООД', null, 'REF2'],
    ]);
    expect(r.issues).toEqual([
      { row: 5, message: 'на един ред има и дебит, и кредит' },
      { row: 6, message: 'неразпозната дата „05.13.2026“ (пример: 15.11.2026)' },
    ]);
  });

  it('a single signed amount column; Excel number cells', () => {
    const m: StatementMapping = {
      ...split,
      headerRows: 0,
      amount: 1,
      debit: null,
      credit: null,
      counterpartyIban: null,
    };
    const r = parseStatement(
      [
        [
          { type: 'number', value: '46358' },
          { type: 'number', value: '-12.5' },
          undefined,
          { type: 'text', value: 'X' },
        ],
      ],
      m,
    );
    expect(r.rows.map((x) => [x.date, x.amount])).toEqual([['2026-12-02', '-12.50']]);
  });

  it('checks the mapping and builds the duplicate key from the reference or the row', () => {
    expect(mappingProblems({ ...split, amount: 1 })).toHaveLength(1);
    expect(mappingProblems({ ...split, credit: null })).toEqual([
      'Изберете и двете колони: „Дебит“ и „Кредит“.',
    ]);
    const [a, b] = parseStatement(csv, split).rows;
    expect(transactionKey(a!)).toBe('ref|REF1');
    expect(transactionKey({ ...b!, reference: '' })).toBe(
      'row|2026-12-03|-300.00||Доставчик ЕООД|Наем',
    );
  });
});
