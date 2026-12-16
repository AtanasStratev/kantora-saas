import { describe, expect, it } from 'vitest';
import {
  matchLines,
  matchProblems,
  mentionsNumber,
  namesMatch,
  nameTokens,
  suggestMatches,
  type BankLineForMatching,
  type OpenItem,
} from './bank-matching';

// Illustrative names, numbers and amounts.
const CUST = 'acc-411';
const SUPP = 'acc-401';
const item = (
  number: string,
  flow: string,
  counterpartyId = 'cp-a',
  counterpartyName = 'Клиент Алфа ООД',
  accountId = CUST,
  documentDate = '2026-03-01',
): OpenItem => ({
  accountId,
  counterpartyId,
  counterpartyName,
  documentNumber: number,
  documentDate,
  flow,
});

const line = (amount: string, over: Partial<BankLineForMatching> = {}): BankLineForMatching => ({
  amount,
  counterpartyName: '',
  description: '',
  reference: '',
  ibanCounterpartyIds: [],
  ...over,
});

describe('nameTokens / namesMatch', () => {
  it('drops legal forms and compares Cyrillic with Latin', () => {
    expect(nameTokens('Клиент Алфа ООД')).toEqual(['KLIENT', 'ALFA']);
    expect(namesMatch('KLIENT ALFA OOD', 'Клиент Алфа ООД')).toBe(true);
    expect(namesMatch('ALFA', 'Клиент Алфа ЕООД')).toBe(true);
  });
  it('does not match different names or names of legal forms only', () => {
    expect(namesMatch('Бета ЕООД', 'Клиент Алфа ООД')).toBe(false);
    expect(namesMatch('ООД', 'ЕООД')).toBe(false);
    expect(namesMatch('', 'Алфа')).toBe(false);
  });
});

describe('mentionsNumber', () => {
  it('finds a digit number without its leading zeros', () => {
    expect(mentionsNumber('плащане по ф-ра 123/01.03.2026', '0000000123')).toBe(true);
    expect(mentionsNumber('INV0000000123', '123')).toBe(true);
  });
  it('needs at least 3 significant digits and the whole number', () => {
    expect(mentionsNumber('ф-ра 12 от 01.03', '12')).toBe(false);
    expect(mentionsNumber('ф-ра 1234', '123')).toBe(false);
    expect(mentionsNumber('ф-ра 4123', '0000000123')).toBe(false);
  });
  it('compares other numbers by letters and digits', () => {
    expect(mentionsNumber('invoice AB-77/2026', 'AB 77/2026')).toBe(true);
    expect(mentionsNumber('invoice AB-78', 'AB-77')).toBe(false);
  });
});

