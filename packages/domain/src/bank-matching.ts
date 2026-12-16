import Decimal from 'decimal.js';

/**
 * Разнасяне (docs/phase4-plan.md step 6, ADR-0027): suggestions that link a bank statement
 * line to the open documents it pays, and the entry that records the payment. Pure rules.
 *
 * An open document is read from the ledger, never from a separate register: the posted
 * lines of the customer or supplier account with the same counterparty and document
 * number, within the fiscal year (opening lines included). Its `flow` is Дт − Кт on that
 * account, which is also the bank movement that settles it: a customer's invoice
 * (Дт > Кт) is settled by money coming in (+), a supplier's (Кт > Дт) by money going
 * out (−). Credit notes simply flip the sign. A line can only settle documents whose
 * flow has the same sign as its amount.
 *
 * The suggestions are a heuristic for the accountant to confirm; nothing is posted
 * without that confirmation.
 */
export type OpenItem = {
  accountId: string;
  counterpartyId: string;
  counterpartyName: string;
  documentNumber: string;
  documentDate: string | null;
  /** Signed: Дт − Кт on the account for this document. Never 0. */
  flow: string;
};

export type MatchReason = 'amount' | 'number' | 'iban' | 'name' | 'all_open' | 'unique_amount';

export const MATCH_REASON_LABEL: Record<MatchReason, string> = {
  amount: 'сумата съвпада',
  number: 'номерът е в основанието',
  iban: 'IBAN на контрагента',
  name: 'името на контрагента',
  all_open: 'всички отворени документи на контрагента',
  unique_amount: 'единственият документ с тази сума',
};

export type Allocation = { item: OpenItem; amount: string };

export type Suggestion = {
  allocations: Allocation[];
  score: number;
  reasons: MatchReason[];
  /** True when the line pays only part of the document. */
  partial: boolean;
};

export type BankLineForMatching = {
  /** Signed: + money in, − money out. */
  amount: string;
  counterpartyName: string;
  description: string;
  reference: string;
  /** Counterparties already linked to this IBAN by earlier confirmed matches. */
  ibanCounterpartyIds: readonly string[];
};

const SCORE = {
  number: 50,
  iban: 40,
  name: 30,
  amount: 35,
  unique_amount: 10,
  all_open: 20,
} as const;

/** A suggestion is shown from this score up: one strong sign or two weaker ones. */
export const MIN_SUGGESTION_SCORE = 40;
const MAX_SUGGESTIONS = 5;

// Legal forms are dropped before names are compared: they say nothing about who paid.
const LEGAL_FORMS = new Set([
  'ООД',
  'ЕООД',
  'АД',
  'ЕАД',
  'ЕТ',
  'СД',
  'КД',
  'КДА',
  'АДСИЦ',
  'OOD',
  'EOOD',
  'AD',
  'EAD',
  'ET',
  'SD',
  'KD',
  'LTD',
  'GMBH',
  'SRL',
  'SA',
]);

// A rough Cyrillic → Latin mapping so that "Доставчик" and "DOSTAVCHIK" compare as one
// name. It only serves matching; it is not the official transliteration.
const LATIN: Record<string, string> = {
  А: 'A',
  Б: 'B',
  В: 'V',
  Г: 'G',
  Д: 'D',
  Е: 'E',
  Ж: 'ZH',
  З: 'Z',
  И: 'I',
  Й: 'Y',
  К: 'K',
  Л: 'L',
  М: 'M',
  Н: 'N',
  О: 'O',
  П: 'P',
  Р: 'R',
  С: 'S',
  Т: 'T',
  У: 'U',
  Ф: 'F',
  Х: 'H',
  Ц: 'TS',
  Ч: 'CH',
  Ш: 'SH',
  Щ: 'SHT',
  Ъ: 'A',
  Ь: 'Y',
  Ю: 'YU',
  Я: 'YA',
};

/** Upper-case words of a name, legal forms dropped, Cyrillic spelled in Latin. */
export function nameTokens(name: string): string[] {
  return name
    .toUpperCase()
    .split(/[^0-9A-ZА-Я]+/u)
    .filter((t) => t.length > 0 && !LEGAL_FORMS.has(t))
    .map((t) => [...t].map((ch) => LATIN[ch] ?? ch).join(''))
    .filter((t) => t.length > 1);
}

