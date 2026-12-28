import type { PoolClient } from 'pg';

export type NewJournalLine = {
  accountId: string | undefined;
  side: 'D' | 'C';
  amount: string;
  description: string;
  counterpartyId?: string | null | undefined;
  documentNumber?: string | null | undefined;
  documentDate?: string | null | undefined;
  costObjectId?: string | null | undefined;
  currency?: string | null | undefined;
  currencyAmount?: string | null | undefined;
  opening?: boolean;
  quantity?: string | null | undefined;
};

/** One statement carries this many lines. */
const BATCH = 5000;

/**
 * Adds the lines of draft entries, numbered from 1 in each entry in the order given. In batches,
 * not one statement per line: carrying forward 40 000 balances took 84 s, all the time holding the
 * audit log of the office (ADR-0070). The triggers still check and log every line.
 */
export async function insertLinesOfEntries(
  c: PoolClient,
  entries: readonly { id: string | undefined; lines: readonly NewJournalLine[] }[],
): Promise<void> {
  const rows = entries.flatMap(({ id, lines }) =>
    lines.map((l, i) => ({
      entry_id: id,
      line_no: i + 1,
      account_id: l.accountId,
      side: l.side,
      amount: l.amount,
      description: l.description,
      counterparty_id: l.counterpartyId,
      document_number: l.documentNumber,
      document_date: l.documentDate,
      cost_object_id: l.costObjectId,
      doc_currency: l.currency,
      doc_amount: l.currencyAmount,
      is_opening: l.opening ?? false,
      quantity: l.quantity,
    })),
  );
  for (let i = 0; i < rows.length; i += BATCH) {
    await c.query(
      `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount,
                                     description, counterparty_id, document_number, document_date,
                                     cost_object_id, doc_currency, doc_amount, is_opening, quantity)
       SELECT app.current_office_id(), app.current_company_id(), r.entry_id, r.line_no, r.account_id, r.side,
              r.amount, r.description, r.counterparty_id, r.document_number, r.document_date,
              r.cost_object_id, r.doc_currency, r.doc_amount, r.is_opening, r.quantity
         FROM ROWS FROM (jsonb_to_recordset($1::jsonb) AS (
                entry_id uuid, line_no int, account_id uuid, side app.entry_side, amount numeric,
                description text, counterparty_id uuid, document_number text, document_date date,
                cost_object_id uuid, doc_currency text, doc_amount numeric, is_opening boolean,
                quantity numeric)) WITH ORDINALITY AS r
        ORDER BY r.ordinality`,
      [JSON.stringify(rows.slice(i, i + BATCH))],
    );
  }
}

export const insertJournalLines = (
  c: PoolClient,
  entryId: string | undefined,
  lines: readonly NewJournalLine[],
): Promise<void> => insertLinesOfEntries(c, [{ id: entryId, lines }]);