describe('suggestMatches', () => {
  it('puts the document named in the description with the same amount first', () => {
    const items = [item('0000000123', '120.00'), item('0000000124', '120.00')];
    const s = suggestMatches(line('120.00', { description: 'ф-ра 123' }), items);
    expect(s[0]?.allocations.map((a) => a.item.documentNumber)).toEqual(['0000000123']);
    expect(s[0]?.reasons).toEqual(['number', 'amount']);
    expect(s[0]?.partial).toBe(false);
  });

  it('only offers documents settled in the direction of the money', () => {
    const items = [
      item('0000000123', '120.00'),
      item('0000000500', '-120.00', 'cp-s', 'Доставчик', SUPP),
    ];
    expect(suggestMatches(line('-120.00', { description: '500' }), items)).toHaveLength(1);
    expect(
      suggestMatches(line('-120.00', { description: '500' }), items)[0]?.allocations[0]?.item
        .accountId,
    ).toBe(SUPP);
    expect(
      suggestMatches(line('120.00', { description: '500' }), items)[0]?.allocations[0]?.item
        .documentNumber,
    ).toBe('0000000123');
  });

  it('suggests a part payment only with the number or the counterparty', () => {
    const items = [item('0000000123', '500.00')];
    expect(suggestMatches(line('200.00'), items)).toEqual([]);
    const s = suggestMatches(line('200.00', { description: 'частично по 123' }), items);
    expect(s[0]?.partial).toBe(true);
    expect(s[0]?.allocations[0]?.amount).toBe('200.00');
  });

  it('recognises the counterparty by a known IBAN or by name', () => {
    const items = [item('0000000123', '120.00'), item('0000000777', '120.00', 'cp-b', 'Бета ЕООД')];
    const byIban = suggestMatches(line('120.00', { ibanCounterpartyIds: ['cp-b'] }), items);
    expect(byIban[0]?.allocations[0]?.item.counterpartyId).toBe('cp-b');
    expect(byIban[0]?.reasons).toContain('iban');
    const byName = suggestMatches(line('120.00', { counterpartyName: 'KLIENT ALFA OOD' }), items);
    expect(byName[0]?.allocations[0]?.item.counterpartyId).toBe('cp-a');
    expect(byName[0]?.reasons).toContain('name');
  });

  it('a unique amount alone is a weak but shown suggestion; two equal amounts are not', () => {
    expect(suggestMatches(line('99.90'), [item('0000000123', '99.90')])[0]?.reasons).toEqual([
      'amount',
      'unique_amount',
    ]);
    expect(
      suggestMatches(line('99.90'), [
        item('0000000123', '99.90'),
        item('0000000124', '99.90', 'cp-b', 'Бета'),
      ]),
    ).toEqual([]);
  });

  it('one payment for several documents named in the description', () => {
    const items = [
      item('0000000123', '100.00'),
      item('0000000124', '50.50'),
      item('0000000125', '70.00'),
    ];
    const s = suggestMatches(line('150.50', { description: 'ф-ри 123 и 124' }), items);
    expect(s[0]?.allocations.map((a) => [a.item.documentNumber, a.amount])).toEqual([
      ['0000000123', '100.00'],
      ['0000000124', '50.50'],
    ]);
  });

  it('one payment for all open documents of a recognised counterparty', () => {
    const items = [item('0000000123', '100.00'), item('0000000124', '50.00')];
    const s = suggestMatches(line('150.00', { counterpartyName: 'Алфа' }), items);
    expect(s[0]?.reasons).toEqual(['all_open', 'amount', 'name']);
    expect(s[0]?.allocations).toHaveLength(2);
  });

  it('never suggests paying more than is open', () => {
    expect(
      suggestMatches(line('130.00', { description: '123' }), [item('0000000123', '120.00')]),
    ).toEqual([]);
  });
});

describe('matchProblems', () => {
  const inv = item('0000000123', '120.00');
  it('accepts allocations and a rest that add up to the line', () => {
    expect(
      matchProblems('150.00', {
        allocations: [{ item: inv, amount: '120.00' }],
        rest: { accountId: 'acc-x', amount: '30.00' },
      }),
    ).toEqual([]);
  });
  it('refuses overpaying a document, the wrong direction and a sum that does not add up', () => {
    expect(
      matchProblems('130.00', { allocations: [{ item: inv, amount: '130.00' }], rest: null })[0],
    ).toMatch(/над неплатения остатък 120\.00/);
    expect(
      matchProblems('-120.00', { allocations: [{ item: inv, amount: '120.00' }], rest: null })[0],
    ).toMatch(/посоката е обратна/);
    expect(
      matchProblems('150.00', { allocations: [{ item: inv, amount: '120.00' }], rest: null })[0],
    ).toMatch(/Разнесени са 120\.00, а сумата на реда е 150\.00/);
    expect(matchProblems('120.00', { allocations: [], rest: null })).toEqual([
      'Изберете документ или сметка.',
    ]);
    expect(
      matchProblems('240.00', {
        allocations: [
          { item: inv, amount: '120.00' },
          { item: inv, amount: '120.00' },
        ],
        rest: null,
      })[0],
    ).toMatch(/избран два пъти/);
  });
});

describe('matchLines', () => {
  const inv = item('0000000123', '120.00');
  it('money in: Дт bank, Кт the customer with its document', () => {
    const l = matchLines(
      'acc-503',
      '120.00',
      { allocations: [{ item: inv, amount: '120.00' }], rest: null },
      null,
    );
    expect(l.map((x) => [x.accountId, x.side, x.amount, x.documentNumber])).toEqual([
      ['acc-503', 'D', '120.00', null],
      [CUST, 'C', '120.00', '0000000123'],
    ]);
  });
  it('money out: Дт the supplier and the rest, Кт bank', () => {
    const bill = item('B-9', '-80.00', 'cp-s', 'Доставчик', SUPP);
    const l = matchLines(
      'acc-503',
      '-85.00',
      {
        allocations: [{ item: bill, amount: '80.00' }],
        rest: { accountId: 'acc-fee', amount: '5' },
      },
      null,
    );
    expect(l.map((x) => [x.accountId, x.side, x.amount])).toEqual([
      [SUPP, 'D', '80.00'],
      ['acc-fee', 'D', '5.00'],
      ['acc-503', 'C', '85.00'],
    ]);
  });
});
