import Decimal from 'decimal.js';
import { convertBgnToEur, roundToThousands } from './rounding';

/**
 * ГФО и данни за ГОД (ADR-0040). The forms are data (app.fs_line); this module only places
 * account balances on the lines and evaluates the totals. Amounts are signed by the side of
 * the line: an asset or expense line shows debit minus credit, a liability or income line
 * credit minus debit. Nothing is rounded here except through rounding.ts.
 */
export type FsForm = 'full' | 'small' | 'micro';
export type FsKind = 'heading' | 'item' | 'total' | 'calc';
export type FsCalc = { plus: string[]; minus: string[]; clamp?: 'pos' };

export type FsLine = {
  code: string;
  label: string;
  labelSmall: string | null;
  labelMicro: string | null;
  level: number;
  kind: FsKind;
  side: 'D' | 'C';
  into: string[];
  calc: FsCalc | null;
  forms: FsForm[];
};

export type FsMapping = { line: string; reverse: string | null };
/** A position (account + counterparty): its balance, debit minus credit. */
export type FsPosition = { accountId: string; balance: string };

export type FsPlacement = {
  /** Amount placed directly on each article line (by the line's side). */
  own: Map<string, Decimal>;
  /** Accounts with a balance but no line: the net per account, debit minus credit. */
  unmapped: Map<string, Decimal>;
};

/**
 * Puts each position on its line. A position whose balance is on the other side of its
 * line goes to the reverse line when there is one (a customer with a credit balance →
 * received advances); otherwise it stays on the line as a negative amount.
 */
export function placePositions(
  lines: FsLine[],
  mapping: Map<string, FsMapping>,
  positions: FsPosition[],
): FsPlacement {
  const byCode = new Map(lines.map((l) => [l.code, l]));
  const own = new Map<string, Decimal>();
  const unmapped = new Map<string, Decimal>();
  const add = (m: Map<string, Decimal>, k: string, v: Decimal) =>
    m.set(k, (m.get(k) ?? new Decimal(0)).plus(v));
  for (const p of positions) {
    const b = new Decimal(p.balance);
    if (b.isZero()) continue;
    const m = mapping.get(p.accountId);
    const main = m ? byCode.get(m.line) : undefined;
    if (!m || !main) {
      add(unmapped, p.accountId, b);
      continue;
    }
    const signed = main.side === 'D' ? b : b.negated();
    const rev = m.reverse ? byCode.get(m.reverse) : undefined;
    if (signed.isNegative() && rev) add(own, rev.code, rev.side === 'D' ? b : b.negated());
    else add(own, main.code, signed);
  }
  for (const [k, v] of unmapped) if (v.isZero()) unmapped.delete(k);
  return { own, unmapped };
}

/**
 * Value of every line: an article is its own amount plus the lines that roll into it; a
 * total is the sum of its parts; a calc line is plus minus minus (clamped at zero for the
 * profit and loss rows). Codes that are not lines of this form come from `external` (the
 * balance takes the current result from the income statement).
 */
export function evaluateLines(
  lines: FsLine[],
  own: Map<string, Decimal>,
  external: Map<string, Decimal> = new Map(),
): Map<string, Decimal> {
  const byCode = new Map(lines.map((l) => [l.code, l]));
  const children = new Map<string, string[]>();
  for (const l of lines)
    for (const t of l.into) children.set(t, [...(children.get(t) ?? []), l.code]);
  const memo = new Map<string, Decimal>();
  const visiting = new Set<string>();
  const value = (code: string): Decimal => {
    const done = memo.get(code);
    if (done) return done;
    const line = byCode.get(code);
    if (!line) return external.get(code) ?? new Decimal(0);
    if (visiting.has(code)) throw new Error(`Formula cycle at line ${code}`);
    visiting.add(code);
    let v = new Decimal(0);
    if (line.kind === 'calc' && line.calc) {
      const c = line.calc;
      v = c.plus.reduce((s, x) => s.plus(value(x)), v);
      v = c.minus.reduce((s, x) => s.minus(value(x)), v);
      if (c.clamp === 'pos' && v.isNegative()) v = new Decimal(0);
    } else if (line.kind !== 'heading') {
      v = (own.get(code) ?? v).plus(
        (children.get(code) ?? []).reduce((s, x) => s.plus(value(x)), new Decimal(0)),
      );
    }
    visiting.delete(code);
    memo.set(code, v);
    return v;
  };
  for (const l of lines) value(l.code);
  return memo;
}

/** The value of a plus/minus formula over evaluated lines (the profit of the year). */
export function formulaValue(values: Map<string, Decimal>, f: FsCalc): Decimal {
  const get = (c: string) => values.get(c) ?? new Decimal(0);
  return f.plus
    .reduce((s, c) => s.plus(get(c)), new Decimal(0))
    .minus(f.minus.reduce((s, c) => s.plus(get(c)), new Decimal(0)));
}

export type FsUnit = 'units' | 'thousands';

/**
 * The amounts placed on the articles, made ready for one column: converted from BGN to EUR
 * when the column is a BGN year shown in a EUR statement (ЗВЕРБ чл. 12–13 for each article;
 * the evroto.bg guidance, т. 6.1 в), uses the fixed rate), then rounded to thousands when
 * asked. Totals are evaluated afterwards from these amounts, so they always add up.
 */
export function prepareColumn(
  own: Map<string, Decimal>,
  opts: { toEur: boolean; unit: FsUnit },
): Map<string, Decimal> {
  const out = new Map<string, Decimal>();
  for (const [k, v] of own) {
    let x = opts.toEur ? convertBgnToEur(v) : v;
    if (opts.unit === 'thousands') x = roundToThousands(x);
    out.set(k, new Decimal(x));
  }
  return out;
}

export type FsRow = {
  code: string;
  label: string;
  level: number;
  kind: FsKind;
  current: string;
  previous: string | null;
};

/** The rows of one form, in the order of the template. */
export function formRows(
  lines: FsLine[],
  form: FsForm,
  current: Map<string, Decimal>,
  previous: Map<string, Decimal> | null,
  unit: FsUnit,
): FsRow[] {
  const fmt = (v: Decimal | undefined) => (v ?? new Decimal(0)).toFixed(unit === 'units' ? 2 : 0);
  return lines
    .filter((l) => l.forms.includes(form))
    .map((l) => ({
      code: l.code,
      label: (form === 'micro' ? l.labelMicro : form === 'small' ? l.labelSmall : null) ?? l.label,
      level: l.level,
      kind: l.kind,
      current: l.kind === 'heading' ? '' : fmt(current.get(l.code)),
      previous: previous === null || l.kind === 'heading' ? null : fmt(previous.get(l.code)),
    }));
}

/** Pairs of lines that must be equal and are not: [left, right, left value, right value]. */
export function unequalPairs(
  values: Map<string, Decimal>,
  pairs: [string, string][],
): { left: string; right: string; difference: string }[] {
  const get = (c: string) => values.get(c) ?? new Decimal(0);
  return pairs
    .filter(([a, b]) => !get(a).eq(get(b)))
    .map(([a, b]) => ({ left: a, right: b, difference: get(a).minus(get(b)).toFixed(2) }));
}

/**
 * The form for a company by its ЗСч чл. 19 category (чл. 29: micro and small enterprises
 * may prepare abbreviated statements). Unknown, medium and large: the full form.
 */
export function defaultForm(category: string | null): FsForm {
  return category === 'micro' ? 'micro' : category === 'small' ? 'small' : 'full';
}
