import {
  matchLines,
  matchProblems,
  suggestMatches,
  type MatchInput,
  type OpenItem,
  type Suggestion,
} from '@kantora/domain';
import { DatabaseError, type Pool, type PoolClient } from 'pg';
import { counterpartyIbanContext } from './bank-import';
import { decryptField, type FieldKeys } from './field-crypto';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Разнасяне (ADR-0027). Open documents come from the ledger (posted lines of the customer
 * and supplier accounts with counterparty and document number, in the fiscal year of the
 * payment). A match posts ONE entry and marks the statement line posted, in one
 * transaction; matches of one company are serialized, so two people cannot pay the same
 * document twice. A match is undone by reversing its entry.
 */
const fmtDate = (d: string) => d.split('-').reverse().join('.');

/** Open documents of the fiscal year, oldest first. */
async function openItems(c: PoolClient, fiscalYearId: string): Promise<OpenItem[]> {
  const r = await c.query<{
    account_id: string;
    counterparty_id: string;
    name: string;
    document_number: string;
    document_date: string | null;
    flow: string;
  }>(
    `SELECT l.account_id, l.counterparty_id, cp.name, l.document_number,
            to_char(min(l.document_date), 'YYYY-MM-DD') AS document_date,
            sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END)::text AS flow
     FROM app.journal_line l
     JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
     JOIN app.period p ON p.id = e.period_id AND p.fiscal_year_id = $1
     JOIN app.counterparty cp ON cp.id = l.counterparty_id
     JOIN app.vat_setting s ON l.account_id IN (s.customer_account_id, s.supplier_account_id)
     WHERE l.counterparty_id IS NOT NULL AND l.document_number IS NOT NULL
     GROUP BY l.account_id, l.counterparty_id, cp.name, l.document_number
     HAVING sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END) <> 0
     ORDER BY min(l.document_date) NULLS LAST, l.document_number`,
    [fiscalYearId],
  );
  return r.rows.map((i) => ({
    accountId: i.account_id,
    counterpartyId: i.counterparty_id,
    counterpartyName: i.name,
    documentNumber: i.document_number,
    documentDate: i.document_date,
    flow: i.flow,
  }));
}

type TxRow = {
  id: string;
  statement_id: string;
  line_no: number;
  date: string;
  amount: string;
  counterparty_name: string;
  iban_enc: string | null;
  iban_index: string | null;
  description: string;
  reference: string;
  status: 'open' | 'posted';
  entry_id: string | null;
  entry_number: number | null;
  counterparty_id: string | null;
  counterparty: string | null;
  bank_name: string;
  bank_currency: string;
  bank_ledger_account_id: string;
  fiscal_year_id: string | null;
  ledger_currency: string | null;
  locked: boolean | null;
};

async function loadTx(c: PoolClient, id: string, lock: boolean): Promise<TxRow | undefined> {
  return (
    await c.query<TxRow>(
      `SELECT t.id, t.statement_id, t.line_no, to_char(t.booking_date, 'YYYY-MM-DD') AS date, t.amount::text,
              t.counterparty_name, t.counterparty_iban_enc AS iban_enc, t.counterparty_iban_index AS iban_index,
              t.description, t.reference, t.status, t.entry_id, e.number AS entry_number,
              t.counterparty_id, cp.name AS counterparty,
              b.name AS bank_name, b.currency AS bank_currency, b.account_id AS bank_ledger_account_id,
              p.fiscal_year_id, y.ledger_currency::text AS ledger_currency, p.locked_at IS NOT NULL AS locked
       FROM app.bank_transaction t
       JOIN app.bank_account b ON b.id = t.bank_account_id
       LEFT JOIN app.journal_entry e ON e.id = t.entry_id
       LEFT JOIN app.counterparty cp ON cp.id = t.counterparty_id
       LEFT JOIN app.period p ON t.booking_date BETWEEN p.start_date AND p.end_date
       LEFT JOIN app.fiscal_year y ON y.id = p.fiscal_year_id
       WHERE t.id = $1 ${lock ? 'FOR UPDATE OF t' : ''}`,
      [id],
    )
  ).rows[0];
}

/** Why the line cannot be matched here, if it cannot. */
function blocker(t: TxRow, hasSettings: boolean): string | null {
  if (!t.fiscal_year_id) return `За датата ${fmtDate(t.date)} фирмата няма период.`;
  if (t.locked) return `Периодът на ${fmtDate(t.date)} е заключен.`;
  if (t.bank_currency !== t.ledger_currency) {
    return `Сметката е в ${t.bank_currency}, а книгите са в ${t.ledger_currency ?? '—'}: валутните плащания ще се разнасят в следваща стъпка.`;
  }
  if (!hasSettings) {
    return 'Изберете сметките за клиенти и доставчици в „ДДС“ → „Настройки“: по тях се търсят отворените документи.';
  }
  return null;
}

