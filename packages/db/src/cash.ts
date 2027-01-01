import {
  CASH_ORDER_TITLE,
  cashBook,
  cashLimitIn,
  cashOrderLines,
  cashOrderProblems,
  reachesCashLimit,
  type CashBook,
  type CashBookLine,
  type CashKind,
} from '@kantora/domain';
import { DatabaseError, type Pool, type PoolClient } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Каса (ADR-0025): cash desks, cash orders posted with their entry in ONE transaction,
 * annulment by reversal, the cash book. Orders of one desk are serialized by a row lock
 * on the desk, so numbers have no gaps and the balance check sees every earlier order.
 */
export type CashDesk = {
  id: string;
  name: string;
  accountId: string;
  accountLabel: string;
  isActive: boolean;
};

export async function cashDesks(pool: Pool, tenant: ReportTenant): Promise<CashDesk[]> {
  return withTenant(pool, tenant, async (c) =>
    (
      await c.query<{
        id: string;
        name: string;
        account_id: string;
        label: string;
        is_active: boolean;
      }>(
        `SELECT d.id, d.name, d.account_id, a.code || ' ' || a.name AS label, d.is_active
         FROM app.cash_desk d JOIN app.account a ON a.id = d.account_id
         ORDER BY d.is_active DESC, d.name`,
      )
    ).rows.map((d) => ({
      id: d.id,
      name: d.name,
      accountId: d.account_id,
      accountLabel: d.label,
      isActive: d.is_active,
    })),
  );
}

