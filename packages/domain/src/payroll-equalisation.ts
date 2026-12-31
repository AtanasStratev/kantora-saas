/**
 * Annual tax equalisation by the employer (ЗДДФЛ, чл. 49; docs/phase7-plan.md step 11,
 * ADR-0051). Pure; the rates come from `legal_parameter`.
 *
 * Texts (docs/legal/payroll/ZDDFL-lex-bg-2026-12-18.txt):
 * - чл. 49, ал. 1: by 31 January the employer of the main labour contract on 31 December
 *   computes the annual tax base (чл. 25, ал. 1: labour income less the mandatory
 *   contributions) and the annual tax.
 * - ал. 2: income from another employer is included when the person gives the certificate
 *   under чл. 45 (служебна бележка).
 * - ал. 3 and 4: the base is reduced by the reliefs under чл. 19 and 22 (when withheld by the
 *   employer) and чл. 18, 20, 22в, 22г, if the documents were given between 30 November and
 *   31 December together with the declaration under ал. 4, т. 9.
 * - чл. 19, ал. 1: voluntary pension up to 10 %, voluntary health and life insurance up to
 *   10 % of the base; чл. 20: contributions under КСО, чл. 9а, no limit; чл. 22, ал. 1–2:
 *   donations up to 5 %, 15 % (culture) and 50 % (НЗОК, Център за асистирана репродукция),
 *   not more than 65 % in total.
 * - чл. 48, ал. 1: tax 10 % of the base; ал. 5–6 of чл. 49: the difference to the tax withheld
 *   is withheld from or refunded to the person by 31 January.
 * The fixed amounts of чл. 18 (disability), 22в (children) and 22г (child with a disability)
 * are parameters by year (for 2026: ЗДБРБ 2026, ПЗР § 3, and the ЗДДФЛ text until 31.12.2026);
 * a year without them refuses those reliefs instead of guessing.
 */
import Decimal from 'decimal.js';
import { z } from 'zod';
import { formatAmount } from './input-format';
import { childReliefRefs, type PayLine } from './payroll-calc';
import { roundHalfUp, toMoneyString } from './rounding';

const Money = z.string().regex(/^\d+(\.\d{1,2})?$/);
const Optional = z.union([Money, z.literal('')]);

/** What the person gave the employer (encrypted in the database). */
export const EqualisationInput = z.object({
  otherEmployerBase: Optional,
  otherEmployerTax: Optional,
  voluntaryPension: Optional,
  voluntaryHealthLife: Optional,
  retirementContributions: Optional,
  donationsGeneral: Optional,
  donationsCulture: Optional,
  donationsHealthFund: Optional,
  disability: z.boolean(),
  children: z.number().int().min(0).max(3),
  disabledChildren: z.number().int().min(0).max(9),
  /** Date the relief documents were given (чл. 49, ал. 4), YYYY-MM-DD or ''. */
  documentsOn: z.union([z.iso.date(), z.literal('')]),
  /** The declaration under чл. 49, ал. 4, т. 9 was given. */
  publicDebtsDeclared: z.boolean(),
});
export type EqualisationInput = z.infer<typeof EqualisationInput>;

export const EMPTY_EQUALISATION_INPUT: EqualisationInput = {
  otherEmployerBase: '',
  otherEmployerTax: '',
  voluntaryPension: '',
  voluntaryHealthLife: '',
  retirementContributions: '',
  donationsGeneral: '',
  donationsCulture: '',
  donationsHealthFund: '',
  disability: false,
  children: 0,
  disabledChildren: 0,
  documentsOn: '',
  publicDebtsDeclared: false,
};

export type EqualisationParams = {
  incomeTaxRate: string;
  voluntaryCapPercent: string;
  donationGeneralPercent: string;
  donationCulturePercent: string;
  donationHealthFundPercent: string;
  donationTotalPercent: string;
  /** Annual amounts by year; absent when the text for the year is not in docs/legal. */
  disabilityRelief?: string;
  childRelief?: { one: string; two: string; three: string };
  disabledChildRelief?: string;
};

export type EqualisationResult = {
  annualBase: string;
  reliefs: string;
  reducedBase: string;
  annualTax: string;
  withheld: string;
  /** > 0: withheld from the person (ал. 5); < 0: refunded (ал. 6). */
  difference: string;
  lines: PayLine[];
  notes: string[];
};

export class EqualisationError extends Error {}

