import { describe, expect, it } from 'vitest';
import { pageOf } from './paging';

const rows = Array.from({ length: 11 }, (_, i) => i + 1);

describe('pageOf', () => {
  it('shows every row on exactly one page', () => {
    const seen = ['1', '2', '3'].flatMap((p) => pageOf(rows, p, 5).rows);
    expect(seen).toEqual(rows);
  });
  it('says which rows are shown', () => {
    expect(pageOf(rows, '3', 5)).toEqual({
      rows: [11],
      page: 3,
      pages: 3,
      first: 11,
      last: 11,
      total: 11,
    });
  });
  it('a full last page is not followed by an empty one', () => {
    expect(pageOf(rows.slice(0, 10), '9', 5)).toMatchObject({
      page: 2,
      pages: 2,
      first: 6,
      last: 10,
    });
  });
  it.each([undefined, '', '0', '-1', '1.5', 'x', ['2'], '99999999999'])(
    'takes %j as page 1',
    (w) => {
      expect(pageOf(rows, w, 5).page).toBe(1);
    },
  );
  it('a page after the end is the last one', () => {
    expect(pageOf(rows, '99', 5).page).toBe(3);
  });
  it('an empty table is one empty page', () => {
    expect(pageOf([], '2', 5)).toEqual({
      rows: [],
      page: 1,
      pages: 1,
      first: 0,
      last: 0,
      total: 0,
    });
  });
});
