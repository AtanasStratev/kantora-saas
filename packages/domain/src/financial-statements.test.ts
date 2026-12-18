import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import {
  defaultForm,
  evaluateLines,
  formRows,
  formulaValue,
  placePositions,
  prepareColumn,
  priorTotalDifferences,
  readPriorStatements,
  unequalPairs,
  type FsLine,
} from './financial-statements';

const line = (code: string, side: 'D' | 'C', p: Partial<FsLine> = {}): FsLine => ({
  code,
  label: code,
  labelSmall: null,
  labelMicro: null,
  level: 1,
  kind: 'item',
  side,
  into: [],
  calc: null,
  forms: ['full'],
  ...p,
});

// A tiny balance: receivables (with "над 1 година"), cash, total assets; equity with the
// current result from outside, payables, advances received, total liabilities.
const lines: FsLine[] = [
  line('REC', 'D', { into: ['TA'] }),
  line('REC1', 'D', { into: ['REC'], level: 2 }),
  line('CASH', 'D', { into: ['TA'] }),
  line('TA', 'D', { kind: 'total', forms: ['full', 'micro'] }),
  line('CAP', 'C', { into: ['TL'] }),
  line('RES', 'C', { kind: 'calc', calc: { plus: ['P'], minus: ['L'] }, into: ['TL'] }),
  line('PAY', 'C', { into: ['TL'] }),
  line('ADV', 'C', { into: ['TL'] }),
  line('H', 'C', { kind: 'heading' }),
  line('TL', 'C', { kind: 'total', forms: ['full', 'micro'], labelMicro: 'Пасив' }),
];

describe('placePositions', () => {
  it('routes a position with the opposite balance to the reverse line', () => {
    const mapping = new Map([
      ['411', { line: 'REC', reverse: 'ADV' }],
      ['501', { line: 'CASH', reverse: null }],
      ['401', { line: 'PAY', reverse: null }],
    ]);
    const { own, unmapped } = placePositions(lines, mapping, [
      { accountId: '411', balance: '100.00' }, // client A owes us
      { accountId: '411', balance: '-30.00' }, // client B paid in advance
      { accountId: '501', balance: '50.00' },
      { accountId: '401', balance: '-20.00' },
      { accountId: '401', balance: '5.00' }, // supplier overpaid, no reverse line: stays, negative
      { accountId: '999', balance: '7.00' },
      { accountId: '998', balance: '0.00' },
    ]);
    expect(own.get('REC')?.toFixed(2)).toBe('100.00');
    expect(own.get('ADV')?.toFixed(2)).toBe('30.00');
    expect(own.get('CASH')?.toFixed(2)).toBe('50.00');
    expect(own.get('PAY')?.toFixed(2)).toBe('15.00');
    expect([...unmapped.keys()]).toEqual(['999']);
  });
});

describe('evaluateLines', () => {
  it('sums articles and details into totals and takes the result from outside', () => {
    const own = new Map([
      ['REC', new Decimal('60')],
      ['REC1', new Decimal('40')], // "в т. ч. над 1 година": also part of REC
      ['CASH', new Decimal('50')],
      ['CAP', new Decimal('100')],
      ['PAY', new Decimal('20')],
    ]);
    const v = evaluateLines(lines, own, new Map([['P', new Decimal('30')]]));
    expect(v.get('REC')?.toFixed(2)).toBe('100.00');
    expect(v.get('TA')?.toFixed(2)).toBe('150.00');
    expect(v.get('RES')?.toFixed(2)).toBe('30.00');
    expect(v.get('TL')?.toFixed(2)).toBe('150.00');
    expect(v.get('H')?.toFixed(2)).toBe('0.00');
    expect(unequalPairs(v, [['TA', 'TL']])).toEqual([]);
    expect(formulaValue(v, { plus: ['TA'], minus: ['CAP'] }).toFixed(2)).toBe('50.00');
  });

  it('clamps profit and loss rows at zero and refuses a cycle', () => {
    const pl: FsLine[] = [
      line('E', 'D'),
      line('I', 'C'),
      line('PROFIT', 'D', { kind: 'calc', calc: { plus: ['I'], minus: ['E'], clamp: 'pos' } }),
      line('LOSS', 'C', { kind: 'calc', calc: { plus: ['E'], minus: ['I'], clamp: 'pos' } }),
    ];
    const v = evaluateLines(
      pl,
      new Map([
        ['E', new Decimal('80')],
        ['I', new Decimal('50')],
      ]),
    );
    expect(v.get('PROFIT')?.toFixed(2)).toBe('0.00');
    expect(v.get('LOSS')?.toFixed(2)).toBe('30.00');
    const cyc = [line('A', 'D', { into: ['B'] }), line('B', 'D', { into: ['A'] })];
    expect(() => evaluateLines(cyc, new Map())).toThrow(/cycle/);
  });
});