async function hasPartySettings(c: PoolClient): Promise<boolean> {
  const s = (
    await c.query<{ ok: boolean }>(
      `SELECT customer_account_id IS NOT NULL AND supplier_account_id IS NOT NULL AS ok FROM app.vat_setting`,
    )
  ).rows[0];
  return s?.ok ?? false;
}

export type MatchScreen = {
  line: {
    id: string;
    statementId: string;
    lineNo: number;
    date: string;
    amount: string;
    counterparty: string;
    counterpartyIban: string | null;
    description: string;
    reference: string;
    status: 'open' | 'posted';
    entryId: string | null;
    entryNumber: number | null;
    matchedCounterparty: string | null;
    bankName: string;
    currency: string;
  };
  blocker: string | null;
  /** Open documents payable in the line's direction. */
  items: OpenItem[];
  suggestions: Suggestion[];
  /** The next open line of the same statement, after this one (then from the start). */
  nextOpenId: string | null;
};

export async function matchScreen(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  transactionId: string,
): Promise<MatchScreen | null> {
  return withTenant(pool, tenant, async (c) => {
    const t = await loadTx(c, transactionId, false);
    if (!t) return null;
    const settings = await hasPartySettings(c);
    const block = t.status === 'open' ? blocker(t, settings) : null;
    let items: OpenItem[] = [];
    let suggestions: Suggestion[] = [];
    if (t.status === 'open' && !block && t.fiscal_year_id) {
      const incoming = !t.amount.startsWith('-');
      items = (await openItems(c, t.fiscal_year_id)).filter(
        (i) => !i.flow.startsWith('-') === incoming,
      );
      const known = t.iban_index
        ? (
            await c.query<{ counterparty_id: string }>(
              `SELECT DISTINCT counterparty_id FROM app.bank_transaction
               WHERE counterparty_iban_index = $1 AND counterparty_id IS NOT NULL`,
              [t.iban_index],
            )
          ).rows.map((r) => r.counterparty_id)
        : [];
      suggestions = suggestMatches(
        {
          amount: t.amount,
          counterpartyName: t.counterparty_name,
          description: t.description,
          reference: t.reference,
          ibanCounterpartyIds: known,
        },
        items,
      );
    }
    const next = (
      await c.query<{ id: string }>(
        `SELECT id FROM app.bank_transaction
         WHERE statement_id = $1 AND status = 'open' AND id <> $2
         ORDER BY line_no <= $3, line_no LIMIT 1`,
        [t.statement_id, t.id, t.line_no],
      )
    ).rows[0]?.id;
    return {
      line: {
        id: t.id,
        statementId: t.statement_id,
        lineNo: t.line_no,
        date: t.date,
        amount: t.amount,
        counterparty: t.counterparty_name,
        counterpartyIban: t.iban_enc
          ? decryptField(keys, t.iban_enc, counterpartyIbanContext(tenant.companyId))
          : null,
        description: t.description,
        reference: t.reference,
        status: t.status,
        entryId: t.entry_id,
        entryNumber: t.entry_number,
        matchedCounterparty: t.counterparty,
        bankName: t.bank_name,
        currency: t.bank_currency,
      },
      blocker: block,
      items,
      suggestions,
      nextOpenId: next ?? null,
    };
  });
}

export type MatchRequest = {
  transactionId: string;
  allocations: {
    accountId: string;
    counterpartyId: string;
    documentNumber: string;
    amount: string;
  }[];
  rest: { accountId: string; counterpartyId: string | null; amount: string } | null;
};

export type MatchResult = { ok: true; entryNumber: number } | { ok: false; problems: string[] };

const itemKey = (i: { accountId: string; counterpartyId: string; documentNumber: string }) =>
  `${i.accountId}|${i.counterpartyId}|${i.documentNumber}`;