export async function createCashDesk(
  pool: Pool,
  tenant: ReportTenant,
  input: { name: string; accountId: string },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const id = await withTenant(
      pool,
      tenant,
      async (c) =>
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.cash_desk (office_id, company_id, name, account_id) VALUES ($1, $2, $3, $4) RETURNING id`,
            [tenant.officeId, tenant.companyId, input.name.trim(), input.accountId],
          )
        ).rows[0]?.id ?? '',
    );
    return { ok: true, id };
  } catch (e) {
    if (e instanceof DatabaseError && e.code === '23505') {
      return { ok: false, error: 'За тази сметка вече има каса.' };
    }
    if (e instanceof DatabaseError && e.code === '42501') {
      return { ok: false, error: 'Нямате право да променяте касите.' };
    }
    throw e;
  }
}

export type CashOrderInput = {
  deskId: string;
  kind: CashKind;
  orderDate: string;
  personName: string;
  counterpartyId: string | null;
  basis: string;
  amount: string;
  contraAccountId: string;
  documentNumber: string | null;
  documentDate: string | null;
  /** The user saw the warning about the cash payment limit and confirmed. */
  confirmLimit: boolean;
};
export type CashPostResult =
  | { ok: true; orderId: string; number: number; entryNumber: number }
  | { ok: false; problems: string[]; limitWarning?: string };

class Refused extends Error {}

const fmtDate = (d: string) => d.split('-').reverse().join('.');

/** The lowest end-of-day balance of the cash account from `from` to the end of the year. */
async function lowestBalance(
  c: PoolClient,
  accountId: string,
  fiscalYearId: string,
  from: string,
): Promise<{ date: string; balance: string } | null> {
  const r = await c.query<{ d: string; run: string }>(
    `WITH daily AS (
       SELECT e.entry_date AS d, sum(CASE WHEN l.side = 'D' THEN l.amount ELSE -l.amount END) AS v
       FROM app.journal_line l
       JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
       JOIN app.period p ON p.id = e.period_id
       WHERE l.account_id = $1 AND p.fiscal_year_id = $2
       GROUP BY e.entry_date
     ), running AS (SELECT d, sum(v) OVER (ORDER BY d) AS run FROM daily)
     SELECT to_char(d, 'YYYY-MM-DD') AS d, run::text FROM running
     WHERE d >= $3::date AND run < 0 ORDER BY d LIMIT 1`,
    [accountId, fiscalYearId, from],
  );
  const row = r.rows[0];
  return row ? { date: row.d, balance: row.run } : null;
}

export async function postCashOrder(
  pool: Pool,
  tenant: ReportTenant,
  input: CashOrderInput,
): Promise<CashPostResult> {
  const problems = cashOrderProblems(input);
  if (problems.length) return { ok: false, problems };
  try {
    return await withTenant(pool, tenant, async (c) => {
      const desk = (
        await c.query<{ account_id: string; is_active: boolean }>(
          'SELECT account_id, is_active FROM app.cash_desk WHERE id = $1 FOR UPDATE',
          [input.deskId],
        )
      ).rows[0];
      if (!desk) return { ok: false, problems: ['Изберете каса.'] };
      if (!desk.is_active) return { ok: false, problems: ['Касата е неактивна.'] };
      if (desk.account_id === input.contraAccountId) {
        return {
          ok: false,
          problems: ['Кореспондиращата сметка не може да е сметката на касата.'],
        };
      }
      const period = (
        await c.query<{ id: string; fiscal_year_id: string; currency: 'BGN' | 'EUR' }>(
          `SELECT p.id, p.fiscal_year_id, y.ledger_currency AS currency
           FROM app.period p JOIN app.fiscal_year y ON y.id = p.fiscal_year_id
           WHERE $1::date BETWEEN p.start_date AND p.end_date`,
          [input.orderDate],
        )
      ).rows[0];
      if (!period) return { ok: false, problems: ['За тази дата фирмата няма период.'] };

      // Закон за ограничаване на плащанията в брой, чл. 3: a warning to confirm, not a block.
      const limitBgn = (
        await c.query<{ v: string }>(
          `SELECT value_numeric::text AS v FROM app.legal_parameter
           WHERE key = 'cash_payment_limit_bgn' AND valid_from <= $1 AND (valid_to IS NULL OR $1 <= valid_to)`,
          [input.orderDate],
        )
      ).rows[0]?.v;
      if (limitBgn && !input.confirmLimit) {
        const limit = cashLimitIn(limitBgn, period.currency);
        if (reachesCashLimit(input.amount, limit)) {
          return {
            ok: false,
            problems: [],
            limitWarning: `Сумата е равна на или над ${limit.replace('.', ',')} ${period.currency}: по Закона за ограничаване на плащанията в брой (чл. 3) такова плащане се извършва само по банков път. Потвърдете, ако плащането е по изключение от чл. 2.`,
          };
        }
      }

      const year = Number(input.orderDate.slice(0, 4));
      const number =
        (
          await c.query<{ n: number }>(
            `SELECT coalesce(max(number), 0) + 1 AS n FROM app.cash_order
             WHERE desk_id = $1 AND kind = $2 AND year = $3`,
            [input.deskId, input.kind, year],
          )
        ).rows[0]?.n ?? 1;
      const title = `${CASH_ORDER_TITLE[input.kind]} № ${number}`;
      const e = await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          tenant.officeId,
          tenant.companyId,
          period.id,
          input.orderDate,
          `${title}: ${input.basis.trim()}`.slice(0, 500),
          tenant.userId,
        ],
      );
      const entryId = e.rows[0]?.id;
      if (!entryId) throw new Error('journal_entry insert returned no id');
      let k = 0;
      for (const l of cashOrderLines(
        input.kind,
        desk.account_id,
        input.contraAccountId,
        input.amount,
      )) {
        await c.query(
          `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount, description,
                                         counterparty_id, document_number, document_date)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            tenant.officeId,
            tenant.companyId,
            entryId,
            ++k,
            l.accountId,
            l.side,
            l.amount,
            l.cash ? title : input.basis.trim().slice(0, 500),
            l.cash ? null : input.counterpartyId,
            l.cash ? null : input.documentNumber?.trim() || null,
            l.cash ? null : input.documentDate,
          ],
        );
      }
      const posted = await c.query<{ number: number }>(
        `UPDATE app.journal_entry SET status = 'posted' WHERE id = $1 RETURNING number`,
        [entryId],
      );
      const o = await c.query<{ id: string }>(
        `INSERT INTO app.cash_order (office_id, company_id, desk_id, kind, year, number, order_date, person_name,
                                     counterparty_id, basis, amount, contra_account_id, document_number, document_date,
                                     entry_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
        [
          tenant.officeId,
          tenant.companyId,
          input.deskId,
          input.kind,
          year,
          number,
          input.orderDate,
          input.personName.trim(),
          input.counterpartyId,
          input.basis.trim(),
          input.amount,
          input.contraAccountId,
          input.documentNumber?.trim() || null,
          input.documentDate,
          entryId,
          tenant.userId,
        ],
      );
      const low = await lowestBalance(c, desk.account_id, period.fiscal_year_id, input.orderDate);
      if (low) {
        throw new Refused(
          `Наличността в касата ще стане отрицателна на ${fmtDate(low.date)} (${low.balance.replace('.', ',')}). Касата не може да плати повече, отколкото има.`,
        );
      }
      return {
        ok: true,
        orderId: o.rows[0]?.id ?? '',
        number,
        entryNumber: posted.rows[0]?.number ?? 0,
      };
    });
  } catch (err) {
    if (err instanceof Refused) return { ok: false, problems: [err.message] };
    if (
      err instanceof DatabaseError &&
      ['23514', '22023', '42501', 'P0001'].includes(err.code ?? '')
    ) {
      return { ok: false, problems: [err.message] };
    }
    throw err;
  }
}

/** ЗСч чл. 8: a wrong order is annulled (reversal on its date) and a new one is issued. */
export async function annulCashOrder(
  pool: Pool,
  tenant: ReportTenant,
  orderId: string,
): Promise<{ ok: true } | { ok: false; problems: string[] }> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const o = (
        await c.query<{
          desk_id: string;
          entry_id: string;
          order_date: string;
          status: string;
          kind: CashKind;
          number: number;
        }>(
          `SELECT desk_id, entry_id, to_char(order_date, 'YYYY-MM-DD') AS order_date, status, kind, number
           FROM app.cash_order WHERE id = $1`,
          [orderId],
        )
      ).rows[0];
      if (!o) return { ok: false, problems: ['Ордерът не е намерен.'] };
      if (o.status !== 'posted') return { ok: false, problems: ['Ордерът вече е анулиран.'] };
      const desk = (
        await c.query<{ account_id: string }>(
          'SELECT account_id FROM app.cash_desk WHERE id = $1 FOR UPDATE',
          [o.desk_id],
        )
      ).rows[0];
      const rev = (
        await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2, $3) AS id', [
          o.entry_id,
          o.order_date,
          `Анулиране: ${CASH_ORDER_TITLE[o.kind]} № ${o.number}`,
        ])
      ).rows[0]?.id;
      await c.query(
        `UPDATE app.cash_order SET status = 'annulled', annul_entry_id = $2 WHERE id = $1`,
        [orderId, rev],
      );
      const fy = (
        await c.query<{ fiscal_year_id: string }>(
          'SELECT p.fiscal_year_id FROM app.journal_entry e JOIN app.period p ON p.id = e.period_id WHERE e.id = $1',
          [o.entry_id],
        )
      ).rows[0]?.fiscal_year_id;
      if (desk && fy) {
        const low = await lowestBalance(c, desk.account_id, fy, o.order_date);
        if (low) {
          throw new Refused(
            `След анулирането наличността в касата става отрицателна на ${fmtDate(low.date)} (${low.balance.replace('.', ',')}). Първо анулирайте по-късните плащания.`,
          );
        }
      }
      return { ok: true };
    });
  } catch (err) {
    if (err instanceof Refused) return { ok: false, problems: [err.message] };
    if (
      err instanceof DatabaseError &&
      ['23514', '22023', '42501', 'P0001'].includes(err.code ?? '')
    ) {
      return { ok: false, problems: [err.message] };
    }
    throw err;
  }
}

export type CashOrderRow = {
  id: string;
  kind: CashKind;
  number: number;
  orderDate: string;
  personName: string;
  basis: string;
  amount: string;
  status: 'posted' | 'annulled';
  entryNumber: number | null;
};

/** Orders of a desk dated in the period, or in its whole year. */
export async function cashOrders(
  pool: Pool,
  tenant: ReportTenant,
  deskId: string,
  periodId: string,
  wholeYear = false,
): Promise<CashOrderRow[]> {
  return withTenant(pool, tenant, async (c) =>
    (
      await c.query<{
        id: string;
        kind: CashKind;
        number: number;
        order_date: string;
        person_name: string;
        basis: string;
        amount: string;
        status: 'posted' | 'annulled';
        entry_number: number | null;
      }>(
        `SELECT o.id, o.kind, o.number, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, o.person_name, o.basis,
                o.amount::text, o.status, e.number AS entry_number
         FROM app.cash_order o
         JOIN app.period p ON p.id = $2 AND o.order_date BETWEEN ${
           wholeYear
             ? `date_trunc('year', p.start_date)::date AND (date_trunc('year', p.start_date) + interval '1 year - 1 day')::date`
             : 'p.start_date AND p.end_date'
         }
         LEFT JOIN app.journal_entry e ON e.id = o.entry_id
         WHERE o.desk_id = $1
         ORDER BY o.order_date, o.kind, o.number`,
        [deskId, periodId],
      )
    ).rows.map((o) => ({
      id: o.id,
      kind: o.kind,
      number: o.number,
      orderDate: o.order_date,
      personName: o.person_name,
      basis: o.basis,
      amount: o.amount,
      status: o.status,
      entryNumber: o.entry_number,
    })),
  );
}

export type CashOrderDocument = CashOrderRow & {
  companyName: string;
  deskName: string;
  contraAccount: string;
  counterparty: string | null;
  documentNumber: string | null;
  documentDate: string | null;
  compiler: string;
  currency: 'BGN' | 'EUR';
};

/** One order with what its printed form needs (ЗСч чл. 6, ал. 3). */
export async function cashOrderDocument(
  pool: Pool,
  tenant: ReportTenant,
  orderId: string,
): Promise<CashOrderDocument | null> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{
      id: string;
      kind: CashKind;
      number: number;
      order_date: string;
      person_name: string;
      basis: string;
      amount: string;
      status: 'posted' | 'annulled';
      entry_number: number | null;
      company_name: string;
      desk_name: string;
      contra: string;
      counterparty: string | null;
      document_number: string | null;
      document_date: string | null;
      compiler: string;
      currency: 'BGN' | 'EUR';
    }>(
      `SELECT o.id, o.kind, o.number, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, o.person_name, o.basis,
              o.amount::text, o.status, e.number AS entry_number, co.name AS company_name, d.name AS desk_name,
              a.code || ' ' || a.name AS contra, cp.name AS counterparty, o.document_number,
              to_char(o.document_date, 'YYYY-MM-DD') AS document_date,
              coalesce(nullif(u.full_name, ''), u.email) AS compiler, y.ledger_currency AS currency
       FROM app.cash_order o
       JOIN app.company co ON co.id = o.company_id
       JOIN app.cash_desk d ON d.id = o.desk_id
       JOIN app.account a ON a.id = o.contra_account_id
       JOIN app.journal_entry e ON e.id = o.entry_id
       JOIN app.period p ON p.id = e.period_id
       JOIN app.fiscal_year y ON y.id = p.fiscal_year_id
       LEFT JOIN app.counterparty cp ON cp.id = o.counterparty_id
       LEFT JOIN app.users u ON u.id = o.created_by
       WHERE o.id = $1`,
      [orderId],
    );
    const o = r.rows[0];
    if (!o) return null;
    return {
      id: o.id,
      kind: o.kind,
      number: o.number,
      orderDate: o.order_date,
      personName: o.person_name,
      basis: o.basis,
      amount: o.amount,
      status: o.status,
      entryNumber: o.entry_number,
      companyName: o.company_name,
      deskName: o.desk_name,
      contraAccount: o.contra,
      counterparty: o.counterparty,
      documentNumber: o.document_number,
      documentDate: o.document_date,
      compiler: o.compiler,
      currency: o.currency,
    };
  });
}

/**
 * The cash book of a desk for a month: every posted line of its cash account, with the
 * order it belongs to. Opening = the year's opening lines and the months before.
 */
export async function cashBookReport(
  pool: Pool,
  tenant: ReportTenant,
  deskId: string,
  periodId: string,
): Promise<CashBook | null> {
  return withTenant(pool, tenant, async (c) => {
    const desk = (
      await c.query<{ account_id: string }>('SELECT account_id FROM app.cash_desk WHERE id = $1', [
        deskId,
      ])
    ).rows[0];
    const per = (
      await c.query<{ fiscal_year_id: string; month: number }>(
        'SELECT fiscal_year_id, month FROM app.period WHERE id = $1',
        [periodId],
      )
    ).rows[0];
    if (!desk || !per) return null;
    const opening =
      (
        await c.query<{ v: string }>(
          `SELECT coalesce(sum(CASE WHEN l.side = 'D' THEN l.amount ELSE -l.amount END), 0)::text AS v
         FROM app.journal_line l
         JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
         JOIN app.period p ON p.id = e.period_id
         WHERE l.account_id = $1 AND p.fiscal_year_id = $2 AND (p.month < $3 OR l.is_opening)`,
          [desk.account_id, per.fiscal_year_id, per.month],
        )
      ).rows[0]?.v ?? '0';
    const rows = await c.query<{
      date: string;
      entry_number: number;
      description: string;
      side: 'D' | 'C';
      amount: string;
      kind: CashKind | null;
      number: number | null;
      person: string | null;
      annulment: boolean | null;
    }>(
      `SELECT to_char(e.entry_date, 'YYYY-MM-DD') AS date, e.number AS entry_number, e.description, l.side,
              l.amount::text, o.kind, o.number, o.person_name AS person, (o.annul_entry_id = e.id) AS annulment
       FROM app.journal_line l
       JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
       LEFT JOIN app.cash_order o ON o.entry_id = e.id OR o.annul_entry_id = e.id
       WHERE l.account_id = $1 AND e.period_id = $2 AND NOT l.is_opening
       ORDER BY e.entry_date, e.number, l.line_no`,
      [desk.account_id, periodId],
    );
    const lines: CashBookLine[] = rows.rows.map((x) => ({
      date: x.date,
      entryNumber: x.entry_number,
      description: x.description,
      side: x.side,
      amount: x.amount,
      order:
        x.kind && x.number !== null
          ? {
              kind: x.kind,
              number: x.number,
              person: x.person ?? '',
              annulment: x.annulment === true,
            }
          : null,
    }));
    return cashBook(opening, lines);
  });
}
