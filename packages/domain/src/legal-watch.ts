/**
 * Which legal parameters must be renewed and what is still missing for a year (ADR-0076,
 * docs/runbooks/law-changes.md). Pure and without imports: `scripts/legal-check.mjs` loads it
 * directly.
 *
 * - `yearly`: the law sets the value anew for every year (the budgets, the minimum wage, the
 *   calendar). Each version ends with its year, so a new year never starts with an old value.
 * - `lasting`: in force until the law changes; the text is compared again once a year.
 * - `past`: belongs to closed periods and is not renewed.
 */
export type Renewal = 'yearly' | 'lasting' | 'past';
type Entry = { label: string; renewal: Renewal };

const yearly = (label: string): Entry => ({ label, renewal: 'yearly' });
const lasting = (label: string): Entry => ({ label, renewal: 'lasting' });
const past = (label: string): Entry => ({ label, renewal: 'past' });

/** Every key of `legal_parameter`; an integration test fails when one is not here. */
export const LEGAL_PARAMETERS: Record<string, Entry> = {
  min_wage_monthly: yearly('Минимална месечна работна заплата (евро)'),
  min_wage_hourly: yearly('Минимална часова работна заплата (евро)'),
  max_insurable_income: yearly('Максимален месечен осигурителен доход (евро)'),
  min_insurable_income_self_insured: yearly(
    'Минимален осигурителен доход за самоосигуряващи се (евро)',
  ),
  min_insurable_income_table: yearly(
    'Минимален осигурителен доход по дейности и групи професии (евро)',
  ),
  work_accident_rate_table: yearly(
    'Вноска за „Трудова злополука и професионална болест“ по КИД-2025 (%)',
  ),
  guaranteed_claims_rate: yearly('Вноска за „Гарантирани вземания“ (%)'),
  health_contribution_rate: yearly('Здравноосигурителна вноска (%)'),
  non_working_days: yearly('Неработни дни (празници и неприсъствени дни)'),

  social_contribution_rates: lasting('Осигурителни вноски на работодател и служител (%)'),
  sick_pay_employer_days: lasting('Болничен: работни дни за сметка на работодателя'),
  sick_pay_employer_percent: lasting('Болничен: обезщетение от работодателя (%)'),
  annual_leave_min_days: lasting('Основен платен годишен отпуск, най-малко (работни дни)'),
  unpaid_leave_service_days: lasting('Неплатен отпуск, признат за стаж (работни дни в годината)'),
  income_tax_rate: lasting('Данък върху доходите на физическите лица (%)'),
  civil_contract_expense_rate: lasting('Нормативно признати разходи по граждански договор (%)'),
  tax_relief_children_annual: lasting('Облекчение за деца, годишно (евро)'),
  tax_relief_children_monthly: lasting('Облекчение за деца, месечно при работодателя (евро)'),
  tax_relief_disabled_child_annual: lasting('Облекчение за дете с увреждане, годишно (евро)'),
  tax_relief_disability_annual: lasting('Облекчение за намалена работоспособност, годишно (евро)'),
  tax_relief_voluntary_percent: lasting('Облекчение за доброволно осигуряване, до (%)'),
  tax_relief_donation_general_percent: lasting('Облекчение за дарения, до (%)'),
  tax_relief_donation_culture_percent: lasting('Облекчение за дарения за култура, до (%)'),
  tax_relief_donation_health_fund_percent: lasting(
    'Облекчение за дарения за лечение (НЗОК, асистирана репродукция), до (%)',
  ),
  tax_relief_donation_total_percent: lasting('Облекчение за дарения, общо до (%)'),

  vat_rate_standard: lasting('ДДС: стандартна ставка (%)'),
  vat_rate_reduced_9: lasting('ДДС: намалена ставка (%)'),
  vat_rate_zero: lasting('ДДС: нулева ставка (%)'),
  vat_acquisition_chargeable_day: lasting(
    'ДДС: ден от следващия месец, на който данъкът при ВОП става изискуем',
  ),
  vat_protocol_issue_days: lasting('ДДС: срок за издаване на протокол (дни)'),
  vat_reverse_charge_annex2_part2: lasting(
    'ДДС: обратно начисляване за зърно и технически култури (1 = прилага се)',
  ),

  corporate_tax_rate: lasting('Корпоративен данък (%)'),
  tax_loss_carry_years: lasting('Пренасяне на данъчна загуба (години)'),
  tax_loss_offset_percent: lasting('Приспадане на загуба, до (% от печалбата)'),
  tax_asset_threshold_eur: lasting('Праг за данъчен дълготраен актив (евро)'),
  tax_depreciation_norm_cat1: lasting('Данъчна амортизация, категория I (%)'),
  tax_depreciation_norm_cat2: lasting('Данъчна амортизация, категория II (%)'),
  tax_depreciation_norm_cat2_initial_investment: lasting(
    'Данъчна амортизация, категория II при първоначална инвестиция (%)',
  ),
  tax_depreciation_norm_cat3: lasting('Данъчна амортизация, категория III (%)'),
  tax_depreciation_norm_cat4: lasting('Данъчна амортизация, категория IV (%)'),
  tax_depreciation_norm_cat4_listed_software: lasting(
    'Данъчна амортизация, категория IV: софтуер и техника по списъка (%)',
  ),
  tax_depreciation_norm_cat5: lasting('Данъчна амортизация, категория V (%)'),
  tax_depreciation_norm_cat5_electric: lasting(
    'Данъчна амортизация, категория V: електрически автомобили (%)',
  ),
  tax_depreciation_norm_cat6_max: lasting('Данъчна амортизация, категория VI, най-много'),
  tax_depreciation_norm_cat7: lasting('Данъчна амортизация, категория VII (%)'),
  tax_depreciation_ai_assets: lasting('Данъчна амортизация: техника за изкуствен интелект'),
  financial_statements_unit: lasting('Мерна единица на финансовите отчети'),

  cash_payment_limit_bgn: lasting('Праг за плащане в брой (лева)'),
  cash_payment_limit_dividend_bgn: lasting('Праг за дивидент в брой (лева)'),
  eur_bgn_conversion_rate: lasting('Фиксиран курс лев/евро (лева за 1 евро)'),

  bgn_per_eur_currency_board: past(
    'Курс на лева към еврото при паричния съвет (за сделки в евро до 2025 г.)',
  ),
  tax_asset_threshold_bgn: past('Праг за данъчен дълготраен актив до 2026 г. (лева)'),
};

