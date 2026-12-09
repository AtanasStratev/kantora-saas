import { describe, expect, it } from 'vitest';
import { encodeCp1251 } from './cp1251';
import { FieldError } from './vat-return';
import {
  declarantProblems,
  sectionLength,
  viesFile,
  viesFromSales,
  type ViesDeclarant,
} from './vies';

// Fictitious VAT numbers and amounts; formats are those of ППЗДДС приложение № 15.
const rec = (seq: number, id: string, f: Record<string, string>) => ({
  seq,
  number: `000000000${seq}`,
  counterpartyId: id,
  counterpartyName: `Клиент ${id}`,
  fields: f,
});
const declarant: ViesDeclarant = {
  personalId: '0000000000',
  name: 'Иван Иванов Иванов',
  city: 'София',
  postcode: '1000',
  address: 'ул. Тестова 1',
  capacity: 'R',
};

describe('viesFromSales', () => {
  it('one row per foreign VAT number: к3 ВОД (02-15), к4 тристранни (02-25), к5 услуги (02-17)', () => {
    const v = viesFromSales([
      rec(1, 'DE000000001', { '02-15': '1000.00' }),
      rec(2, 'AT000000002', { '02-17': '300.00' }),
      rec(3, 'de 000000001', { '02-15': '-100.00', '02-25': '50.00' }), // credit note and a triangular one
      rec(4, 'BG000000000', { '02-11': '500.00' }), // domestic: not in VIES
    ]);
    expect(v.problems).toEqual([]);
    expect(v.rows.map((r) => [r.line, r.vatNumber, r.goods, r.triangular, r.services])).toEqual([
      [1, 'AT000000002', '0.00', '0.00', '300.00'],
      [2, 'DE000000001', '900.00', '50.00', '0.00'],
    ]);
    expect([v.total, v.totalGoods]).toEqual(['1250.00', '900.00']);
  });

  it('a VIES supply without a VAT number of another member state is a problem', () => {
    const v = viesFromSales([
      rec(1, '000000000', { '02-15': '10.00' }),
      rec(2, 'BG000000000', { '02-17': '10.00' }),
    ]);
    expect(v.rows).toEqual([]);
    expect(v.problems).toHaveLength(2);
    expect(v.problems[0]).toMatch(/№ 1 \(0000000001\)/);
  });
});

describe('VIES.TXT', () => {
  it('sections in order with the lengths of the tables; period mm/yyyy; CR LF', () => {
    const v = viesFromSales([rec(1, 'DE000000001', { '02-15': '1000.00' })]);
    const text = viesFile(
      '2026-12-01',
      { vatNumber: 'BG000000000', name: 'Тест ООД', address: 'гр. София' },
      declarant,
      v,
    );
    const lines = text.split('\r\n');
    expect(lines.map((l) => l.slice(0, 3))).toEqual(['VHR', 'VDR', 'VTR', 'TTR', 'VIR']);
    expect(lines.map((l) => l.length)).toEqual(
      (['VHR', 'VDR', 'VTR', 'TTR', 'VIR'] as const).map(sectionLength),
    );
    expect(sectionLength('VHR')).toBe(3 + 7 + 5);
    expect(sectionLength('VIR')).toBe(3 + 5 + 15 + 12 * 3 + 7);
    expect(lines[0]).toBe('VHR12/2026    1');
    expect(lines[3]).toBe(`TTR${'1000.00'.padStart(12)}${'1000.00'.padStart(12)}`);
    expect(lines[4]!.slice(3, 23)).toBe('    1DE000000001    ');
    expect(lines[1]!.at(-1)).toBe('R');
    expect(encodeCp1251(text)).toHaveLength(text.length);
  });

  it('the submitter is checked first, and the messages never repeat the personal ID', () => {
    const bad = { ...declarant, personalId: '12 34', postcode: '10' };
    const p = declarantProblems(bad);
    expect(p).toHaveLength(2);
    expect(p.join(' ')).not.toContain('12 34');
    expect(() =>
      viesFile('2026-12-01', { vatNumber: 'BG1', name: 'x', address: 'y' }, bad, viesFromSales([])),
    ).toThrow(FieldError);
  });
});
