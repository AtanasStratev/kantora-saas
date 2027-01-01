import type { CashOrderRow, FixedAsset, VatDocumentRow } from '@kantora/db';
import { readListQuery, type ListDef } from '@kantora/domain';
import { describe, expect, it } from 'vitest';
import { assertTable } from '../export/table';
import * as defs from './defs';
import { listFile } from './table';

const ALL = Object.values(defs).flatMap((d) =>
  typeof d === 'object' && 'columns' in d ? [d as unknown as ListDef<unknown>] : [],
);
// Other parameters in the address of a page or a file.
const TAKEN = 'q from to min max sort page scope hide format id desk group edit'.split(' ');
const sheet = { title: 'Т', subtitle: 'С', fileName: 'f', sheetName: 'S' };

describe('the lists', () => {
  it('each has one definition', () => {
    expect(ALL.map((d) => d.id).sort()).toEqual([...defs.LIST_IDS].sort());
  });

  it.each(ALL.map((d) => [d.id, d] as const))('%s is well formed', (_id, d) => {
    const keys = d.columns.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(k).toMatch(/^[a-z]{1,20}$/); // as saveHiddenColumns accepts
    expect(d.columns.filter((c) => c.fixed)).toHaveLength(1);
    // The word „Общо“ needs a column before the first sum, whatever is hidden.
    const firstTotal = d.columns.findIndex((c) => c.total);
    if (firstTotal >= 0) {
      expect(d.columns.findIndex((c) => c.fixed)).toBeLessThan(firstTotal);
    }
    const choices = (d.choices ?? []).map((c) => c.key);
    expect(new Set(choices).size).toBe(choices.length);
    expect(choices.filter((k) => TAKEN.includes(k))).toEqual([]);
    if (d.dateKey) expect(keys).toContain(d.dateKey);
    // An IBAN and a part of ЕГН must not get into an address.
    for (const c of d.columns.filter((x) => /IBAN|ЕГН/.test(x.header)))
      expect(c.noSearch).toBe(true);
  });
});

const vat = (x: Partial<VatDocumentRow>): VatDocumentRow => ({
  id: '1',
  direction: 'purchase',
  kind: 'invoice',
  number: '1',
  issue_date: '2027-01-05',
  tax_event_date: '2027-01-05',
  counterparty: 'Алфа ООД',
  net: '100.00',
  vat: '20.00',
  entry_id: 'e',
  entry_number: 1,
  annulled: false,
  ...x,
});

describe('the file of a list', () => {
  const rows = [
    vat({}),
    vat({ kind: 'credit_note', number: '2', net: '30.00', vat: '6.00' }),
    vat({ kind: 'protocol', number: '3', annulled: true }),
    vat({ direction: 'sale', number: '4', counterparty: 'Бета АД', net: '500.00', vat: '100.00' }),
  ];
  const file = (params: Record<string, string>, hidden: string[] = []) => {
    const t = listFile(defs.vatList, rows, readListQuery(defs.vatList, params), hidden, sheet);
    assertTable(t);
    return t;
  };

  it('a credit note takes away, an annulled protocol is not counted', () => {
    const t = file({});
    expect(t.rows.map((r) => r.slice(4, 6))).toEqual([
      ['100.00', '20.00'],
      ['-30.00', '-6.00'],
      ['100.00', '20.00'],
      ['500.00', '100.00'],
      ['70.00', '14.00'],
      ['500.00', '100.00'],
    ]);
    expect(t.rows[2]?.[1]).toMatch(/\(анулиран\)$/);
    expect(t.rows[4]?.slice(0, 2)).toEqual(['Общо', 'покупки']);
    expect(t.strong).toEqual([4, 5]);
    expect(t.total).toBeUndefined();
    expect(t.subtitle).toBe('С');
  });

  it('has only the rows found and the columns shown, and says so', () => {
    const t = file({ q: 'бета', sort: '-net' }, ['direction', 'entry', 'vat']);
    expect(t.columns.map((c) => c.header)).toEqual(['Документ', 'Дата', 'Контрагент', 'Основа']);
    expect(t.rows).toEqual([[expect.stringContaining('№ 4'), '05.01.2027', 'Бета АД', '500.00']]);
    expect(t.total).toEqual(['Общо', '', 'продажби', '500.00']);
    expect(t.subtitle).toBe('С · търсене „бета“ · 1 от 4 реда');
  });

  it('leva and euro are never added together', () => {
    const asset = (currency: 'BGN' | 'EUR', cost: string, disposedOn: string | null = null) =>
      ({
        id: cost,
        inventoryNo: cost,
        name: 'Актив',
        groupName: 'Г',
        acquisitionDate: '2025-01-01',
        putInUseDate: null,
        cost,
        currency,
        usefulLifeMonths: 24,
        taxCategory: null,
        disposedOn,
      }) as unknown as FixedAsset;
    const assets = [
      asset('BGN', '10.00'),
      asset('EUR', '5.00'),
      asset('EUR', '7.00', '2026-02-01'),
    ];
    const t = listFile(defs.assetList, assets, readListQuery(defs.assetList, {}), [], sheet);
    assertTable(t);
    expect(t.rows.slice(3).map((r) => [r[1], r[5]])).toEqual([
      ['в BGN (без отписаните)', '10.00'],
      ['в EUR (без отписаните)', '5.00'],
    ]);
  });

  it('receipts and payments are summed apart', () => {
    const order = (kind: 'receipt' | 'payment', amount: string, status = 'posted') =>
      ({
        id: amount,
        kind,
        number: 1,
        orderDate: '2027-01-02',
        personName: 'Лице',
        basis: 'Б',
        amount,
        status,
        entryNumber: 1,
      }) as CashOrderRow;
    const t = listFile(
      defs.cashList,
      [order('receipt', '9.00'), order('payment', '4.00'), order('payment', '3.00', 'annulled')],
      readListQuery(defs.cashList, {}),
      [],
      sheet,
    );
    expect(t.total?.slice(4, 6)).toEqual(['9.00', '4.00']);
  });
});
