import {
  POSTING_ROLE_LABEL,
  POSTING_ROLES,
  POSTING_SIDE,
  PayrollPosting,
  rolesInUse,
  type PostingRole,
} from '@kantora/domain';
import { DatabaseError, type Pool } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Posting the approved payroll register (docs/phase7-plan.md step 10, ADR-0050): the accounts
 * per company and one entry per approved version; a superseded version's entry is reversed
 * when its correction is posted. Accountants with posting rights do it; they see the
 * register's amounts by role, not the slips.
 */
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const COLUMN: Record<PostingRole, string> = {
  laborExpense: 'labor_expense_id',
  sickExpense: 'sick_expense_id',
  civilExpense: 'civil_expense_id',
  contributionExpense: 'contribution_expense_id',
  personnelPayable: 'personnel_payable_id',
  civilPayable: 'civil_payable_id',
  dooPayable: 'doo_payable_id',
  upfPayable: 'upf_payable_id',
  healthPayable: 'health_payable_id',
  taxPayable: 'tax_payable_id',
  advanceReceivable: 'advance_receivable_id',
  garnishmentPayable: 'garnishment_payable_id',
  staffReceivable: 'staff_receivable_id',
  withheldPayable: 'withheld_payable_id',
};

export type PayrollPostingSettings = Record<PostingRole, string | null>;

class Refused extends Error {}
function failure(e: unknown): { ok: false; error: string } {
  if (e instanceof Refused) return { ok: false, error: e.message };
  if (e instanceof DatabaseError) {
    if (e.code === '42501') return { ok: false, error: 'Нямате право да осчетоводявате.' };
    if (['23514', '23505', '22023', '23503'].includes(e.code ?? '') && /[А-я]/.test(e.message)) {
      return { ok: false, error: e.message };
    }
  }
  throw e;
}

export async function payrollPostingSettings(
  pool: Pool,
  tenant: ReportTenant,
): Promise<PayrollPostingSettings> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<Record<string, string | null>>(
      `SELECT ${POSTING_ROLES.map((x) => COLUMN[x]).join(', ')} FROM app.payroll_posting_setting`,
    );
    const row = r.rows[0];
    return Object.fromEntries(
      POSTING_ROLES.map((x) => [x, row?.[COLUMN[x]] ?? null]),
    ) as PayrollPostingSettings;
  });
}

/** Saves the accounts (a role left out has none); each must be postable, active and need no counterparty or cost object. */
export async function savePayrollPostingSettings(
  pool: Pool,
  tenant: ReportTenant,
  input: Partial<Record<PostingRole, string>>,
): Promise<Result> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const ids = POSTING_ROLES.map((x) => input[x] || null);
      const chosen = ids.filter((x): x is string => x !== null);
      const acc = await c.query<{
        id: string;
        code: string;
        is_postable: boolean;
        is_active: boolean;
        needs_counterparty: boolean;
        needs_cost_object: boolean;
      }>(
        `SELECT id, code, is_postable, is_active, needs_counterparty, needs_cost_object
         FROM app.account WHERE id = ANY($1::uuid[])`,
        [chosen],
      );
      for (const id of chosen) {
        const a = acc.rows.find((x) => x.id === id);
        if (!a) throw new Refused('Няма такава сметка.');
        if (!a.is_postable || !a.is_active) {
          throw new Refused(`Сметка ${a.code} не е активна сметка за осчетоводяване.`);
        }
        if (a.needs_counterparty || a.needs_cost_object) {
          throw new Refused(
            `Сметка ${a.code} иска контрагент или обект, а статията от ведомостта е обобщена. Изберете сметка без тях (служителите не са контрагенти).`,
          );
        }
      }
      await c.query(
        `INSERT INTO app.payroll_posting_setting (office_id, company_id, ${POSTING_ROLES.map((x) => COLUMN[x]).join(', ')})
         VALUES ($1, $2, ${POSTING_ROLES.map((_, i) => `$${i + 3}`).join(', ')})
         ON CONFLICT (company_id) DO UPDATE SET
           ${POSTING_ROLES.map((x) => `${COLUMN[x]} = EXCLUDED.${COLUMN[x]}`).join(', ')}`,
        [tenant.officeId, tenant.companyId, ...ids],
      );
      return { ok: true as const };
    });
  } catch (e) {
    return failure(e);
  }
}

export type PostingQueueItem = {
  id: string;
  year: number;
  month: number;
  version: number;
  status: 'approved' | 'superseded';
  posting: PayrollPosting | null;
  entryNumber: number | null;
  reversalNumber: number | null;
  /** What is left to do: post it, reverse it (after a correction), or nothing. */
  todo: 'post' | 'reverse' | null;
};

export async function payrollPostingQueue(
  pool: Pool,
  tenant: ReportTenant,
): Promise<PostingQueueItem[]> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{
      id: string;
      year: number;
      month: number;
      version: number;
      status: 'approved' | 'superseded';
      posting: unknown;
      entry_number: number | null;
      reversal_number: number | null;
      entry_id: string | null;
      reversal_entry_id: string | null;
    }>(
      `SELECT r.id, r.year, r.month, r.version, r.status, r.posting, r.entry_id, r.reversal_entry_id,
              e.number AS entry_number, v.number AS reversal_number
       FROM app.payroll_run r
       LEFT JOIN app.journal_entry e ON e.id = r.entry_id
       LEFT JOIN app.journal_entry v ON v.id = r.reversal_entry_id
       WHERE r.status <> 'draft'
       ORDER BY r.year DESC, r.month DESC, r.version DESC`,
    );
    return r.rows.map((x) => ({
      id: x.id,
      year: x.year,
      month: x.month,
      version: x.version,
      status: x.status,
      posting: x.posting === null ? null : PayrollPosting.parse(x.posting),
      entryNumber: x.entry_number,
      reversalNumber: x.reversal_number,
      todo:
        x.status === 'approved' && x.entry_id === null && x.posting !== null
          ? 'post'
          : x.status === 'superseded' && x.entry_id !== null && x.reversal_entry_id === null
            ? 'reverse'
            : null,
    }));
  });
}