/** The names share at least half of the words of the shorter one (and at least one). */
export function namesMatch(a: string, b: string): boolean {
  const ta = new Set(nameTokens(a));
  const tb = new Set(nameTokens(b));
  if (ta.size === 0 || tb.size === 0) return false;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return common > 0 && common * 2 >= Math.min(ta.size, tb.size);
}

const significant = (digits: string) => digits.replace(/^0+/, '');

/**
 * The document number appears in the text. Numbers made of digits are compared without
 * leading zeros ("ф-ра 123" pays № 0000000123) and need at least 3 significant digits,
 * so a day or a month does not count. Other numbers are compared letters and digits only.
 */
export function mentionsNumber(text: string, number: string): boolean {
  const n = number.trim();
  if (/^\d+$/.test(n)) {
    const want = significant(n);
    if (want.length < 3) return false;
    return (text.match(/\d+/g) ?? []).some((t) => significant(t) === want);
  }
  const norm = (s: string) => s.toUpperCase().replace(/[^0-9A-ZА-Я]/gu, '');
  const want = norm(n);
  return want.length >= 3 && norm(text).includes(want);
}

const abs = (v: string) => new Decimal(v).abs();

/** Ranked suggestions for one bank line (best first, at most 5). */
export function suggestMatches(
  line: BankLineForMatching,
  items: readonly OpenItem[],
): Suggestion[] {
  const amount = new Decimal(line.amount);
  if (amount.isZero()) return [];
  const paid = amount.abs();
  const text = `${line.description} ${line.reference}`;
  const candidates = items.filter((i) => new Decimal(i.flow).isPos() === amount.isPos());

  const known = new Map<string, MatchReason>();
  for (const i of candidates) {
    if (known.has(i.counterpartyId)) continue;
    if (line.ibanCounterpartyIds.includes(i.counterpartyId)) known.set(i.counterpartyId, 'iban');
    else if (line.counterpartyName && namesMatch(line.counterpartyName, i.counterpartyName)) {
      known.set(i.counterpartyId, 'name');
    }
  }
  const sameAmount = candidates.filter((i) => abs(i.flow).eq(paid));

  const out: Suggestion[] = [];
  for (const i of candidates) {
    const open = abs(i.flow);
    if (open.lt(paid)) continue;
    const reasons: MatchReason[] = [];
    if (mentionsNumber(text, i.documentNumber)) reasons.push('number');
    const who = known.get(i.counterpartyId);
    if (who) reasons.push(who);
    if (open.eq(paid)) {
      reasons.push('amount');
      if (sameAmount.length === 1) reasons.push('unique_amount');
    } else if (!reasons.includes('number') && !who) {
      continue; // a part payment needs the number or the counterparty
    }
    out.push({
      allocations: [{ item: i, amount: paid.toFixed(2) }],
      score: reasons.reduce((s, r) => s + SCORE[r], 0),
      reasons,
      partial: open.gt(paid),
    });
  }

  // One payment for several documents of the same counterparty.
  const byCounterparty = new Map<string, OpenItem[]>();
  for (const i of candidates) {
    byCounterparty.set(i.counterpartyId, [...(byCounterparty.get(i.counterpartyId) ?? []), i]);
  }
  for (const [cp, list] of byCounterparty) {
    if (list.length < 2) continue;
    const who = known.get(cp);
    const named = list.filter((i) => mentionsNumber(text, i.documentNumber));
    const groups: [OpenItem[], MatchReason][] = [];
    if (named.length >= 2) groups.push([named, 'number']);
    if (who && named.length !== list.length) groups.push([list, 'all_open']);
    for (const [group, why] of groups) {
      const sum = group.reduce((s, i) => s.plus(abs(i.flow)), new Decimal(0));
      if (!sum.eq(paid)) continue;
      const reasons: MatchReason[] = [why, 'amount'];
      if (who) reasons.push(who);
      out.push({
        allocations: sortItems(group).map((i) => ({ item: i, amount: abs(i.flow).toFixed(2) })),
        score: reasons.reduce((s, r) => s + SCORE[r], 0),
        reasons,
        partial: false,
      });
    }
  }

  return out
    .filter((s) => s.score >= MIN_SUGGESTION_SCORE)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.allocations.length - b.allocations.length ||
        (a.allocations[0]?.item.documentDate ?? '').localeCompare(
          b.allocations[0]?.item.documentDate ?? '',
        ),
    )
    .slice(0, MAX_SUGGESTIONS);
}