describe('prepareColumn and formRows', () => {
  it('converts each article from BGN, rounds to thousands and sums the rounded articles', () => {
    const own = new Map([
      ['REC', new Decimal('1955.83')], // 1000.00 EUR
      ['CASH', new Decimal('1466.87')], // 750.00 EUR → 1 thousand (half up)
      ['CAP', new Decimal('2444.79')], // 1250.00 EUR → 1 thousand
      ['PAY', new Decimal('977.91')], // 500.00 EUR → 1 thousand (half up)
    ]);
    const eur = prepareColumn(own, { toEur: true, unit: 'units' });
    expect(eur.get('CASH')?.toFixed(2)).toBe('750.00');
    const k = prepareColumn(own, { toEur: true, unit: 'thousands' });
    const v = evaluateLines(lines, k);
    // 1 + 1 = 2 against 1 + 1 = 2: here the rounding happens to balance.
    expect(v.get('TA')?.toFixed(0)).toBe('2');
    expect(v.get('TL')?.toFixed(0)).toBe('2');
    const rows = formRows(lines, 'micro', v, null, 'thousands');
    expect(rows.map((r) => [r.code, r.label, r.current])).toEqual([
      ['TA', 'TA', '2'],
      ['TL', 'Пасив', '2'],
    ]);
  });

  it('shows the rounding difference instead of hiding it', () => {
    const own = new Map([
      ['CASH', new Decimal('1500')],
      ['REC', new Decimal('1500')],
      ['CAP', new Decimal('3000')],
    ]);
    const v = evaluateLines(lines, prepareColumn(own, { toEur: false, unit: 'thousands' }));
    expect(unequalPairs(v, [['TA', 'TL']])).toEqual([
      { left: 'TA', right: 'TL', difference: '1.00' },
    ]);
  });

  it('picks the form by the company category', () => {
    expect(defaultForm('micro')).toBe('micro');
    expect(defaultForm('small')).toBe('small');
    expect(defaultForm('medium')).toBe('full');
    expect(defaultForm(null)).toBe('full');
  });
});

describe('the filed statements of the previous year', () => {
  const bal: FsLine[] = [
    line('01000', 'D', { into: ['04500'] }),
    line('02000', 'D', { into: ['04500'] }),
    line('04500', 'D', { kind: 'total' }),
    line('05000', 'C', { into: ['08500'] }),
    line('05500', 'C', {
      kind: 'calc',
      calc: { plus: ['10000'], minus: ['15000'] },
      into: ['08500'],
    }),
    line('08500', 'C', { kind: 'total' }),
  ];
  const inc: FsLine[] = [
    line('10000', 'C', { into: ['14500'] }),
    line('14500', 'C', { kind: 'total' }),
    line('15000', 'D', { into: ['19500'] }),
    line('19500', 'D', { kind: 'total' }),
  ];
  const t = (value: string) => ({ type: 'text' as const, value });
  const n = (value: string) => ({ type: 'number' as const, value });

  it('reads code and the first amount after it; totals are only compared', () => {
    const r = readPriorStatements(
      [
        {
          name: 'ГФО',
          rows: [
            [t('Статия'), t('Код на реда'), t('Сума')],
            [t('Нетекущи активи'), n('1000'), n('100')],
            [t('Текущи активи'), t('02000'), t('1 234,50'), n('999')],
            [t('Общо актив'), t('04500'), n('1334.5')],
            [t('Капитал'), t('05000'), n('1000')],
            [t('Печалба'), t('05500'), t('(5)')],
            [t('Приходи'), t('10000'), n('30')],
            [t('Разходи'), t('15000'), n('35')],
            [t('Празен'), t('08500'), undefined],
            [t('Друго'), t('99999'), n('7')],
          ],
        },
      ],
      [...bal, ...inc],
    );
    expect(r.issues).toEqual([]);
    expect(Object.fromEntries([...r.items].map(([k, v]) => [k, v.toFixed(2)]))).toEqual({
      '01000': '100.00',
      '02000': '1234.50',
      '05000': '1000.00',
      '10000': '30.00',
      '15000': '35.00',
    });
    expect(r.totals.get('05500')?.toFixed(2)).toBe('-5.00');
    expect(priorTotalDifferences(bal, inc, r)).toEqual([]);
    r.totals.set('08500', new Decimal('1000'));
    expect(priorTotalDifferences(bal, inc, r)).toEqual([
      { code: '08500', label: '08500', file: '1000.00', computed: '995.00' },
    ]);
  });

  it('reports bad amounts and a code given twice with different amounts', () => {
    const r = readPriorStatements(
      [
        {
          name: 'Лист1',
          rows: [
            [t('01000'), t('сто')],
            [t('02000'), n('1')],
            [t('02000'), n('2')],
          ],
        },
      ],
      bal,
    );
    expect(r.issues).toEqual([
      'Лист „Лист1“, ред 1: неразпозната сума на ред 01000.',
      'Ред 02000 е два пъти с различни суми.',
    ]);
  });
});