/** Posts the payment of the line against the chosen documents (and the rest), or nothing. */
export async function postMatch(
  pool: Pool,
  tenant: ReportTenant,
  req: MatchRequest,
): Promise<MatchResult> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      // One match at a time per company: the open balances below stay true until COMMIT.
      await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('bank_match:' || $1, 0))`, [
        tenant.companyId,
      ]);
      const t = await loadTx(c, req.transactionId, true);
      if (!t) return { ok: false, problems: ['Редът не е намерен.'] };
      if (t.status !== 'open') return { ok: false, problems: ['Редът вече е разнесен.'] };
      const block = blocker(t, await hasPartySettings(c));
      if (block || !t.fiscal_year_id) return { ok: false, problems: [block ?? 'Няма период.'] };

      const open = new Map((await openItems(c, t.fiscal_year_id)).map((i) => [itemKey(i), i]));
      const input: MatchInput = { allocations: [], rest: null };
      for (const a of req.allocations) {
        const item = open.get(itemKey(a));
        if (!item) {
          return {
            ok: false,
            problems: [`Документ № ${a.documentNumber} вече не е отворен. Презаредете екрана.`],
          };
        }
        input.allocations.push({ item, amount: a.amount });
      }
      if (req.rest) {
        if (req.rest.accountId === t.bank_ledger_account_id) {
          return { ok: false, problems: ['Остатъкът не може да е по сметката на банката.'] };
        }
        input.rest = { accountId: req.rest.accountId, amount: req.rest.amount };
      }
      const problems = matchProblems(t.amount, input);
      if (problems.length) return { ok: false, problems };

      const period = (
        await c.query<{ id: string }>(
          'SELECT id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
          [t.date],
        )
      ).rows[0];
      if (!period) return { ok: false, problems: ['За тази дата фирмата няма период.'] };
      const what = [t.counterparty_name, t.description].filter((s) => s.trim()).join(': ');
      const e = await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          tenant.officeId,
          tenant.companyId,
          period.id,
          t.date,
          `${t.bank_name}, извлечение ред ${t.line_no}${what ? `: ${what}` : ''}`.slice(0, 500),
          tenant.userId,
        ],
      );
      const entryId = e.rows[0]?.id;
      if (!entryId) throw new Error('journal_entry insert returned no id');
      let k = 0;
      for (const l of matchLines(
        t.bank_ledger_account_id,
        t.amount,
        input,
        req.rest?.counterpartyId ?? null,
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
            (t.description || t.counterparty_name || 'Банково плащане').slice(0, 500),
            l.counterpartyId,
            l.documentNumber,
            l.documentDate,
          ],
        );
      }
      const posted = await c.query<{ number: number }>(
        `UPDATE app.journal_entry SET status = 'posted' WHERE id = $1 RETURNING number`,
        [entryId],
      );
      const parties = new Set([
        ...input.allocations.map((a) => a.item.counterpartyId),
        ...(req.rest?.counterpartyId ? [req.rest.counterpartyId] : []),
      ]);
      await c.query(
        `UPDATE app.bank_transaction SET status = 'posted', entry_id = $2, counterparty_id = $3 WHERE id = $1`,
        [t.id, entryId, parties.size === 1 ? [...parties][0] : null],
      );
      return { ok: true, entryNumber: posted.rows[0]?.number ?? 0 };
    });
  } catch (err) {
    if (
      err instanceof DatabaseError &&
      ['23514', '22023', '42501', 'P0001'].includes(err.code ?? '')
    ) {
      return { ok: false, problems: [err.message] };
    }
    if (err instanceof DatabaseError && err.code === '23503') {
      return { ok: false, problems: ['Сметката или контрагентът не са намерени.'] };
    }
    throw err;
  }
}

/** Undoes a match: the entry is reversed on the line's date and the line is open again. */
export async function undoMatch(
  pool: Pool,
  tenant: ReportTenant,
  transactionId: string,
): Promise<{ ok: true } | { ok: false; problems: string[] }> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('bank_match:' || $1, 0))`, [
        tenant.companyId,
      ]);
      const t = await loadTx(c, transactionId, true);
      if (!t) return { ok: false, problems: ['Редът не е намерен.'] };
      if (t.status !== 'posted' || !t.entry_id) {
        return { ok: false, problems: ['Редът не е разнесен.'] };
      }
      // The entry may already have been reversed from the journal; then only the line reopens.
      const reversed = (
        await c.query('SELECT 1 FROM app.journal_entry WHERE reverses_entry_id = $1', [t.entry_id])
      ).rowCount;
      if (!reversed) {
        await c.query('SELECT app.reverse_entry($1, $2, $3)', [
          t.entry_id,
          t.date,
          `Отмяна на разнасяне: ${t.bank_name}, извлечение ред ${t.line_no}`,
        ]);
      }
      await c.query(
        `UPDATE app.bank_transaction SET status = 'open', entry_id = NULL, counterparty_id = NULL WHERE id = $1`,
        [t.id],
      );
      return { ok: true };
    });
  } catch (err) {
    if (
      err instanceof DatabaseError &&
      ['23514', '22023', '42501', 'P0001'].includes(err.code ?? '')
    ) {
      return { ok: false, problems: [err.message] };
    }
    throw err;
  }
}