const d = (v: string) => new Decimal(v === '' ? 0 : v);
const pct = (base: Decimal, rate: string) => roundHalfUp(base.times(rate).dividedBy(100));
const bg = (v: string) => new Decimal(v).toString().replace('.', ',');
const eur = (v: Decimal) => `${formatAmount(v)} €`;

export function calculateEqualisation(
  year: number,
  own: { base: string; tax: string; advanceChildRelief?: string },
  input: EqualisationInput,
  p: EqualisationParams,
): EqualisationResult {
  const lines: PayLine[] = [];
  const notes: string[] = [];
  const line = (code: string, label: string, amount: Decimal, basis: string) =>
    lines.push({ code, label, amount: toMoneyString(amount), basis });

  const ownBase = d(own.base);
  const otherBase = d(input.otherEmployerBase);
  const base = ownBase.plus(otherBase);
  line(
    'own_base',
    'Данъчна основа при нас',
    ownBase,
    'ЗДДФЛ, чл. 25, ал. 1: сбор от месечните основи',
  );
  if (!otherBase.isZero() || input.otherEmployerTax !== '') {
    line(
      'other_base',
      'Данъчна основа при друг работодател',
      otherBase,
      'ЗДДФЛ, чл. 49, ал. 2: по служебна бележка по чл. 45',
    );
  }
  line('annual_base', 'Годишна данъчна основа', base, 'ЗДДФЛ, чл. 49, ал. 1 и 2');

  const asked =
    [
      input.voluntaryPension,
      input.voluntaryHealthLife,
      input.retirementContributions,
      input.donationsGeneral,
      input.donationsCulture,
      input.donationsHealthFund,
    ].some((x) => !d(x).isZero()) ||
    input.disability ||
    input.children > 0 ||
    input.disabledChildren > 0;
  let reliefs = new Decimal(0);
  if (asked) {
    const docs = input.documentsOn;
    const inTime = docs !== '' && docs >= `${year}-11-30` && docs <= `${year}-12-31`;
    if (!inTime || !input.publicDebtsDeclared) {
      notes.push(
        !inTime
          ? 'Облекченията не се ползват: документите не са дадени между 30 ноември и 31 декември (ЗДДФЛ, чл. 49, ал. 4).'
          : 'Облекченията не се ползват: няма декларация по чл. 49, ал. 4, т. 9.',
      );
    } else {
      const capped = (code: string, label: string, asked: Decimal, cap: Decimal, basis: string) => {
        if (asked.isZero()) return new Decimal(0);
        const v = Decimal.min(asked, cap);
        line(
          code,
          label,
          v,
          asked.greaterThan(cap) ? `${basis}; заявени ${eur(asked)}, до ${eur(cap)}` : basis,
        );
        return v;
      };
      const cap = pct(base, p.voluntaryCapPercent);
      reliefs = reliefs
        .plus(
          capped(
            'relief_pension',
            'Доброволно пенсионно осигуряване',
            d(input.voluntaryPension),
            cap,
            `ЗДДФЛ, чл. 19, ал. 1: до ${bg(p.voluntaryCapPercent)} %`,
          ),
        )
        .plus(
          capped(
            'relief_health_life',
            'Доброволно здравно осигуряване и застраховка „Живот“',
            d(input.voluntaryHealthLife),
            cap,
            `ЗДДФЛ, чл. 19, ал. 1: до ${bg(p.voluntaryCapPercent)} %`,
          ),
        );
      const kso = d(input.retirementContributions);
      if (!kso.isZero()) {
        line(
          'relief_retirement',
          'Вноски за осигурителен стаж (КСО, чл. 9а)',
          kso,
          'ЗДДФЛ, чл. 20',
        );
        reliefs = reliefs.plus(kso);
      }
      const g = capped(
        'relief_donation',
        'Дарения',
        d(input.donationsGeneral),
        pct(base, p.donationGeneralPercent),
        `ЗДДФЛ, чл. 22, ал. 1, т. 1: до ${bg(p.donationGeneralPercent)} %`,
      );
      const c = capped(
        'relief_donation_culture',
        'Дарения за културата',
        d(input.donationsCulture),
        pct(base, p.donationCulturePercent),
        `ЗДДФЛ, чл. 22, ал. 1, т. 2: до ${bg(p.donationCulturePercent)} %`,
      );
      const h = capped(
        'relief_donation_nzok',
        'Дарения за НЗОК / Център за асистирана репродукция',
        d(input.donationsHealthFund),
        pct(base, p.donationHealthFundPercent),
        `ЗДДФЛ, чл. 22, ал. 1, т. 3: до ${bg(p.donationHealthFundPercent)} %`,
      );
      const donations = g.plus(c).plus(h);
      const total = pct(base, p.donationTotalPercent);
      if (donations.greaterThan(total)) {
        line(
          'relief_donation_cap',
          'Над общата граница за дарения',
          donations.minus(total).negated(),
          `ЗДДФЛ, чл. 22, ал. 2: общо до ${bg(p.donationTotalPercent)} %`,
        );
      }
      reliefs = reliefs.plus(Decimal.min(donations, total));
      const missing = (what: string) =>
        new EqualisationError(
          `Облекчението ${what} за ${year} г. не може да се изчисли: в docs/legal няма текста на ЗДДФЛ в сила за ${year} г. с размера му.`,
        );
      if (input.disability) {
        if (!p.disabilityRelief) throw missing('за намалена работоспособност (чл. 18)');
        line(
          'relief_disability',
          'Намалена работоспособност',
          d(p.disabilityRelief),
          'ЗДДФЛ, чл. 18, ал. 1',
        );
        reliefs = reliefs.plus(p.disabilityRelief);
      }
      if (input.children > 0) {
        if (!p.childRelief) throw missing('за деца (чл. 22в)');
        const v =
          input.children === 1
            ? p.childRelief.one
            : input.children === 2
              ? p.childRelief.two
              : p.childRelief.three;
        line(
          'relief_children',
          `Деца (${input.children === 3 ? '3 и повече' : input.children})`,
          d(v),
          'ЗДДФЛ, чл. 22в, ал. 1',
        );
        reliefs = reliefs.plus(v);
      }
      if (input.disabledChildren > 0) {
        if (!p.disabledChildRelief) throw missing('за дете с увреждане (чл. 22г)');
        const v = d(p.disabledChildRelief).times(input.disabledChildren);
        line(
          'relief_disabled_child',
          `Дете с увреждане (${input.disabledChildren})`,
          v,
          'ЗДДФЛ, чл. 22г, ал. 1',
        );
        reliefs = reliefs.plus(v);
      }
    }
  }
  const advance = d(own.advanceChildRelief ?? '');
  if (!advance.isZero()) {
    notes.push(
      `Ползвано авансово облекчение за деца ${eur(advance)} (${childReliefRefs(year).amount}). ` +
        (lines.some((l) => l.code === 'relief_children' || l.code === 'relief_disabled_child')
          ? 'Годишното облекчение е приложено.'
          : 'Без годишното облекчение (данни и документи) данъкът върху него се удържа при изравняването.'),
    );
  }
  const applied = Decimal.min(reliefs, base);
  if (reliefs.greaterThan(base)) {
    notes.push('Облекченията надхвърлят основата; ползват се до нейния размер.');
  }
  const reduced = base.minus(applied);
  if (!applied.isZero()) {
    line('reduced_base', 'Основа след облекченията', reduced, 'ЗДДФЛ, чл. 49, ал. 3');
  }
  const tax = pct(reduced, p.incomeTaxRate);
  line('annual_tax', 'Годишен данък', tax, `ЗДДФЛ, чл. 48, ал. 1: ${bg(p.incomeTaxRate)} %`);
  const withheld = d(own.tax).plus(d(input.otherEmployerTax));
  line(
    'withheld',
    'Удържан авансов данък',
    withheld,
    'ЗДДФЛ, чл. 42 (при нас и по служебната бележка)',
  );
  const diff = tax.minus(withheld);
  line(
    diff.isNegative() ? 'refund' : 'withhold',
    diff.isNegative() ? 'За възстановяване на лицето' : 'За удържане от лицето',
    diff.abs(),
    diff.isNegative() ? 'ЗДДФЛ, чл. 49, ал. 6: до 31 януари' : 'ЗДДФЛ, чл. 49, ал. 5: до 31 януари',
  );
  return {
    annualBase: toMoneyString(base),
    reliefs: toMoneyString(applied),
    reducedBase: toMoneyString(reduced),
    annualTax: toMoneyString(tax),
    withheld: toMoneyString(withheld),
    difference: toMoneyString(diff),
    lines,
    notes,
  };
}
