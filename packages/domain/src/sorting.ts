/**
 * Bulgarian order for lists. One Collator for all: `localeCompare(b, 'bg', { numeric: true })`
 * makes a new one at every comparison, about 45 times slower on 30 000 rows (ADR-0070).
 */
const codes = new Intl.Collator('bg', { numeric: true });
const names = new Intl.Collator('bg');

/** Codes and numbers of documents: 9 before 10. */
export const compareCodes = (a: string, b: string): number => codes.compare(a, b);
export const compareNames = (a: string, b: string): number => names.compare(a, b);
