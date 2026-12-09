import {
  reconcileVat,
  type ReconDocument,
  type ReconOtherLine,
  type VatReconciliation,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';
import { loadVatSettings, vatLedger, type VatLedger } from './vat';

/**
 * The two VAT ledgers of a month reconciled with the turnover of the VAT accounts chosen
 * in the VAT settings (ADR-0022). Sales: column 02-20 against the output VAT account
 * (credit − debit). Purchases: columns 03-41 + 03-42 against the input VAT account
 * (debit − credit). Only posted entries of the month count; opening lines do not.
 */
export type VatReconciliationSide = VatReconciliation & {
  book: 'sales' | 'purchases';
  account: { code: string; name: string } | null;
};
export type VatReconciliationReport = {
  month: string;
  sides: VatReconciliationSide[];
  problems: string[];
};

const ledgerVatOf = (book: 'sales' | 'purchases', fields: Record<string, string>) =>
  book === 'sales'
    ? new Decimal(fields['02-20'] ?? '0')
    : new Decimal(fields['03-41'] ?? '0').plus(fields['03-42'] ?? '0');

export async function vatReconciliation(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<VatReconciliationReport> {
  const [sales, purchases] = await Promise.all([
    vatLedger(pool, tenant, periodId, 'sales'),
    vatLedger(pool, tenant, periodId, 'purchases'),
  ]);
  return withTenant(pool, tenant, async (c) => {
    const settings = await loadVatSettings(c);
    const problems: string[] = [];
    const sides: VatReconciliationSide[] = [];
    for (const [led, accountId] of [
      [sales, settings.outputVatAccountId],
      [purchases, settings.inputVatAccountId],
    ] as [VatLedger, string | null][]) {
      if (!accountId) {
        problems.push(
          led.book === 'sales'
            ? 'Изберете сметката „ДДС за продажбите“ в настройките на ДДС.'
            : 'Изберете сметката „ДДС за покупките“ в настройките на ДДС.',
        );
        continue;
      }
      // Account growth sign: output VAT by credit, input VAT by debit.
      const grow = led.book === 'sales' ? 'C' : 'D';
      const signed = `CASE WHEN l.side = '${grow}' THEN l.amount ELSE -l.amount END`;
      const acc = (
        await c.query<{ code: string; name: string }>(
          'SELECT code, name FROM app.account WHERE id = $1',
          [accountId],
        )
      ).rows[0];
      const turnover =
        (
          await c.query<{ v: string }>(
            `SELECT coalesce(sum(${signed}), 0)::text AS v
           FROM app.journal_line l JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
           WHERE e.period_id = $1 AND l.account_id = $2 AND NOT l.is_opening`,
            [periodId, accountId],
          )
        ).rows[0]?.v ?? '0';
      // Documents in this ledger or posted this month, with their entry on the account.
      const docs = await c.query<{
        id: string;
        number: string;
        ledger_month: string;
        in_ledger: boolean;
        entry_in_period: boolean;
        account_vat: string;
        no_credit_vat: string;
      }>(
        `SELECT d.id, d.number, to_char(d.ledger_month, 'YYYY-MM-DD') AS ledger_month,
                d.ledger_month = $3::date AS in_ledger,
                e.period_id = $1 AS entry_in_period,
                coalesce((SELECT sum(${signed}) FROM app.journal_line l
                          WHERE l.entry_id = e.id AND l.account_id = $2 AND e.period_id = $1), 0)::text AS account_vat,
                coalesce((SELECT sum(CASE WHEN d.kind = 'credit_note' THEN -x.vat_amount ELSE x.vat_amount END)
                          FROM app.vat_document_line x
                          WHERE x.document_id = d.id AND x.treatment = 'no_credit'), 0)::text AS no_credit_vat
         FROM app.vat_document d JOIN app.journal_entry e ON e.id = d.entry_id
         WHERE d.status = 'posted' AND d.direction = $4
           AND (d.ledger_month = $3::date OR e.period_id = $1)
         ORDER BY d.issue_date, d.number`,
        [periodId, accountId, led.month, led.book === 'sales' ? 'sale' : 'purchase'],
      );
      const inLedger = new Map(led.records.map((r) => [r.documentId, r.fields]));
      const documents: ReconDocument[] = docs.rows.map((d) => {
        const fields = inLedger.get(d.id);
        return {
          number: d.number,
          inLedger: d.in_ledger,
          entryInPeriod: d.entry_in_period,
          ledgerMonth: d.ledger_month,
          ledgerVat: fields ? ledgerVatOf(led.book, fields).toFixed(2) : '0.00',
          accountVat: d.account_vat,
          noCreditVat: led.book === 'purchases' ? d.no_credit_vat : '0',
        };
      });
      // Entries on the account this month that belong to no VAT document.
      const other = await c.query<{
        number: number;
        date: string;
        description: string;
        amount: string;
        reverses_document: string | null;
      }>(
        `SELECT e.number, to_char(e.entry_date, 'YYYY-MM-DD') AS date, e.description,
                sum(${signed})::text AS amount,
                (SELECT rd.number FROM app.vat_document rd WHERE rd.entry_id = e.reverses_entry_id) AS reverses_document
         FROM app.journal_line l JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
         WHERE e.period_id = $1 AND l.account_id = $2 AND NOT l.is_opening
           AND NOT EXISTS (SELECT 1 FROM app.vat_document d WHERE d.entry_id = e.id)
         GROUP BY e.id ORDER BY e.number`,
        [periodId, accountId],
      );
      const others: ReconOtherLine[] = other.rows.map((o) => ({
        entryNumber: o.number,
        date: o.date,
        description: o.description,
        amount: o.amount,
        reversesDocument: o.reverses_document,
      }));
      const ledgerVat = led.records
        .reduce((s, r) => s.plus(ledgerVatOf(led.book, r.fields)), new Decimal(0))
        .toFixed(2);
      sides.push({
        book: led.book,
        account: acc ? { code: acc.code, name: acc.name } : null,
        ...reconcileVat(ledgerVat, turnover, documents, others),
      });
    }
    return { month: sales.month, sides, problems };
  });
}