const sortItems = (list: OpenItem[]) =>
  [...list].sort(
    (a, b) =>
      (a.documentDate ?? '').localeCompare(b.documentDate ?? '') ||
      a.documentNumber.localeCompare(b.documentNumber),
  );

/** What the line settles: documents, and the rest (if any) on another account. */
export type MatchInput = {
  allocations: { item: OpenItem; amount: string }[];
  rest: { accountId: string; amount: string } | null;
};

const MONEY = /^\d{1,15}(\.\d{1,2})?$/;

/** Every amount is positive, no document is paid over its open balance, and the parts add up. */
export function matchProblems(lineAmount: string, input: MatchInput): string[] {
  const p: string[] = [];
  const amount = new Decimal(lineAmount);
  if (input.allocations.length === 0 && !input.rest) {
    p.push('Изберете документ или сметка.');
    return p;
  }
  let sum = new Decimal(0);
  const seen = new Set<string>();
  for (const a of input.allocations) {
    const label = `Документ № ${a.item.documentNumber}`;
    const key = `${a.item.accountId}|${a.item.counterpartyId}|${a.item.documentNumber}`;
    if (seen.has(key)) p.push(`${label} е избран два пъти.`);
    seen.add(key);
    if (!MONEY.test(a.amount) || new Decimal(a.amount).lte(0)) {
      p.push(`${label}: сумата е положително число с до 2 знака след точката.`);
      continue;
    }
    if (new Decimal(a.item.flow).isPos() !== amount.isPos()) {
      p.push(
        `${label} не се плаща с ${amount.isPos() ? 'постъпление' : 'плащане'}: посоката е обратна.`,
      );
    } else if (new Decimal(a.amount).gt(abs(a.item.flow))) {
      p.push(`${label}: сумата е над неплатения остатък ${abs(a.item.flow).toFixed(2)}.`);
    }
    sum = sum.plus(a.amount);
  }
  if (input.rest) {
    if (!MONEY.test(input.rest.amount) || new Decimal(input.rest.amount).lte(0)) {
      p.push('Остатъкът е положително число с до 2 знака след точката.');
    } else sum = sum.plus(input.rest.amount);
    if (!input.rest.accountId) p.push('Изберете сметка за остатъка.');
  }
  if (p.length === 0 && !sum.eq(amount.abs())) {
    p.push(
      `Разнесени са ${sum.toFixed(2)}, а сумата на реда е ${amount.abs().toFixed(2)}. Разликата се отнася по сметка.`,
    );
  }
  return p;
}

export type MatchPostingLine = {
  accountId: string;
  side: 'D' | 'C';
  amount: string;
  /** The bank's own line carries no analytics; the others carry their document. */
  bank: boolean;
  counterpartyId: string | null;
  documentNumber: string | null;
  documentDate: string | null;
};

/**
 * Money in: Дт bank / Кт customer per document (and the rest). Money out: Дт supplier per
 * document (and the rest) / Кт bank. The documents keep their counterparty and number, so
 * the ledger itself shows what is still open.
 */
export function matchLines(
  bankAccountId: string,
  lineAmount: string,
  input: MatchInput,
  restCounterpartyId: string | null,
): MatchPostingLine[] {
  const incoming = new Decimal(lineAmount).isPos();
  const other: 'D' | 'C' = incoming ? 'C' : 'D';
  const bank: MatchPostingLine = {
    accountId: bankAccountId,
    side: incoming ? 'D' : 'C',
    amount: new Decimal(lineAmount).abs().toFixed(2),
    bank: true,
    counterpartyId: null,
    documentNumber: null,
    documentDate: null,
  };
  const parts: MatchPostingLine[] = input.allocations.map((a) => ({
    accountId: a.item.accountId,
    side: other,
    amount: new Decimal(a.amount).toFixed(2),
    bank: false,
    counterpartyId: a.item.counterpartyId,
    documentNumber: a.item.documentNumber,
    documentDate: a.item.documentDate,
  }));
  if (input.rest) {
    parts.push({
      accountId: input.rest.accountId,
      side: other,
      amount: new Decimal(input.rest.amount).toFixed(2),
      bank: false,
      counterpartyId: restCounterpartyId,
      documentNumber: null,
      documentDate: null,
    });
  }
  return incoming ? [bank, ...parts] : [...parts, bank];
}
