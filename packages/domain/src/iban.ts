/**
 * IBAN check by ISO 13616: country code, two check digits, then the account; moved to the
 * end, letters as numbers (A = 10 … Z = 35), the whole number mod 97 must be 1. The
 * length per country is not checked here (no table from memory); the bank's own data is
 * the final check.
 */
export type ParsedIban = { ok: true; value: string } | { ok: false; error: string };

export function parseIban(text: string): ParsedIban {
  const v = text.replace(/[\s-]+/g, '').toUpperCase();
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(v)) {
    return {
      ok: false,
      error: 'IBAN започва с код на държава и две цифри, напр. BG.., до 34 знака.',
    };
  }
  const moved = v.slice(4) + v.slice(0, 4);
  let rest = 0;
  for (const ch of moved) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1
    ? { ok: true, value: v }
    : { ok: false, error: 'Грешна контролна сума на IBAN.' };
}

/** For screens: "BG80 BNBG 9661 1020 3456 78". */
export const formatIban = (iban: string) => iban.replace(/(.{4})/g, '$1 ').trim();
