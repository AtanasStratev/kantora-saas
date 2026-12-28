/** Rows of a long table on one page of the screen (ADR-0070). Files always have them all. */
export const PAGE_ROWS = 500;

export type Page<T> = {
  rows: T[];
  /** From 1. */
  page: number;
  pages: number;
  /** Places of the first and the last row shown, from 1; 0 if there are none. */
  first: number;
  last: number;
  total: number;
};

/** One page of `all`. `wanted` is the text from the address: anything else is page 1. */
export function pageOf<T>(all: readonly T[], wanted: unknown, size = PAGE_ROWS): Page<T> {
  const pages = Math.max(1, Math.ceil(all.length / size));
  const n = typeof wanted === 'string' && /^\d{1,9}$/.test(wanted) ? Number(wanted) : 1;
  const page = Math.min(Math.max(n, 1), pages);
  const start = (page - 1) * size;
  const rows = all.slice(start, start + size);
  return {
    rows,
    page,
    pages,
    first: rows.length ? start + 1 : 0,
    last: start + rows.length,
    total: all.length,
  };
}
