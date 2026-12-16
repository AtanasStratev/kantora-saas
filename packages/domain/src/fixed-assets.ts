/**
 * Fixed assets (ДМА/ДНА, Phase 5): constants that come from the text of the law.
 * The categories are those of ЗКПО чл. 55, ал. 1 (docs/legal/assets/ZKPO-lex-bg-2026-12-16.txt);
 * the labels are short forms of the text. The norms themselves are legal parameters in the
 * database (migration 20261217110000), never numbers in the code.
 */
export const TAX_CATEGORIES = [1, 2, 3, 4, 5, 6, 7] as const;
export type TaxCategory = (typeof TAX_CATEGORIES)[number];

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'] as const;

export const TAX_CATEGORY_LABEL: Record<TaxCategory, string> = {
  1: 'масивни сгради, съоръжения, преносители на енергия, съобщителни линии',
  2: 'машини, производствено оборудване, апаратура',
  3: 'транспортни средства без автомобили; покритие на пътища и писти',
  4: 'компютри, периферия, софтуер и право на ползване, мобилни телефони',
  5: 'автомобили',
  6: 'активи с ограничен срок на ползване по договор',
  7: 'всички останали амортизируеми активи',
};

export function taxCategoryRoman(c: TaxCategory): string {
  return ROMAN[c - 1] ?? String(c);
}

export function isTaxCategory(n: unknown): n is TaxCategory {
  return typeof n === 'number' && (TAX_CATEGORIES as readonly number[]).includes(n);
}

export type AssetKind = 'tangible' | 'intangible';
export const ASSET_KIND_LABEL: Record<AssetKind, string> = {
  tangible: 'Материални (ДМА)',
  intangible: 'Нематериални (ДНА)',
};

/** ЗКПО чл. 58, ал. 1: the month the asset is put in use, or the next one. */
export type TaxStart = 'same_month' | 'next_month';
export const TAX_START_LABEL: Record<TaxStart, string> = {
  same_month: 'от месеца на въвеждане',
  next_month: 'от следващия месец',
};

/** "5 г. и 3 мес." for a useful life given in months. */
export function formatUsefulLife(months: number): string {
  const y = Math.floor(months / 12);
  const m = months % 12;
  if (y === 0) return `${m} мес.`;
  return m === 0 ? `${y} г.` : `${y} г. и ${m} мес.`;
}