export type ParameterVersion = {
  key: string;
  validFrom: string; // YYYY-MM-DD
  validTo: string | null; // inclusive
  verifiedAt: string;
};

export type YearCoverage = {
  year: number;
  /** `yearly` keys without a value for some day of the year. */
  missing: string[];
  /** `lasting` keys whose last version ends before the end of the year. */
  ending: { key: string; on: string }[];
};

const nextDay = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The first day in [from, to] without a version, or null when the whole span is covered. */
function firstGap(versions: readonly ParameterVersion[], from: string, to: string): string | null {
  let day = from;
  while (day <= to) {
    const at = day;
    const v = versions.find((x) => x.validFrom <= at && (x.validTo === null || at <= x.validTo));
    if (!v) return day;
    if (v.validTo === null) return null;
    day = nextDay(v.validTo);
  }
  return null;
}

export function yearCoverage(rows: readonly ParameterVersion[], year: number): YearCoverage {
  const out: YearCoverage = { year, missing: [], ending: [] };
  const [from, to] = [`${year}-01-01`, `${year}-12-31`];
  for (const [key, { renewal }] of Object.entries(LEGAL_PARAMETERS)) {
    const versions = rows.filter((r) => r.key === key);
    if (renewal === 'yearly' && firstGap(versions, from, to) !== null) out.missing.push(key);
    if (renewal === 'lasting') {
      const last = versions.reduce<ParameterVersion | null>(
        (a, b) => (a === null || b.validFrom > a.validFrom ? b : a),
        null,
      );
      if (last === null) out.missing.push(key);
      else if (last.validTo !== null && last.validTo <= to)
        out.ending.push({ key, on: last.validTo });
    }
  }
  return out;
}

/** Values in force today whose text was last compared more than a year ago. */
export function toRecheck(rows: readonly ParameterVersion[], today: string): string[] {
  const yearAgo = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
  return [
    ...new Set(
      rows
        .filter(
          (r) =>
            LEGAL_PARAMETERS[r.key]?.renewal === 'lasting' &&
            r.validFrom <= today &&
            (r.validTo === null || today <= r.validTo) &&
            r.verifiedAt < yearAgo,
        )
        .map((r) => r.key),
    ),
  ];
}

export const parameterLabel = (key: string) => LEGAL_PARAMETERS[key]?.label ?? key;
