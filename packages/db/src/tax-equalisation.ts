import {
  calculateEqualisation,
  EMPTY_EQUALISATION_INPUT,
  EqualisationError,
  EqualisationInput,
  PayrollSlipData,
  type EqualisationParams,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import { DatabaseError, type Pool } from 'pg';
import { z } from 'zod';
import { employee, employees } from './employees';
import { decryptField, encryptField, type FieldKeys } from './field-crypto';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Annual tax equalisation by the employer (ЗДДФЛ, чл. 49; docs/phase7-plan.md step 11,
 * ADR-0051): per company and year, in versions like the payroll register. The data per person
 * is encrypted; the ledger gets the totals (withheld from / refunded to the people).
 */
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const inputCtx = (co: string) => `tax_equalisation_input.data:${co}`;
const lineCtx = (co: string) => `tax_equalisation_line.data:${co}`;
const slipCtx = (co: string) => `payroll_slip.data:${co}`;

class Refused extends Error {}
function failure(e: unknown, accounting = false): { ok: false; error: string } {
  if (e instanceof Refused || e instanceof EqualisationError)
    return { ok: false, error: e.message };
  if (e instanceof DatabaseError) {
    if (e.code === '42501') {
      return {
        ok: false,
        error: accounting
          ? 'Нямате право да осчетоводявате.'
          : 'Нямате право да променяте данните за ТРЗ.',
      };
    }
    if (['23514', '22023', '23503'].includes(e.code ?? '') && /[А-я]/.test(e.message)) {
      return { ok: false, error: e.message };
    }
    if (e.code === '23505') {
      return { ok: false, error: 'Изравняването току-що е променено. Опреснете страницата.' };
    }
  }
  throw e;
}

const REQUIRED = {
  incomeTaxRate: 'income_tax_rate',
  voluntaryCapPercent: 'tax_relief_voluntary_percent',
  donationGeneralPercent: 'tax_relief_donation_general_percent',
  donationCulturePercent: 'tax_relief_donation_culture_percent',
  donationHealthFundPercent: 'tax_relief_donation_health_fund_percent',
  donationTotalPercent: 'tax_relief_donation_total_percent',
} as const;
/** Fixed annual amounts by year (чл. 18, 22в, 22г); absent until their text is in docs/legal. */
const OPTIONAL = {
  disability: 'tax_relief_disability_annual',
  children: 'tax_relief_children_annual',
  disabledChild: 'tax_relief_disabled_child_annual',
} as const;
const ChildRelief = z.object({
  one: z.string().regex(/^\d+(\.\d+)?$/),
  two: z.string().regex(/^\d+(\.\d+)?$/),
  three: z.string().regex(/^\d+(\.\d+)?$/),
});

export async function equalisationParams(
  pool: Pool,
  year: number,
): Promise<{ ok: true; params: EqualisationParams } | { ok: false; missing: string[] }> {
  const keys = [...Object.values(REQUIRED), ...Object.values(OPTIONAL)];
  const r = await pool.query<{ key: string; v: string | null; j: unknown }>(
    `SELECT key, value_numeric::text AS v, value_json AS j FROM app.legal_parameter
     WHERE key = ANY($1) AND valid_from <= $2::date AND (valid_to IS NULL OR $2::date <= valid_to)`,
    [keys, `${year}-12-31`],
  );
  const by = new Map(r.rows.map((x) => [x.key, x]));
  const missing = Object.values(REQUIRED).filter((k) => by.get(k)?.v == null);
  if (missing.length > 0) return { ok: false, missing };
  const num = (k: string) => by.get(k)?.v ?? '';
  const params: EqualisationParams = {
    incomeTaxRate: num(REQUIRED.incomeTaxRate),
    voluntaryCapPercent: num(REQUIRED.voluntaryCapPercent),
    donationGeneralPercent: num(REQUIRED.donationGeneralPercent),
    donationCulturePercent: num(REQUIRED.donationCulturePercent),
    donationHealthFundPercent: num(REQUIRED.donationHealthFundPercent),
    donationTotalPercent: num(REQUIRED.donationTotalPercent),
  };
  const dis = by.get(OPTIONAL.disability)?.v;
  if (dis) params.disabilityRelief = dis;
  const ch = by.get(OPTIONAL.children)?.j;
  if (ch) params.childRelief = ChildRelief.parse(ch);
  const dch = by.get(OPTIONAL.disabledChild)?.v;
  if (dch) params.disabledChildRelief = dch;
  return { ok: true, params };
}

/** People whose labour contract with the company is in force on 31 December (чл. 49, ал. 1). */
export async function equalisationPeople(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  year: number,
): Promise<{ employeeId: string; fullName: string; input: EqualisationInput }[]> {
  const dec31 = `${year}-12-31`;
  const out: { employeeId: string; fullName: string; input: EqualisationInput }[] = [];
  const inputs = await withTenant(
    pool,
    tenant,
    async (c) =>
      (
        await c.query<{ employee_id: string; data_enc: string }>(
          `SELECT employee_id, data_enc FROM app.tax_equalisation_input WHERE year = $1`,
          [year],
        )
      ).rows,
  );
  for (const item of await employees(pool, tenant, keys)) {
    const e = await employee(pool, tenant, keys, item.id);
    if (!e) continue;
    const active = e.contracts.some((k) => {
      const end = [k.endDate, k.terminatedOn].filter((x): x is string => x !== null).sort()[0];
      return k.kind === 'labor' && k.startDate <= dec31 && (end === undefined || end >= dec31);
    });
    if (!active) continue;
    const row = inputs.find((x) => x.employee_id === e.id);
    out.push({
      employeeId: e.id,
      fullName: e.fullName,
      input: row
        ? EqualisationInput.parse(
            JSON.parse(decryptField(keys, row.data_enc, inputCtx(tenant.companyId))),
          )
        : EMPTY_EQUALISATION_INPUT,
    });
  }
  return out;
}

export async function saveEqualisationInput(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  year: number,
  employeeId: string,
  input: EqualisationInput,
): Promise<Result> {
  const data = EqualisationInput.parse(input);
  try {
    return await withTenant(pool, tenant, async (c) => {
      await c.query(
        `INSERT INTO app.tax_equalisation_input (office_id, company_id, year, employee_id, data_enc)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (company_id, year, employee_id)
         DO UPDATE SET data_enc = EXCLUDED.data_enc, updated_at = now()`,
        [
          tenant.officeId,
          tenant.companyId,
          year,
          employeeId,
          encryptField(keys, JSON.stringify(data), inputCtx(tenant.companyId)),
        ],
      );
      return { ok: true as const };
    });
  } catch (e) {
    return failure(e);
  }
}

export const EqualisationLine = z.object({
  employeeName: z.string(),
  annualBase: z.string(),
  reliefs: z.string(),
  annualTax: z.string(),
  withheld: z.string(),
  difference: z.string(),
  lines: z.array(
    z.object({ code: z.string(), label: z.string(), amount: z.string(), basis: z.string() }),
  ),
  notes: z.array(z.string()),
});
export type EqualisationLine = z.infer<typeof EqualisationLine>;
export const EqualisationPosting = z.object({
  withhold: z.string().regex(/^\d+\.\d{2}$/),
  refund: z.string().regex(/^\d+\.\d{2}$/),
});
export type EqualisationPosting = z.infer<typeof EqualisationPosting>;

export type EqualisationStatus = 'draft' | 'approved' | 'superseded';
export type EqualisationMeta = {
  id: string;
  year: number;
  version: number;
  status: EqualisationStatus;
  reason: string;
  calculatedAt: string;
  approvedAt: string | null;
  posted: boolean;
  reversed: boolean;
};
export type EqualisationDetail = EqualisationMeta & {
  lines: (EqualisationLine & { employeeId: string })[];
  totals: EqualisationPosting & Pick<EqualisationLine, 'annualBase' | 'annualTax' | 'withheld'>;
};

type Row = {
  id: string;
  year: number;
  version: number;
  status: EqualisationStatus;
  reason: string;
  calculated_at: Date;
  approved_at: Date | null;
  entry_id: string | null;
  reversal_entry_id: string | null;
};
const COLS =
  'id, year, version, status, reason, calculated_at, approved_at, entry_id, reversal_entry_id';
const meta = (r: Row): EqualisationMeta => ({
  id: r.id,
  year: r.year,
  version: r.version,
  status: r.status,
  reason: r.reason,
  calculatedAt: r.calculated_at.toISOString(),
  approvedAt: r.approved_at ? r.approved_at.toISOString() : null,
  posted: r.entry_id !== null,
  reversed: r.reversal_entry_id !== null,
});

export async function taxEqualisations(
  pool: Pool,
  tenant: ReportTenant,
  year: number,
): Promise<EqualisationMeta[]> {
  return withTenant(pool, tenant, async (c) =>
    (
      await c.query<Row>(
        `SELECT ${COLS} FROM app.tax_equalisation WHERE year = $1 ORDER BY version DESC`,
        [year],
      )
    ).rows.map(meta),
  );
}

function totals(lines: EqualisationLine[]): EqualisationDetail['totals'] {
  let withhold = new Decimal(0);
  let refund = new Decimal(0);
  let base = new Decimal(0);
  let tax = new Decimal(0);
  let withheld = new Decimal(0);
  for (const l of lines) {
    const d = new Decimal(l.difference);
    if (d.isPositive()) withhold = withhold.plus(d);
    else refund = refund.minus(d);
    base = base.plus(l.annualBase);
    tax = tax.plus(l.annualTax);
    withheld = withheld.plus(l.withheld);
  }
  return {
    withhold: withhold.toFixed(2),
    refund: refund.toFixed(2),
    annualBase: base.toFixed(2),
    annualTax: tax.toFixed(2),
    withheld: withheld.toFixed(2),
  };
}

export async function taxEqualisation(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  id: string,
): Promise<EqualisationDetail | null> {
  const co = tenant.companyId;
  return withTenant(pool, tenant, async (c) => {
    const r = (await c.query<Row>(`SELECT ${COLS} FROM app.tax_equalisation WHERE id = $1`, [id]))
      .rows[0];
    if (!r) return null;
    const l = await c.query<{ employee_id: string; data_enc: string }>(
      `SELECT employee_id, data_enc FROM app.tax_equalisation_line WHERE equalisation_id = $1 ORDER BY position`,
      [id],
    );
    const lines = l.rows.map((x) => ({
      employeeId: x.employee_id,
      ...EqualisationLine.parse(JSON.parse(decryptField(keys, x.data_enc, lineCtx(co)))),
    }));
    return { ...meta(r), lines, totals: totals(lines) };
  });
}

export type EqualisationProblem = { employee: string; error: string };
export type CalculateEqualisationResult =
  | { ok: true; id: string; version: number }
  | { ok: false; error: string; problems?: EqualisationProblem[] };

/**
 * Calculates the year from the approved payroll registers (labour slips) and what each person
 * gave; recalculates the draft or starts a new version (after an approved one, with a reason).
 */
export async function calculateTaxEqualisation(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  year: number,
  reason: string,
): Promise<CalculateEqualisationResult> {
  const co = tenant.companyId;
  const p = await equalisationParams(pool, year);
  if (!p.ok)
    return { ok: false, error: `Липсват параметри за ${year} г.: ${p.missing.join(', ')}.` };
  try {
    const slips = await withTenant(pool, tenant, async (c) => {
      const dec = await c.query(
        `SELECT 1 FROM app.payroll_run WHERE year = $1 AND month = 12 AND status = 'approved'`,
        [year],
      );
      if (dec.rowCount === 0) {
        throw new Refused(`Първо одобрете ведомостта за декември ${year} г.`);
      }
      return (
        await c.query<{ employee_id: string; data_enc: string }>(
          `SELECT s.employee_id, s.data_enc FROM app.payroll_slip s
           JOIN app.payroll_run r ON r.id = s.run_id
           WHERE r.year = $1 AND r.status = 'approved' AND s.kind = 'labor'`,
          [year],
        )
      ).rows;
    });
    const own = new Map<string, { base: Decimal; tax: Decimal; advance: Decimal }>();
    for (const s of slips) {
      const d = PayrollSlipData.parse(JSON.parse(decryptField(keys, s.data_enc, slipCtx(co))));
      const base = d.lines.find((l) => l.code === 'tax_base')?.amount ?? '0';
      const advance = d.lines.find((l) => l.code === 'child_relief')?.amount ?? '0';
      const cur = own.get(s.employee_id) ?? {
        base: new Decimal(0),
        tax: new Decimal(0),
        advance: new Decimal(0),
      };
      own.set(s.employee_id, {
        base: cur.base.plus(base),
        tax: cur.tax.plus(d.tax),
        advance: cur.advance.plus(advance),
      });
    }
    const people = await equalisationPeople(pool, tenant, keys, year);
    const computed: { employeeId: string; line: EqualisationLine }[] = [];
    const problems: EqualisationProblem[] = [];
    for (const person of people) {
      const o = own.get(person.employeeId) ?? {
        base: new Decimal(0),
        tax: new Decimal(0),
        advance: new Decimal(0),
      };
      try {
        const r = calculateEqualisation(
          year,
          {
            base: o.base.toFixed(2),
            tax: o.tax.toFixed(2),
            advanceChildRelief: o.advance.toFixed(2),
          },
          person.input,
          p.params,
        );
        computed.push({
          employeeId: person.employeeId,
          line: { employeeName: person.fullName, ...r },
        });
      } catch (e) {
        if (!(e instanceof EqualisationError)) throw e;
        problems.push({ employee: person.fullName, error: e.message });
      }
    }
    if (problems.length > 0) {
      return { ok: false, error: 'Изравняването не може да се изчисли.', problems };
    }
    if (computed.length === 0) {
      return { ok: false, error: `Към 31.12.${year} г. няма служители с трудов договор.` };
    }
    return await withTenant(pool, tenant, async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('tax_equalisation'), hashtext($1))`, [
        co,
      ]);
      const draft = (
        await c.query<{ id: string; version: number }>(
          `SELECT id, version FROM app.tax_equalisation WHERE year = $1 AND status = 'draft' FOR UPDATE`,
          [year],
        )
      ).rows[0];
      let id: string;
      let version: number;
      if (draft) {
        ({ id, version } = draft);
        await c.query(
          `UPDATE app.tax_equalisation SET calculated_at = now(), reason = CASE WHEN version = 1 THEN reason ELSE coalesce(nullif($2, ''), reason) END WHERE id = $1`,
          [id, reason.trim()],
        );
        await c.query(`DELETE FROM app.tax_equalisation_line WHERE equalisation_id = $1`, [id]);
      } else {
        const max = (
          await c.query<{ v: number | null; approved: boolean }>(
            `SELECT max(version) AS v, bool_or(status = 'approved') AS approved
             FROM app.tax_equalisation WHERE year = $1`,
            [year],
          )
        ).rows[0];
        version = (max?.v ?? 0) + 1;
        if (version > 1 && reason.trim() === '') {
          throw new Refused('Поправката на одобрено изравняване иска основание.');
        }
        const inserted = (
          await c.query<{ id: string }>(
            `INSERT INTO app.tax_equalisation (office_id, company_id, year, version, reason)
             VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [tenant.officeId, co, year, version, version > 1 ? reason.trim() : ''],
          )
        ).rows[0]?.id;
        if (!inserted) throw new Error('tax_equalisation insert returned no id');
        id = inserted;
      }
      let pos = 0;
      for (const x of computed) {
        await c.query(
          `INSERT INTO app.tax_equalisation_line (office_id, company_id, equalisation_id, employee_id, position, data_enc)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            tenant.officeId,
            co,
            id,
            x.employeeId,
            ++pos,
            encryptField(keys, JSON.stringify(x.line), lineCtx(co)),
          ],
        );
      }
      return { ok: true as const, id, version };
    });
  } catch (e) {
    return failure(e);
  }
}

export async function approveTaxEqualisation(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  id: string,
): Promise<Result> {
  const detail = await taxEqualisation(pool, tenant, keys, id);
  if (!detail) return { ok: false, error: 'Няма такова изравняване или нямате право.' };
  if (detail.status !== 'draft') return { ok: false, error: 'Изравняването вече е одобрено.' };
  try {
    return await withTenant(pool, tenant, async (c) => {
      await c.query(
        `UPDATE app.tax_equalisation SET status = 'superseded' WHERE year = $1 AND status = 'approved'`,
        [detail.year],
      );
      const u = await c.query(
        `UPDATE app.tax_equalisation SET status = 'approved', approved_at = now(), approved_by = $2,
                posting = $3 WHERE id = $1 AND status = 'draft'`,
        [
          id,
          tenant.userId,
          JSON.stringify({ withhold: detail.totals.withhold, refund: detail.totals.refund }),
        ],
      );
      if (u.rowCount !== 1)
        throw new Refused('Изравняването току-що е променено. Опреснете страницата.');
      return { ok: true as const };
    });
  } catch (e) {
    return failure(e);
  }
}

export async function deleteTaxEqualisationDraft(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
): Promise<Result> {
  try {
    const n = await withTenant(pool, tenant, async (c) => {
      const r = await c.query(`DELETE FROM app.tax_equalisation WHERE id = $1`, [id]);
      return r.rowCount ?? 0;
    });
    return n === 1 ? { ok: true } : { ok: false, error: 'Няма такава чернова или нямате право.' };
  } catch (e) {
    return failure(e);
  }
}

export type EqualisationQueueItem = {
  id: string;
  year: number;
  version: number;
  status: 'approved' | 'superseded';
  posting: EqualisationPosting | null;
  entryNumber: number | null;
  reversalNumber: number | null;
  todo: 'post' | 'reverse' | null;
};

export async function taxEqualisationPostingQueue(
  pool: Pool,
  tenant: ReportTenant,
): Promise<EqualisationQueueItem[]> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{
      id: string;
      year: number;
      version: number;
      status: 'approved' | 'superseded';
      posting: unknown;
      entry_id: string | null;
      reversal_entry_id: string | null;
      entry_number: number | null;
      reversal_number: number | null;
    }>(
      `SELECT q.id, q.year, q.version, q.status, q.posting, q.entry_id, q.reversal_entry_id,
              e.number AS entry_number, v.number AS reversal_number
       FROM app.tax_equalisation q
       LEFT JOIN app.journal_entry e ON e.id = q.entry_id
       LEFT JOIN app.journal_entry v ON v.id = q.reversal_entry_id
       WHERE q.status <> 'draft'
       ORDER BY q.year DESC, q.version DESC`,
    );
    const toReverse = (y: number) =>
      r.rows.some(
        (o) =>
          o.year === y &&
          o.status === 'superseded' &&
          o.entry_id !== null &&
          o.reversal_entry_id === null,
      );
    return r.rows.map((x) => {
      const posting = x.posting === null ? null : EqualisationPosting.parse(x.posting);
      const amounts =
        posting !== null &&
        (!new Decimal(posting.withhold).isZero() || !new Decimal(posting.refund).isZero());
      return {
        id: x.id,
        year: x.year,
        version: x.version,
        status: x.status,
        posting,
        entryNumber: x.entry_number,
        reversalNumber: x.reversal_number,
        todo:
          x.status === 'approved' && x.entry_id === null && (amounts || toReverse(x.year))
            ? ('post' as const)
            : x.status === 'superseded' && x.entry_id !== null && x.reversal_entry_id === null
              ? ('reverse' as const)
              : null,
      };
    });
  });
}

export type PostEqualisationResult =
  | { ok: true; entryId: string | null; number: number | null; reversed: number[] }
  | { ok: false; error: string };

/**
 * Posts the approved version on 31 January of the next year (чл. 49, ал. 5–6): the tax withheld
 * from the people Дт personnel / Кт tax; the tax refunded the other way. Entries of superseded
 * versions are reversed first. A version with nothing to settle is marked without an entry.
 */
export async function postTaxEqualisation(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
): Promise<PostEqualisationResult> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      await c.query(
        `SELECT pg_advisory_xact_lock(hashtext('tax_equalisation_post'), hashtext($1))`,
        [tenant.companyId],
      );
      const q = (
        await c.query<{
          year: number;
          version: number;
          status: string;
          posting: unknown;
          entry_id: string | null;
        }>(
          `SELECT year, version, status, posting, entry_id FROM app.tax_equalisation WHERE id = $1 FOR UPDATE`,
          [id],
        )
      ).rows[0];
      if (!q) throw new Refused('Няма такова изравняване или нямате право.');
      if (q.status !== 'approved') throw new Refused('Осчетоводява се само одобрената версия.');
      if (q.entry_id !== null) throw new Refused('Изравняването вече е осчетоводено.');
      const posting = EqualisationPosting.parse(q.posting);
      const date = `${q.year + 1}-01-31`;
      const period = (
        await c.query<{ id: string; locked: boolean }>(
          `SELECT id, locked_at IS NOT NULL AS locked FROM app.period
           WHERE $1::date BETWEEN start_date AND end_date`,
          [date],
        )
      ).rows[0];
      if (!period)
        throw new Refused(
          `Няма счетоводен период за януари ${q.year + 1} г. Първо открийте годината.`,
        );
      if (period.locked) throw new Refused('Периодът е заключен: в него не се осчетоводява.');
      const s = (
        await c.query<{ personnel: string | null; tax: string | null }>(
          `SELECT personnel_payable_id AS personnel, tax_payable_id AS tax FROM app.payroll_posting_setting`,
        )
      ).rows[0];
      const needs =
        !new Decimal(posting.withhold).isZero() || !new Decimal(posting.refund).isZero();
      const personnel = s?.personnel ?? '';
      const taxAccount = s?.tax ?? '';
      if (needs && (personnel === '' || taxAccount === '')) {
        throw new Refused(
          'Изберете сметки в настройките за осчетоводяване на заплатите: задължения към персонала и за данък върху доходите.',
        );
      }

      const reversed: number[] = [];
      const old = await c.query<{ id: string; version: number; entry_id: string }>(
        `SELECT id, version, entry_id FROM app.tax_equalisation
         WHERE year = $1 AND status = 'superseded' AND entry_id IS NOT NULL AND reversal_entry_id IS NULL
         ORDER BY version FOR UPDATE`,
        [q.year],
      );
      for (const o of old.rows) {
        const rev = (
          await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2, $3) AS id', [
            o.entry_id,
            date,
            `Сторно: годишно изравняване на данъка за ${q.year} г., версия ${o.version} (заменена от версия ${q.version})`,
          ])
        ).rows[0]?.id;
        if (!rev) throw new Error('reversal returned no id');
        await c.query(`UPDATE app.tax_equalisation SET reversal_entry_id = $2 WHERE id = $1`, [
          o.id,
          rev,
        ]);
        const n = (
          await c.query<{ number: number }>('SELECT number FROM app.journal_entry WHERE id = $1', [
            rev,
          ])
        ).rows[0]?.number;
        if (n !== undefined) reversed.push(n);
      }
      if (!needs) {
        // Nothing to settle: no entry of its own (the queue shows nothing left to do).
        return { ok: true as const, entryId: null, number: null, reversed };
      }
      const entryId = (
        await c.query<{ id: string }>(
          `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [
            tenant.officeId,
            tenant.companyId,
            period.id,
            date,
            `Годишно изравняване на данъка за ${q.year} г. (версия ${q.version})`,
            tenant.userId,
          ],
        )
      ).rows[0]?.id;
      if (!entryId) throw new Error('journal_entry insert returned no id');
      const doc = `Изравняване ${q.year} в.${q.version}`;
      const rows: [string, 'D' | 'C', string, string][] = [];
      if (!new Decimal(posting.withhold).isZero()) {
        rows.push([
          personnel,
          'D',
          posting.withhold,
          'Данък за удържане от служителите (ЗДДФЛ, чл. 49, ал. 5)',
        ]);
        rows.push([
          taxAccount,
          'C',
          posting.withhold,
          'Данък за удържане от служителите (ЗДДФЛ, чл. 49, ал. 5)',
        ]);
      }
      if (!new Decimal(posting.refund).isZero()) {
        rows.push([
          taxAccount,
          'D',
          posting.refund,
          'Данък за възстановяване на служителите (ЗДДФЛ, чл. 49, ал. 6)',
        ]);
        rows.push([
          personnel,
          'C',
          posting.refund,
          'Данък за възстановяване на служителите (ЗДДФЛ, чл. 49, ал. 6)',
        ]);
      }
      let n = 0;
      for (const [account, side, amount, description] of rows) {
        await c.query(
          `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side,
                                         amount, description, document_number, document_date)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            tenant.officeId,
            tenant.companyId,
            entryId,
            ++n,
            account,
            side,
            amount,
            description,
            doc,
            date,
          ],
        );
      }
      const number = (
        await c.query<{ number: number }>(
          `UPDATE app.journal_entry SET status = 'posted' WHERE id = $1 RETURNING number`,
          [entryId],
        )
      ).rows[0]?.number;
      if (number === undefined) throw new Error('posting returned no number');
      await c.query(`UPDATE app.tax_equalisation SET entry_id = $2 WHERE id = $1`, [id, entryId]);
      return { ok: true as const, entryId, number, reversed };
    });
  } catch (e) {
    return failure(e, true);
  }
}
