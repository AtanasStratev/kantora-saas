const MONTHS = [
  'януари',
  'февруари',
  'март',
  'април',
  'май',
  'юни',
  'юли',
  'август',
  'септември',
  'октомври',
  'ноември',
  'декември',
];

/** "2026-03-01" → "март 2026". */
export const monthLabel = (iso: string) =>
  `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/** The first days of `count` months, starting with the month of the date. */
export function monthsFrom(date: string, count: number): string[] {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1;
  return Array.from({ length: count }, (_, k) =>
    new Date(Date.UTC(y, m + k, 1)).toISOString().slice(0, 10),
  );
}
