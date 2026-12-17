/**
 * Fixed assets (ДМА/ДНА, Phase 5): constants that come from the text of the law.
 * The categories are those of ЗКПО чл. 55, ал. 1 (docs/legal/assets/ZKPO-lex-bg-2026-12-16.txt);
 * the labels are short forms of the text. The norms themselves are legal parameters in the
 * database (migration 20261217110000), never numbers in the code.
 */
import Decimal from 'decimal.js';
import { convertBgnToEur } from './rounding';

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

/** The currency of the books on a date: leva up to 2025, euro from 2026 (ЗВЕРБ). */
export function bookCurrencyOn(date: string): 'BGN' | 'EUR' {
  return date < '2026-01-01' ? 'BGN' : 'EUR';
}

/**
 * ЗКПО чл. 50, ал. 1 and чл. 51, ал. 1, т. 1, г): a tax depreciable asset has a value
 * "равна или превишава по-ниската стойност от" the company's materiality threshold and the
 * legal threshold. The legal threshold is the parameter for the acquisition date, in its
 * own currency (leva up to 2026 acquisitions, euro from 2027); a lev amount on a euro
 * asset is converted by ЗВЕРБ чл. 11–13 (rounding.ts). The policy threshold is in euro:
 * a lev cost is converted only for that comparison. Equal to the threshold passes.
 */
export function reachesTaxThreshold(input: {
  cost: string;
  currency: 'BGN' | 'EUR';
  legal: { value: string; currency: 'BGN' | 'EUR' };
  policyEur: string | null;
}): boolean {
  const cost = new Decimal(input.cost);
  let legal: Decimal;
  if (input.legal.currency === input.currency) legal = new Decimal(input.legal.value);
  else if (input.legal.currency === 'BGN') legal = convertBgnToEur(input.legal.value);
  else throw new Error('A euro threshold applies only to euro assets.');
  if (cost.gte(legal)) return true;
  if (input.policyEur === null) return false;
  const costEur = input.currency === 'EUR' ? cost : convertBgnToEur(input.cost);
  return costEur.gte(input.policyEur);
}

/** Which maximum of ЗКПО чл. 55 applies (ал. 2, 3, 7, 8). */
export type TaxBasis = 'standard' | 'initial_investment' | 'listed_software' | 'electric_car';
export const TAX_BASIS_LABEL: Record<TaxBasis, string> = {
  standard: 'норма на категорията (ал. 2)',
  initial_investment: 'първоначална инвестиция, кат. II (ал. 3)',
  listed_software: 'софтуер по списъка на ЗДДС, кат. IV (ал. 7)',
  electric_car: 'електрически автомобил, кат. V (ал. 8)',
};
/** The category each special basis belongs to. */
export const TAX_BASIS_CATEGORY: Record<TaxBasis, TaxCategory | null> = {
  standard: null,
  initial_investment: 2,
  listed_software: 4,
  electric_car: 5,
};

/** The kinds of change of an asset (ADR-0034), as the interface names them. */
export const ASSET_CHANGE_LABEL = {
  improvement: 'Последващ разход (подобрение)',
  revision: 'Нов полезен живот или остатъчна стойност',
  suspend: 'Спиране (изведен от употреба)',
  resume: 'Възобновяване (върнат в употреба)',
  tax_rate: 'Данъчна норма за година',
} as const;

/** How an asset leaves the books (СС 16, т. 11; Phase 5 step 7, ADR-0035). */
export const DISPOSAL_KIND_LABEL = {
  sale: 'Продажба',
  scrap: 'Бракуване',
  shortage: 'Липса',
} as const;