const MONTHS = [
  'януари',
  'февруари',
  'март',
  'април',
  'май',
  'юни',
  'юли',
  'август',
  'септември',
  'октомври',
  'ноември',
  'декември',
];

export type PostRunResult =
  { ok: true; entryId: string; number: number; reversed: number[] } | { ok: false; error: string };

/**
 * Posts the approved version of a month as one entry dated the month's last day. Entries of
 * superseded versions of the same month are reversed first, on the same date.
 */
export async function postPayrollRun(
  pool: Pool,
  tenant: ReportTenant,
  runId: string,
): Promise<PostRunResult> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('payroll_post'), hashtext($1))`, [
        tenant.companyId,
      ]);
      const r = (
        await c.query<{
          year: number;
          month: number;
          version: number;
          status: string;
          posting: unknown;
          entry_id: string | null;
        }>(
          `SELECT year, month, version, status, posting, entry_id FROM app.payroll_run WHERE id = $1 FOR UPDATE`,
          [runId],
        )
      ).rows[0];
      if (!r) throw new Refused('Няма такава ведомост или нямате право.');
      if (r.status !== 'approved') throw new Refused('Осчетоводява се само одобрената версия.');
      if (r.entry_id !== null) throw new Refused('Ведомостта вече е осчетоводена.');
      if (r.posting === null) {
        throw new Refused(
          'Ведомостта е одобрена без сумите за осчетоводяване. Направете поправка (нова версия).',
        );
      }
      const posting = PayrollPosting.parse(r.posting);
      const label = `${MONTHS[r.month - 1] ?? ''} ${r.year} г.`;
      const p = (
        await c.query<{ id: string; end_date: string; locked: boolean }>(
          `SELECT p.id, p.end_date::text, p.locked_at IS NOT NULL AS locked
           FROM app.period p JOIN app.fiscal_year y ON y.id = p.fiscal_year_id
           WHERE make_date($1, $2, 1) BETWEEN p.start_date AND p.end_date`,
          [r.year, r.month],
        )
      ).rows[0];
      if (!p) throw new Refused(`Няма счетоводен период за ${label}. Първо открийте годината.`);
      if (p.locked) throw new Refused('Периодът е заключен: в него не се осчетоводява.');
      if (p.end_date.slice(0, 7) !== `${r.year}-${String(r.month).padStart(2, '0')}`) {
        throw new Refused('Счетоводният период не съвпада с месеца на ведомостта.');
      }
      const settings = (
        await c.query<Record<string, string | null>>(
          `SELECT ${POSTING_ROLES.map((x) => COLUMN[x]).join(', ')} FROM app.payroll_posting_setting`,
        )
      ).rows[0];
      const roles = rolesInUse(posting);
      const missing = roles.filter((x) => !settings?.[COLUMN[x]]);
      if (missing.length > 0) {
        throw new Refused(
          `Изберете сметки в настройките за осчетоводяване на заплатите: ${missing.map((x) => POSTING_ROLE_LABEL[x]).join('; ')}.`,
        );
      }

      const reversed: number[] = [];
      const old = await c.query<{ id: string; version: number; entry_id: string }>(
        `SELECT id, version, entry_id FROM app.payroll_run
         WHERE year = $1 AND month = $2 AND status = 'superseded'
           AND entry_id IS NOT NULL AND reversal_entry_id IS NULL
         ORDER BY version FOR UPDATE`,
        [r.year, r.month],
      );
      for (const o of old.rows) {
        const rev = (
          await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2, $3) AS id', [
            o.entry_id,
            p.end_date,
            `Сторно: заплати за ${label}, ведомост версия ${o.version} (заменена от версия ${r.version})`,
          ])
        ).rows[0]?.id;
        if (!rev) throw new Error('reversal returned no id');
        await c.query(`UPDATE app.payroll_run SET reversal_entry_id = $2 WHERE id = $1`, [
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

      const description = `Заплати за ${label} (ведомост, версия ${r.version})`;
      const e = await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [tenant.officeId, tenant.companyId, p.id, p.end_date, description, tenant.userId],
      );
      const entryId = e.rows[0]?.id;
      if (!entryId) throw new Error('journal_entry insert returned no id');
      const doc = `Ведомост ${String(r.month).padStart(2, '0')}/${r.year} в.${r.version}`;
      let n = 0;
      for (const role of roles) {
        await c.query(
          `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side,
                                         amount, description, document_number, document_date)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            tenant.officeId,
            tenant.companyId,
            entryId,
            ++n,
            settings?.[COLUMN[role]],
            POSTING_SIDE[role],
            posting[role],
            POSTING_ROLE_LABEL[role],
            doc,
            p.end_date,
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
      await c.query(`UPDATE app.payroll_run SET entry_id = $2 WHERE id = $1`, [runId, entryId]);
      return { ok: true as const, entryId, number, reversed };
    });
  } catch (e) {
    return failure(e);
  }
}
