import { describe, expect, it } from 'vitest';
import {
  comparePilot,
  parsePilotCsv,
  parsePilotAmount,
  parsePilotDate,
  parsePilotResults,
  pilotReport,
  PilotDataError,
} from './pilot-compare';

describe('pilot comparison (ADR-0053)', () => {
  it('reads CSV as Excel saves it', () => {
    const rows = parsePilotCsv('\uFEFFКод;Сума\r\nS01;"1 234,56"\r\nS02;"с ""кавички"""\r\n;\r\n');
    expect(rows).toEqual([
      { код: 'S01', сума: '1 234,56' },
      { код: 'S02', сума: 'с "кавички"' },
    ]);
    expect(parsePilotCsv('a,b\n1,2')).toEqual([{ a: '1', b: '2' }]);
  });

  it('amounts and dates in both notations', () => {
    expect(parsePilotAmount('1 234,56', 'x')).toBe('1234.56');
    expect(parsePilotAmount('1.234,5', 'x')).toBe('1234.50');
    expect(parsePilotAmount('1,234.56', 'x')).toBe('1234.56');
    expect(parsePilotAmount('', 'x')).toBe('0.00');
    expect(() => parsePilotAmount('12,345', 'x')).toThrow(PilotDataError);
    expect(parsePilotDate('5.3.2026', 'x')).toBe('2026-03-05');
    expect(parsePilotDate('2026-03-05', 'x')).toBe('2026-03-05');
  });

  it('every differing field and every missing slip is reported', () => {
    const exp = parsePilotResults(
      parsePilotCsv(
        'месец;код;брутно;осигуровки_служител;осигуровки_работодател;данъчна_основа;данък;нетно\n' +
          '2026-03;S01;2000,00;275,60;378,40;1724,40;172,44;1551,96\n' +
          '2026-03;S02;1000,00;137,80;189,20;862,20;86,22;775,98\n',
      ),
    );
    const act = [
      { ...exp[0]!, tax: '172.45', net: '1551.95' },
      { ...exp[1]!, code: 'S03' },
    ];
    const r = comparePilot(exp, act);
    expect(r.compared).toBe(6);
    expect(r.diffs.map((d) => [d.code, d.field])).toEqual([
      ['S01', 'tax'],
      ['S01', 'net'],
      ['S02', 'missing'],
      ['S03', 'missing'],
    ]);
    expect(pilotReport(exp, r)).toContain('| 2026-03 | S01 | данък | 172.44 | 172.45 | 0.01 |');
    expect(pilotReport(exp, comparePilot(exp, exp))).toContain('Всичко съвпада до цент.');
  });
});
