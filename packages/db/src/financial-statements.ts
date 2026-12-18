/**
 * ГФО по НСС и данни за ГОД на НСИ (Phase 6, steps 5 and 7, ADR-0040). The forms are rows
 * of app.fs_line; the accounts are put on them by app.fs_mapping. Balance accounts give the
 * balance at the end of the year, the accounts closed at the year end (ADR-0038) give the
 * income statement. The closing entry of the year (and its reversal) is left out, so the
 * statements are the same before and after the close.
 */
import {
  defaultForm,
  evaluateLines,
  formRows,
  formulaValue,
  placePositions,
  prepareColumn,
  priorTotalDifferences,
  readPriorStatements,
  unequalPairs,
  type ImportSheet,
  type FsCalc,
  type FsForm,
  type FsLine,
  type FsMapping,
  type FsPosition,
  type FsRow,
  type FsUnit,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import { DatabaseError, type Pool, type PoolClient } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

class Refused extends Error {}

export type FsStatement = 'balance' | 'income';
export type FsTemplate = {
  code: string;
  statement: FsStatement;
  formYear: number;
  name: string;
  source: string;
  equal: [string, string][];
  result: FsCalc | null;
  /** Shown above the form while it waits for an expert's review (МСФО). */
  reviewNote: string | null;
};

/**
 * Which statements: the НСИ forms ('nas', ГОД; every enterprise files it) or the IFRS
 * statements ('ifrs', only for a company that reports under IFRS).
 */
export type FsSet = 'nas' | 'ifrs';

function chooseSet(framework: string, wanted: FsSet | undefined): FsSet {
  if (framework !== 'ifrs') return 'nas';
  return wanted ?? 'ifrs';
}

type Year = { id: string; year: number; endDate: string; currency: 'BGN' | 'EUR' };

/** Positions of a fiscal year without its closing entry: account + counterparty. */
async function positions(
  c: PoolClient,
  fiscalYearId: string,
): Promise<(FsPosition & { pl: boolean })[]> {
  return (
    await c.query<{ account_id: string; pl: boolean; balance: string }>(
      `SELECT l.account_id, a.closes_at_year_end AS pl,
              sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END)::text AS balance
       FROM app.journal_line l
       JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
       JOIN app.period p ON p.id = e.period_id AND p.fiscal_year_id = $1
       JOIN app.account a ON a.id = l.account_id
       WHERE NOT EXISTS (SELECT 1 FROM app.year_end_close y
                          WHERE y.entry_id IN (e.id, e.reverses_entry_id))
       GROUP BY l.account_id, a.closes_at_year_end, l.counterparty_id`,
      [fiscalYearId],
    )
  ).rows.map((r) => ({ accountId: r.account_id, pl: r.pl, balance: r.balance }));
}

async function yearOf(c: PoolClient, periodId: string): Promise<Year | null> {
  const r = (
    await c.query<{ id: string; year: number; end_date: string; currency: 'BGN' | 'EUR' }>(
      `SELECT fy.id, fy.year, fy.end_date::text, fy.ledger_currency::text AS currency
       FROM app.period p JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id WHERE p.id = $1`,
      [periodId],
    )
  ).rows[0];
  return r ? { id: r.id, year: r.year, endDate: r.end_date, currency: r.currency } : null;
}

/** The form in force for the year: the latest not after it, else the earliest one. */
async function templates(
  c: PoolClient,
  framework: string,
  year: number,
): Promise<{ balance: FsTemplate; income: FsTemplate } | null> {
  const rows = (
    await c.query<{
      code: string;
      statement: FsStatement;
      form_year: number;
      name: string;
      source: string;
      checks: { equal?: [string, string][]; result?: FsCalc };
      review_note: string | null;
    }>(
      `SELECT DISTINCT ON (statement) code, statement, form_year, name, source, checks, review_note
       FROM app.fs_template
       WHERE framework = $1::app.reporting_framework AND (valid_to_year IS NULL OR valid_to_year >= $2)
       ORDER BY statement, (form_year <= $2) DESC, abs(form_year - $2)`,
      [framework, year],
    )
  ).rows.map((r): FsTemplate => ({
    code: r.code,
    statement: r.statement,
    formYear: r.form_year,
    name: r.name,
    source: r.source,
    equal: r.checks.equal ?? [],
    result: r.checks.result ?? null,
    reviewNote: r.review_note,
  }));
  const balance = rows.find((r) => r.statement === 'balance');
  const income = rows.find((r) => r.statement === 'income');
  return balance && income ? { balance, income } : null;
}

async function lines(c: PoolClient, templateCode: string): Promise<FsLine[]> {
  return (
    await c.query<{
      code: string;
      label: string;
      label_small: string | null;
      label_micro: string | null;
      level: number;
      kind: FsLine['kind'];
      side: 'D' | 'C';
      into_codes: string[];
      calc: FsCalc | null;
      forms: FsForm[];
    }>(
      `SELECT code, label, label_small, label_micro, level, kind, side, into_codes, calc, forms
       FROM app.fs_line WHERE template_code = $1 ORDER BY sort`,
      [templateCode],
    )
  ).rows.map((r) => ({
    code: r.code,
    label: r.label,
    labelSmall: r.label_small,
    labelMicro: r.label_micro,
    level: r.level,
    kind: r.kind,
    side: r.side,
    into: r.into_codes,
    calc: r.calc,
    forms: r.forms,
  }));
}

async function mappings(c: PoolClient, templateCode: string): Promise<Map<string, FsMapping>> {
  const rows = (
    await c.query<{ account_id: string; line_code: string; reverse_line_code: string | null }>(
      `SELECT account_id, line_code, reverse_line_code FROM app.fs_mapping WHERE template_code = $1`,
      [templateCode],
    )
  ).rows;
  return new Map(
    rows.map((r) => [r.account_id, { line: r.line_code, reverse: r.reverse_line_code }]),
  );
}

export type FsUnmapped = {
  accountId: string;
  code: string;
  name: string;
  statement: FsStatement;
  column: 'current' | 'previous';
  balance: string;
};

export type FsState = {
  year: Year;
  framework: 'nas' | 'ifrs';
  /** The statements shown, and the ones the company can choose from. */
  set: FsSet;
  sets: FsSet[];
  sizeCategory: string | null;
  form: FsForm;
  unit: FsUnit;
  /** Presentation currency: the ledger currency of the year (ЗСч чл. 23). */
  currency: 'BGN' | 'EUR';
  templates: { balance: FsTemplate; income: FsTemplate } | null;
  previous: {
    year: number;
    converted: boolean;
    /** 'filed': the imported filed statements (fs_prior), not the ledger of that year. */
    source: 'ledger' | 'filed';
    /** For 'filed': how it was imported. */
    filed: { fileName: string; unit: FsUnit; createdAt: string; ledgerToo: boolean } | null;
  } | null;
  balance: FsRow[];
  income: FsRow[];
  checks: {
    unmapped: FsUnmapped[];
    /** Assets ≠ liabilities, or the two "Всичко" rows of the income statement differ. */
    unequal: {
      statement: FsStatement;
      column: 'current' | 'previous';
      left: string;
      right: string;
      difference: string;
    }[];
    /** The result of the year by the ledger (revenue minus expenses), in the ledger currency. */
    ledgerResult: string;
    /** The result in the income statement, in units of the ledger currency. */
    statementResult: string;
    drafts: number;
    closed: boolean;
  };
};

type Column = {
  balanceOwn: Map<string, Decimal>;
  incomeOwn: Map<string, Decimal>;
  unmapped: { accountId: string; statement: FsStatement; balance: Decimal }[];
  ledgerResult: Decimal;
};

async function column(
  c: PoolClient,
  fy: Year,
  balanceLines: FsLine[],
  incomeLines: FsLine[],
  balanceMap: Map<string, FsMapping>,
  incomeMap: Map<string, FsMapping>,
): Promise<Column> {
  const pos = await positions(c, fy.id);
  const bal = placePositions(
    balanceLines,
    balanceMap,
    pos.filter((p) => !p.pl),
  );
  const inc = placePositions(
    incomeLines,
    incomeMap,
    pos.filter((p) => p.pl),
  );
  const ledgerResult = pos.filter((p) => p.pl).reduce((s, p) => s.minus(p.balance), new Decimal(0));
  return {
    balanceOwn: bal.own,
    incomeOwn: inc.own,
    unmapped: [
      ...[...bal.unmapped].map(([accountId, balance]) => ({
        accountId,
        statement: 'balance' as const,
        balance,
      })),
      ...[...inc.unmapped].map(([accountId, balance]) => ({
        accountId,
        statement: 'income' as const,
        balance,
      })),
    ],
    ledgerResult,
  };
}

function evaluate(
  balanceLines: FsLine[],
  incomeLines: FsLine[],
  col: Column,
  opts: { toEur: boolean; unit: FsUnit },
) {
  const income = evaluateLines(incomeLines, prepareColumn(col.incomeOwn, opts));
  const balance = evaluateLines(balanceLines, prepareColumn(col.balanceOwn, opts), income);
  return { income, balance };
}

async function readState(
  c: PoolClient,
  tenant: ReportTenant,
  periodId: string,
  opts: { form?: FsForm | undefined; unit: FsUnit; set?: FsSet | undefined },
): Promise<FsState | null> {
  const fy = await yearOf(c, periodId);
  if (!fy) return null;
  const company = (
    await c.query<{ framework: 'nas' | 'ifrs'; size_category: string | null }>(
      `SELECT reporting_framework::text AS framework, size_category FROM app.company WHERE id = $1`,
      [tenant.companyId],
    )
  ).rows[0];
  if (!company) return null;
  const set = chooseSet(company.framework, opts.set);
  // IFRS has no abbreviated forms.
  const form = set === 'ifrs' ? 'full' : (opts.form ?? defaultForm(company.size_category));
  const drafts =
    (
      await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM app.journal_entry e JOIN app.period p ON p.id = e.period_id
       WHERE p.fiscal_year_id = $1 AND e.status = 'draft'`,
        [fy.id],
      )
    ).rows[0]?.n ?? 0;
  const closed = (
    await c.query(
      `SELECT 1 FROM app.year_end_close y WHERE y.fiscal_year_id = $1
         AND app.depreciation_run_is_live(y.entry_id)`,
      [fy.id],
    )
  ).rowCount;
  const base = {
    year: fy,
    framework: company.framework,
    set,
    sets: company.framework === 'ifrs' ? (['ifrs', 'nas'] as FsSet[]) : (['nas'] as FsSet[]),
    sizeCategory: company.size_category,
    form,
    unit: opts.unit,
    currency: fy.currency,
  };
  const tpl = await templates(c, set, fy.year);
  if (!tpl) {
    return {
      ...base,
      templates: null,
      previous: null,
      balance: [],
      income: [],
      checks: {
        unmapped: [],
        unequal: [],
        ledgerResult: '0.00',
        statementResult: '0.00',
        drafts,
        closed: !!closed,
      },
    };
  }
  const bl = await lines(c, tpl.balance.code);
  const il = await lines(c, tpl.income.code);
  const bm = await mappings(c, tpl.balance.code);
  const im = await mappings(c, tpl.income.code);

  const cur = await column(c, fy, bl, il, bm, im);
  const curUnits = evaluate(bl, il, cur, { toEur: false, unit: 'units' });
  const curVals =
    opts.unit === 'units' ? curUnits : evaluate(bl, il, cur, { toEur: false, unit: opts.unit });

  const prevFy = (
    await c.query<{ id: string; year: number; end_date: string; currency: 'BGN' | 'EUR' }>(
      `SELECT id, year, end_date::text, ledger_currency::text AS currency
       FROM app.fiscal_year WHERE year = $1`,
      [fy.year - 1],
    )
  ).rows[0];
  const filed = (
    await c.query<{
      currency: 'BGN' | 'EUR';
      unit: FsUnit;
      amounts: Record<string, string>;
      file_name: string;
      created_at: string;
    }>(
      `SELECT currency, unit, amounts, file_name, to_char(created_at, 'YYYY-MM-DD') AS created_at
       FROM app.fs_prior WHERE year = $1 AND balance_template = $2 AND income_template = $3`,
      [fy.year - 1, tpl.balance.code, tpl.income.code],
    )
  ).rows[0];
  let prev: Column | null = null;
  let prevVals: ReturnType<typeof evaluate> | null = null;
  let converted: boolean;
  let previous: FsState['previous'] = null;
  if (filed) {
    // The filed statements are the comparative information, whatever the ledger holds.
    const scale = filed.unit === 'thousands' ? 1000 : 1;
    const own = new Map(
      Object.entries(filed.amounts).map(([k, v]) => [k, new Decimal(v).times(scale)]),
    );
    const byStatement = (ls: FsLine[]) =>
      new Map([...own].filter(([k]) => ls.some((l) => l.code === k)));
    converted = filed.currency === 'BGN' && fy.currency === 'EUR';
    prevVals = evaluate(
      bl,
      il,
      {
        balanceOwn: byStatement(bl),
        incomeOwn: byStatement(il),
        unmapped: [],
        ledgerResult: new Decimal(0),
      },
      { toEur: converted, unit: opts.unit },
    );
    const ledgerToo = prevFy
      ? ((
          await c.query(
            `SELECT 1 FROM app.journal_entry e JOIN app.period p ON p.id = e.period_id
             WHERE p.fiscal_year_id = $1 AND e.status = 'posted' LIMIT 1`,
            [prevFy.id],
          )
        ).rowCount ?? 0) > 0
      : false;
    previous = {
      year: fy.year - 1,
      converted,
      source: 'filed',
      filed: {
        fileName: filed.file_name,
        unit: filed.unit,
        createdAt: filed.created_at,
        ledgerToo,
      },
    };
  } else if (prevFy) {
    const py: Year = {
      id: prevFy.id,
      year: prevFy.year,
      endDate: prevFy.end_date,
      currency: prevFy.currency,
    };
    prev = await column(c, py, bl, il, bm, im);
    converted = py.currency === 'BGN' && fy.currency === 'EUR';
    prevVals = evaluate(bl, il, prev, { toEur: converted, unit: opts.unit });
    previous = { year: prevFy.year, converted, source: 'ledger', filed: null };
  }

  const names = new Map(
    (
      await c.query<{ id: string; code: string; name: string }>(
        `SELECT id, code, name FROM app.account WHERE id = ANY($1::uuid[])`,
        [[...cur.unmapped, ...(prev?.unmapped ?? [])].map((u) => u.accountId)],
      )
    ).rows.map((r) => [r.id, r]),
  );
  const unmapped: FsUnmapped[] = [
    ...cur.unmapped.map((u) => ({ ...u, column: 'current' as const })),
    ...(prev?.unmapped ?? []).map((u) => ({ ...u, column: 'previous' as const })),
  ]
    .map((u) => ({
      accountId: u.accountId,
      code: names.get(u.accountId)?.code ?? '?',
      name: names.get(u.accountId)?.name ?? '',
      statement: u.statement,
      column: u.column,
      balance: u.balance.toFixed(2),
    }))
    .sort((a, b) => a.code.localeCompare(b.code, 'bg', { numeric: true }));

  const unequal: FsState['checks']['unequal'] = [];
  const pairs = (vals: ReturnType<typeof evaluate>, column: 'current' | 'previous') => {
    for (const [statement, v, t] of [
      ['balance', vals.balance, tpl.balance],
      ['income', vals.income, tpl.income],
    ] as const) {
      for (const u of unequalPairs(v, t.equal)) unequal.push({ statement, column, ...u });
    }
  };
  pairs(curVals, 'current');
  if (prevVals) pairs(prevVals, 'previous');

  return {
    ...base,
    templates: tpl,
    previous,
    balance: formRows(bl, form, curVals.balance, prevVals?.balance ?? null, opts.unit),
    income: formRows(il, form, curVals.income, prevVals?.income ?? null, opts.unit),
    checks: {
      unmapped,
      unequal,
      ledgerResult: cur.ledgerResult.toFixed(2),
      statementResult: tpl.income.result
        ? formulaValue(curUnits.income, tpl.income.result).toFixed(2)
        : '0.00',
      drafts,
      closed: !!closed,
    },
  };
}

/** The balance sheet and income statement of the fiscal year of `periodId`. */
export async function financialStatements(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  opts: { form?: FsForm | undefined; unit?: FsUnit | undefined; set?: FsSet | undefined } = {},
): Promise<FsState | null> {
  return withTenant(pool, tenant, (c) =>
    readState(c, tenant, periodId, { form: opts.form, unit: opts.unit ?? 'units', set: opts.set }),
  );
}

// ---------------------------------------------------------------------------
// Съпоставяне сметка → ред
// ---------------------------------------------------------------------------
export type FsMappingAccount = {
  id: string;
  code: string;
  name: string;
  statement: FsStatement;
  /** Debit minus credit in the year (without the closing entry). */
  balance: string;
  line: string | null;
  reverse: string | null;
};
export type FsLineOption = { code: string; label: string; side: 'D' | 'C' };
export type FsMappingState = {
  year: Year;
  set: FsSet;
  sets: FsSet[];
  templates: { balance: FsTemplate; income: FsTemplate } | null;
  accounts: FsMappingAccount[];
  options: { balance: FsLineOption[]; income: FsLineOption[] };
};

async function readMapping(
  c: PoolClient,
  tenant: ReportTenant,
  periodId: string,
  wanted?: FsSet,
): Promise<FsMappingState | null> {
  const fy = await yearOf(c, periodId);
  if (!fy) return null;
  const framework = (
    await c.query<{ f: string }>(
      `SELECT reporting_framework::text AS f FROM app.company WHERE id = $1`,
      [tenant.companyId],
    )
  ).rows[0]?.f;
  if (!framework) return null;
  const set = chooseSet(framework, wanted);
  const sets: FsSet[] = framework === 'ifrs' ? ['ifrs', 'nas'] : ['nas'];
  const tpl = await templates(c, set, fy.year);
  if (!tpl)
    return {
      year: fy,
      set,
      sets,
      templates: null,
      accounts: [],
      options: { balance: [], income: [] },
    };
  // "До 1 година" and "в т. ч." rows are named with their article, so the list reads alone.
  const opts = async (code: string) => {
    const all = await lines(c, code);
    const byCode = new Map(all.map((l) => [l.code, l]));
    return all
      .filter((l) => l.kind === 'item')
      .map((l) => {
        const parent = l.into[0] ? byCode.get(l.into[0]) : undefined;
        const partial = /^(До|Над) 1 година/.test(l.label) || /^[a-zа-я]/.test(l.label);
        const label =
          parent && partial
            ? `${parent.label}, ${l.label.charAt(0).toLowerCase()}${l.label.slice(1)}`
            : l.label;
        return { code: l.code, label, side: l.side };
      });
  };
  const accounts = (
    await c.query<{
      id: string;
      code: string;
      name: string;
      pl: boolean;
      balance: string;
      line: string | null;
      reverse: string | null;
    }>(
      `WITH b AS (
         SELECT l.account_id, fy.year,
                sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END) AS balance
         FROM app.journal_line l
         JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
         JOIN app.period p ON p.id = e.period_id
         JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id AND fy.year IN ($1, $1 - 1)
         WHERE NOT EXISTS (SELECT 1 FROM app.year_end_close y WHERE y.entry_id IN (e.id, e.reverses_entry_id))
         GROUP BY l.account_id, fy.year)
       SELECT a.id, a.code, a.name, a.closes_at_year_end AS pl,
              coalesce((SELECT balance FROM b WHERE b.account_id = a.id AND b.year = $1), 0)::text AS balance,
              m.line_code AS line, m.reverse_line_code AS reverse
       FROM app.account a
       LEFT JOIN app.fs_mapping m ON m.account_id = a.id
            AND m.template_code = CASE WHEN a.closes_at_year_end THEN $3 ELSE $2 END
       WHERE a.is_postable AND (m.id IS NOT NULL OR EXISTS (SELECT 1 FROM b WHERE b.account_id = a.id))`,
      [fy.year, tpl.balance.code, tpl.income.code],
    )
  ).rows;
  return {
    year: fy,
    set,
    sets,
    templates: tpl,
    accounts: accounts
      .map((a) => ({
        id: a.id,
        code: a.code,
        name: a.name,
        statement: (a.pl ? 'income' : 'balance') as FsStatement,
        balance: new Decimal(a.balance).toFixed(2),
        line: a.line,
        reverse: a.reverse,
      }))
      .sort((x, y) => x.code.localeCompare(y.code, 'bg', { numeric: true })),
    options: { balance: await opts(tpl.balance.code), income: await opts(tpl.income.code) },
  };
}

export async function fsMappingState(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  set?: FsSet,
): Promise<FsMappingState | null> {
  return withTenant(pool, tenant, (c) => readMapping(c, tenant, periodId, set));
}

type Fail = { ok: false; error: string };

function failure(err: unknown, denied: string): Fail {
  if (err instanceof Refused) return { ok: false, error: err.message };
  if (err instanceof DatabaseError) {
    if (err.code === '42501') return { ok: false, error: denied };
    if (err.code === '23503') return { ok: false, error: 'Сметката или редът не са намерени.' };
    if (['23514', '23505', '22023'].includes(err.code ?? ''))
      return { ok: false, error: err.message };
  }
  throw err;
}

const DENIED = 'Нямате право да променяте съпоставянето за ГФО.';

/**
 * Puts accounts on a line (or removes them when `line` is null). Accounts are given by id
 * or by the start of their number; by number only accounts of the statement of the line
 * are taken (revenue and expense accounts for the income statement, the rest for the
 * balance), so "6" never puts a balance account on an expense line.
 */
export async function setFsMapping(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  input: {
    statement: FsStatement;
    accountIds?: string[];
    prefixes?: string[];
    line: string | null;
    reverse?: string | null;
    set?: FsSet;
  },
): Promise<{ ok: true; changed: number } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const st = await readMapping(c, tenant, periodId, input.set);
      if (!st?.templates) throw new Refused('Няма форма на ГФО за тази година и рамка.');
      const tpl = st.templates[input.statement];
      if (input.statement === 'income' && input.reverse) {
        throw new Refused('В отчета за приходите и разходите няма ред при обратно салдо.');
      }
      const prefixes = (input.prefixes ?? []).map((p) => p.trim()).filter(Boolean);
      const ids = (
        await c.query<{ id: string }>(
          `SELECT id FROM app.account
           WHERE is_postable AND closes_at_year_end = $3
             AND (id = ANY($1::uuid[]) OR EXISTS (
                   SELECT 1 FROM unnest($2::text[]) AS x(p) WHERE code LIKE x.p || '%'))`,
          [input.accountIds ?? [], prefixes, input.statement === 'income'],
        )
      ).rows.map((r) => r.id);
      if (ids.length === 0) {
        throw new Refused(
          input.statement === 'income'
            ? 'Няма такива сметки за приходи и разходи (отбелязани за приключване).'
            : 'Няма такива балансови сметки.',
        );
      }
      if (input.line === null) {
        const r = await c.query(
          `DELETE FROM app.fs_mapping WHERE template_code = $1 AND account_id = ANY($2::uuid[])`,
          [tpl.code, ids],
        );
        return { ok: true as const, changed: r.rowCount ?? 0 };
      }
      const r = await c.query(
        `INSERT INTO app.fs_mapping (office_id, company_id, template_code, account_id, line_code, reverse_line_code)
         SELECT $1, $2, $3, x, $5, $6 FROM unnest($4::uuid[]) AS x
         ON CONFLICT (company_id, template_code, account_id)
         DO UPDATE SET line_code = EXCLUDED.line_code, reverse_line_code = EXCLUDED.reverse_line_code
         WHERE app.fs_mapping.line_code IS DISTINCT FROM EXCLUDED.line_code
            OR app.fs_mapping.reverse_line_code IS DISTINCT FROM EXCLUDED.reverse_line_code`,
        [tenant.officeId, tenant.companyId, tpl.code, ids, input.line, input.reverse ?? null],
      );
      return { ok: true as const, changed: r.rowCount ?? 0 };
    });
  } catch (err) {
    return failure(err, DENIED);
  }
}

/**
 * Proposal from another company of the office: its mapping is copied by account number to
 * the accounts of this company that have no line yet. Existing lines are never changed.
 */
export async function copyFsMapping(
  pool: Pool,
  source: ReportTenant,
  target: ReportTenant,
): Promise<{ ok: true; copied: number } | Fail> {
  if (source.companyId === target.companyId) return { ok: false, error: 'Изберете друга фирма.' };
  try {
    const rows = await withTenant(
      pool,
      source,
      async (c) =>
        (
          await c.query<{
            template_code: string;
            code: string;
            pl: boolean;
            line_code: string;
            reverse_line_code: string | null;
          }>(
            `SELECT m.template_code, a.code, a.closes_at_year_end AS pl, m.line_code, m.reverse_line_code
           FROM app.fs_mapping m JOIN app.account a ON a.id = m.account_id`,
          )
        ).rows,
    );
    if (rows.length === 0) return { ok: false, error: 'Другата фирма няма съпоставяне.' };
    return await withTenant(pool, target, async (c) => {
      const r = await c.query(
        `INSERT INTO app.fs_mapping (office_id, company_id, template_code, account_id, line_code, reverse_line_code)
         SELECT $1, $2, s.template_code, a.id, s.line_code, s.reverse_line_code
         FROM jsonb_to_recordset($3::jsonb) AS s(template_code text, code text, pl boolean, line_code text, reverse_line_code text)
         JOIN app.account a ON a.code = s.code AND a.is_postable AND a.closes_at_year_end = s.pl
         ON CONFLICT (company_id, template_code, account_id) DO NOTHING`,
        [target.officeId, target.companyId, JSON.stringify(rows)],
      );
      return { ok: true as const, copied: r.rowCount ?? 0 };
    });
  } catch (err) {
    return failure(err, DENIED);
  }
}

/** ЗСч чл. 19 category of the company (null: not chosen). */
export async function setCompanySizeCategory(
  pool: Pool,
  tenant: ReportTenant,
  category: 'micro' | 'small' | 'medium' | 'large' | null,
): Promise<{ ok: true } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const r = await c.query('UPDATE app.company SET size_category = $2 WHERE id = $1', [
        tenant.companyId,
        category,
      ]);
      if (r.rowCount !== 1) throw new Refused('Нямате право да променяте данните на фирмата.');
      return { ok: true as const };
    });
  } catch (err) {
    return failure(err, 'Нямате право да променяте данните на фирмата.');
  }
}

/** НСС or МСФО for the company (ЗСч, чл. 34; ADR-0010). Chooses the statements shown. */
export async function setCompanyFramework(
  pool: Pool,
  tenant: ReportTenant,
  framework: 'nas' | 'ifrs',
): Promise<{ ok: true } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const r = await c.query(
        'UPDATE app.company SET reporting_framework = $2::app.reporting_framework WHERE id = $1',
        [tenant.companyId, framework],
      );
      if (r.rowCount !== 1) throw new Refused('Нямате право да променяте данните на фирмата.');
      return { ok: true as const };
    });
  } catch (err) {
    return failure(err, 'Нямате право да променяте данните на фирмата.');
  }
}

export type PriorImportResult =
  | {
      ok: true;
      year: number;
      items: number;
      /** Totals in the file that differ from the sum of its articles (as in the file). */
      differences: { code: string; label: string; file: string; computed: string }[];
    }
  | { ok: false; error: string; issues?: string[] };

/**
 * Imports the filed statements of the year before the year of `periodId` (ADR-0043): the
 * article amounts of both statements, as in the file. Replaces an earlier import.
 */
export async function importPriorStatements(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  input: { set?: FsSet; sheets: ImportSheet[]; unit: FsUnit; fileName: string },
): Promise<PriorImportResult> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const fy = await yearOf(c, periodId);
      if (!fy) throw new Refused('Периодът не е намерен.');
      const framework = (
        await c.query<{ f: string }>(
          'SELECT reporting_framework::text AS f FROM app.company WHERE id = $1',
          [tenant.companyId],
        )
      ).rows[0]?.f;
      const tpl = await templates(c, chooseSet(framework ?? 'nas', input.set), fy.year);
      if (!tpl) throw new Refused('Няма форма на ГФО за тази година и рамка.');
      const bl = await lines(c, tpl.balance.code);
      const il = await lines(c, tpl.income.code);
      const read = readPriorStatements(input.sheets, [...bl, ...il]);
      const has = (ls: FsLine[]) => ls.some((l) => read.items.has(l.code));
      if (!has(bl)) read.issues.push('Във файла няма статии от баланса (код на реда и сума).');
      if (!has(il)) {
        read.issues.push(
          'Във файла няма статии от отчета за приходите и разходите (код на реда и сума).',
        );
      }
      if (read.issues.length) {
        return { ok: false as const, error: 'Файлът не е внесен.', issues: read.issues };
      }
      const year = fy.year - 1;
      await c.query('DELETE FROM app.fs_prior WHERE year = $1 AND balance_template = $2', [
        year,
        tpl.balance.code,
      ]);
      await c.query(
        `INSERT INTO app.fs_prior (office_id, company_id, year, balance_template, income_template,
                                   currency, unit, amounts, file_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          tenant.officeId,
          tenant.companyId,
          year,
          tpl.balance.code,
          tpl.income.code,
          // The currency of the books of that year: leva up to 2025, euro from 2026.
          year <= 2025 ? 'BGN' : 'EUR',
          input.unit,
          JSON.stringify(Object.fromEntries([...read.items].map(([k, v]) => [k, v.toFixed(2)]))),
          input.fileName.slice(0, 255) || 'файл',
        ],
      );
      return {
        ok: true as const,
        year,
        items: read.items.size,
        differences: priorTotalDifferences(bl, il, read),
      };
    });
  } catch (err) {
    const f = failure(err, 'Нямате право да внасяте данни за отчетите.');
    return f;
  }
}

/** Removes the imported filed statements of the year before: the ledger is used again. */
export async function removePriorStatements(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  set?: FsSet,
): Promise<{ ok: true; removed: number } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const fy = await yearOf(c, periodId);
      if (!fy) throw new Refused('Периодът не е намерен.');
      const framework = (
        await c.query<{ f: string }>(
          'SELECT reporting_framework::text AS f FROM app.company WHERE id = $1',
          [tenant.companyId],
        )
      ).rows[0]?.f;
      const tpl = await templates(c, chooseSet(framework ?? 'nas', set), fy.year);
      if (!tpl) throw new Refused('Няма форма на ГФО за тази година и рамка.');
      const r = await c.query(
        'DELETE FROM app.fs_prior WHERE year = $1 AND balance_template = $2',
        [fy.year - 1, tpl.balance.code],
      );
      return { ok: true as const, removed: r.rowCount ?? 0 };
    });
  } catch (err) {
    return failure(err, 'Нямате право да внасяте данни за отчетите.');
  }
}
