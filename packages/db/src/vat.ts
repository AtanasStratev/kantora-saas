import {
  ledgerCounterpartyId,
  CHARGE_BASIS_SUPPLY_CODE,
  purchaseLedgerFields,
  salesLedgerFields,
  treatmentRate,
  VAT_KIND_CODE,
  vatDocumentProblems,
  vatPostingLines,
  type LedgerSign,
  type VatChargeBasis,
  type VatDirection,
  type VatDocumentKind,
  type VatInvoiceKind,
  type VatLine,
  type VatSettings,
  type VatTreatment,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import { DatabaseError, type Pool, type PoolClient } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * VAT documents (ADR-0018): the rates valid on a date (only from legal_parameter), the
 * company's VAT settings, and saving + posting a document with its journal entry in ONE
 * transaction. The database checks the rates again when the document is posted.
 */
export type VatRate = { key: string; percent: string; sourceRef: string };

export async function vatRates(c: PoolClient, date: string): Promise<VatRate[]> {
  const r = await c.query<{ key: string; percent: string; source_ref: string }>(
    `SELECT key, value_numeric::text AS percent, source_ref FROM app.legal_parameter
     WHERE key LIKE 'vat\\_rate\\_%' AND value_numeric IS NOT NULL
       AND valid_from <= $1 AND (valid_to IS NULL OR $1 <= valid_to)
     ORDER BY value_numeric DESC, key`,
    [date],
  );
  return r.rows.map((x) => ({
    key: x.key,
    percent: new Decimal(x.percent).toString(),
    sourceRef: x.source_ref,
  }));
}

export async function loadVatSettings(c: PoolClient): Promise<VatSettings> {
  const r = await c.query<{
    input_vat_account_id: string | null;
    output_vat_account_id: string | null;
    supplier_account_id: string | null;
    customer_account_id: string | null;
  }>(
    'SELECT input_vat_account_id, output_vat_account_id, supplier_account_id, customer_account_id FROM app.vat_setting',
  );
  const s = r.rows[0];
  return {
    inputVatAccountId: s?.input_vat_account_id ?? null,
    outputVatAccountId: s?.output_vat_account_id ?? null,
    supplierAccountId: s?.supplier_account_id ?? null,
    customerAccountId: s?.customer_account_id ?? null,
  };
}

export async function saveVatSettings(
  pool: Pool,
  tenant: ReportTenant,
  s: VatSettings,
): Promise<void> {
  await withTenant(pool, tenant, (c) =>
    c.query(
      `INSERT INTO app.vat_setting (office_id, company_id, input_vat_account_id, output_vat_account_id,
                                    supplier_account_id, customer_account_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (company_id) DO UPDATE SET
         input_vat_account_id = EXCLUDED.input_vat_account_id,
         output_vat_account_id = EXCLUDED.output_vat_account_id,
         supplier_account_id = EXCLUDED.supplier_account_id,
         customer_account_id = EXCLUDED.customer_account_id`,
      [
        tenant.officeId,
        tenant.companyId,
        s.inputVatAccountId,
        s.outputVatAccountId,
        s.supplierAccountId,
        s.customerAccountId,
      ],
    ),
  );
}

export type VatDocumentInput = {
  direction: VatDirection;
  kind: VatInvoiceKind;
  number: string;
  issueDate: string;
  taxEventDate: string;
  counterpartyId: string;
  relatedId: string | null;
  /** First day of the ledger month; default the month of the tax event (ЗДДС чл. 72). */
  ledgerMonth?: string;
  /** "Вид на стоката/услугата" in the ledger (default: the first line's description). */
  goodsDescription?: string;
  lines: {
    accountId: string;
    description: string;
    net: string;
    treatment: VatTreatment;
    /** null for the treatments without tax. */
    rateKey: string | null;
    vat: string;
    /** In the unit of the account; only for accounts that keep quantities (ADR-0066). */
    quantity?: string | null;
  }[];
};

export type VatPostResult =
  | { ok: true; documentId: string; entryId: string; entryNumber: number }
  | { ok: false; problems: string[] };

const KIND_WORD: Record<VatInvoiceKind, string> = {
  invoice: 'Фактура',
  debit_note: 'ДИ',
  credit_note: 'КИ',
};

/** Saves the document and posts it with its entry, or changes nothing. */
export async function postVatDocument(
  pool: Pool,
  tenant: ReportTenant,
  input: VatDocumentInput,
): Promise<VatPostResult> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const settings = await loadVatSettings(c);
      const rates = new Map((await vatRates(c, input.taxEventDate)).map((r) => [r.key, r.percent]));
      const accounts = new Map(
        (
          await c.query<{ id: string; code: string; quantity_unit: string | null }>(
            'SELECT id, code, quantity_unit FROM app.account WHERE id = ANY($1)',
            [input.lines.map((l) => l.accountId)],
          )
        ).rows.map((a) => [a.id, a]),
      );
      const problems: string[] = [];
      const lines: (VatLine & { treatment: VatTreatment; rateKeyOrNull: string | null })[] =
        input.lines.map((l, i) => {
          const needed = treatmentRate(l.treatment);
          let percent: string | undefined = '0';
          if (needed === null) {
            if (l.rateKey !== null || !/^0(\.0+)?$/.test(l.vat)) {
              problems.push(`Ред ${i + 1}: при този вид облагане няма ДДС.`);
            }
          } else if (needed !== 'any' && l.rateKey !== needed) {
            problems.push(`Ред ${i + 1}: ставката не отговаря на вида облагане.`);
          } else if (!l.rateKey) {
            problems.push(`Ред ${i + 1}: изберете ставка.`);
          } else {
            percent = rates.get(l.rateKey);
            if (percent === undefined) {
              problems.push(
                `Ред ${i + 1}: няма проверена ставка „${l.rateKey}“ към ${input.taxEventDate.split('-').reverse().join('.')}.`,
              );
            }
          }
          const account = accounts.get(l.accountId);
          if (!account) problems.push(`Ред ${i + 1}: изберете сметка.`);
          else if (l.quantity && !account.quantity_unit) {
            problems.push(`Ред ${i + 1}: сметка ${account.code} не води количества.`);
          }
          return {
            accountId: l.accountId,
            accountCode: account?.code ?? '',
            description: l.description,
            net: l.net,
            rateKey: l.rateKey ?? '',
            ratePercent: percent ?? '0',
            vat: l.vat,
            treatment: l.treatment,
            quantity: l.quantity ?? null,
            rateKeyOrNull: l.rateKey,
          };
        });
      if (problems.length) return { ok: false, problems };
      problems.push(...vatDocumentProblems(input.direction, lines, settings).map((p) => p.message));
      if (problems.length) return { ok: false, problems };

      const period = await c.query<{ id: string }>(
        'SELECT id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
        [input.taxEventDate],
      );
      const periodId = period.rows[0]?.id;
      if (!periodId)
        return { ok: false, problems: ['За датата на данъчното събитие фирмата няма период.'] };

      const d = await c.query<{ id: string }>(
        `INSERT INTO app.vat_document (office_id, company_id, direction, kind, number, issue_date, tax_event_date,
                                       counterparty_id, related_id, ledger_month, goods_description)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::date, date_trunc('month', $7::date)::date), $11)
         RETURNING id`,
        [
          tenant.officeId,
          tenant.companyId,
          input.direction,
          input.kind,
          input.number.trim(),
          input.issueDate,
          input.taxEventDate,
          input.counterpartyId,
          input.relatedId,
          input.ledgerMonth ?? null,
          (input.goodsDescription ?? input.lines[0]?.description ?? '').slice(0, 200),
        ],
      );
      const documentId = d.rows[0]?.id;
      if (!documentId) throw new Error('vat_document insert returned no id');
      let n = 0;
      for (const l of lines) {
        await c.query(
          `INSERT INTO app.vat_document_line (office_id, company_id, document_id, line_no, account_id, description,
                                              net_amount, treatment, rate_key, rate_percent, vat_amount, quantity, unit)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            tenant.officeId,
            tenant.companyId,
            documentId,
            ++n,
            l.accountId,
            l.description,
            l.net,
            l.treatment,
            l.rateKeyOrNull,
            l.rateKeyOrNull === null ? null : l.ratePercent,
            l.vat,
            l.quantity ?? null,
            l.quantity ? accounts.get(l.accountId)?.quantity_unit : null,
          ],
        );
      }

      const e = await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          tenant.officeId,
          tenant.companyId,
          periodId,
          input.taxEventDate,
          `${KIND_WORD[input.kind]} № ${input.number.trim()} (${input.direction === 'purchase' ? 'покупка' : 'продажба'})`,
          tenant.userId,
        ],
      );
      const entryId = e.rows[0]?.id;
      if (!entryId) throw new Error('journal_entry insert returned no id');
      let k = 0;
      for (const p of vatPostingLines(input.direction, input.kind, lines, settings)) {
        await c.query(
          `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount, description,
                                         counterparty_id, document_number, document_date, quantity)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            tenant.officeId,
            tenant.companyId,
            entryId,
            ++k,
            p.accountId,
            p.side,
            p.amount,
            p.description,
            p.withDocument ? input.counterpartyId : null,
            p.withDocument ? input.number.trim() : null,
            p.withDocument ? input.issueDate : null,
            p.quantity ?? null,
          ],
        );
      }
      const posted = await c.query<{ number: number }>(
        `UPDATE app.journal_entry SET status = 'posted' WHERE id = $1 RETURNING number`,
        [entryId],
      );
      await c.query(`UPDATE app.vat_document SET status = 'posted', entry_id = $2 WHERE id = $1`, [
        documentId,
        entryId,
      ]);
      return { ok: true, documentId, entryId, entryNumber: posted.rows[0]?.number ?? 0 };
    });
  } catch (err) {
    return { ok: false, problems: databaseProblems(err) };
  }
}

/** What the database refused, in the user's words; anything else is a defect and is thrown. */
export function databaseProblems(err: unknown): string[] {
  if (err instanceof DatabaseError) {
    if (err.code === '23505') return ['Документ с този номер вече има.'];
    if (['23514', '22023', '42501'].includes(err.code ?? '')) return [err.message];
  }
  throw err;
}

export type VatDocumentRow = {
  id: string;
  direction: VatDirection;
  kind: VatDocumentKind;
  number: string;
  issue_date: string;
  tax_event_date: string;
  counterparty: string;
  net: string;
  vat: string;
  entry_id: string | null;
  entry_number: number | null;
  annulled: boolean;
};

/** Documents whose tax event is in the period; a protocol also when its tax is due for it. */
export async function vatDocuments(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<VatDocumentRow[]> {
  return withTenant(
    pool,
    tenant,
    async (c) =>
      (
        await c.query<VatDocumentRow>(
          `SELECT d.id, d.direction, d.kind, d.number, to_char(d.issue_date, 'YYYY-MM-DD') AS issue_date,
                to_char(d.tax_event_date, 'YYYY-MM-DD') AS tax_event_date, cp.name AS counterparty,
                coalesce(sum(l.net_amount), 0)::text AS net, coalesce(sum(l.vat_amount), 0)::text AS vat,
                d.entry_id, e.number AS entry_number, a.document_id IS NOT NULL AS annulled
         FROM app.vat_document d
         JOIN app.counterparty cp ON cp.id = d.counterparty_id
         JOIN app.period p ON p.id = $1
          AND (d.tax_event_date BETWEEN p.start_date AND p.end_date OR d.charge_month = p.start_date)
         LEFT JOIN app.vat_protocol_annulment a ON a.document_id = d.id
         LEFT JOIN app.vat_document_line l ON l.document_id = d.id
         LEFT JOIN app.journal_entry e ON e.id = d.entry_id
         GROUP BY d.id, cp.name, e.number, a.document_id
         ORDER BY d.direction, d.tax_event_date, d.number`,
          [periodId],
        )
      ).rows,
  );
}

// ---------------------------------------------------------------------------
// Дневник за покупките / дневник за продажбите (ППЗДДС приложение № 12, ADR-0019)
// ---------------------------------------------------------------------------
export type VatLedgerRecord = {
  /** "Пореден номер на документа в дневника": 1, 2, 3 … without gaps. */
  seq: number;
  documentId: string;
  /** The record that annuls a protocol of an earlier month (opposite sign). */
  isAnnulment: boolean;
  /** "Вид на документа" code (01, 02, 03, 09). */
  kindCode: string;
  number: string;
  issueDate: string;
  counterpartyId: string;
  counterpartyName: string;
  goods: string;
  /** Column 8а "Доставка по чл. 163а" (02-27, 03-45): 01, 02 or empty. */
  supplyCode: string;
  fields: Record<string, string>;
};
export type VatLedger = {
  book: 'sales' | 'purchases';
  month: string;
  records: VatLedgerRecord[];
  totals: Record<string, string>;
};

/** The ledger of a month: the records of view vat_ledger_record (ADR-0064). */
export async function vatLedger(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  book: 'sales' | 'purchases',
): Promise<VatLedger> {
  return withTenant(pool, tenant, async (c) => {
    const p = await c.query<{ month: string }>(
      `SELECT to_char(start_date, 'YYYY-MM-DD') AS month FROM app.period WHERE id = $1`,
      [periodId],
    );
    const month = p.rows[0]?.month ?? '';
    // A period this user cannot see (RLS) has no ledger: empty, not an error.
    if (!month) return { book, month, records: [], totals: {} };
    const docs = await c.query<{
      id: string;
      is_annulment: boolean;
      sign: LedgerSign;
      charge_basis: VatChargeBasis | null;
      kind: VatDocumentKind;
      number: string;
      issue_date: string;
      cp_country: string;
      cp_vat: string | null;
      cp_eik: string | null;
      cp_name: string;
      goods: string;
    }>(
      `SELECT d.id, r.is_annulment, r.sign, d.charge_basis, d.kind, d.number,
              to_char(d.issue_date, 'YYYY-MM-DD') AS issue_date, cp.country AS cp_country,
              cp.vat_number AS cp_vat, cp.eik AS cp_eik, cp.name AS cp_name, d.goods_description AS goods
       FROM app.vat_ledger_record r
       JOIN app.vat_document d ON d.id = r.document_id
       JOIN app.counterparty cp ON cp.id = d.counterparty_id
       WHERE r.listed AND r.book = $1 AND r.month = $2::date
       ORDER BY d.issue_date, d.number, d.created_at, r.is_annulment`,
      [book === 'sales' ? 'sale' : 'purchase', month],
    );
    const lines = await c.query<{
      document_id: string;
      treatment: VatTreatment;
      net: string;
      vat: string;
    }>(
      `SELECT document_id, treatment, net_amount::text AS net, vat_amount::text AS vat
       FROM app.vat_document_line WHERE document_id = ANY($1) ORDER BY document_id, line_no`,
      [docs.rows.map((d) => d.id)],
    );
    const byDoc = new Map<string, { treatment: VatTreatment; net: string; vat: string }[]>();
    for (const l of lines.rows) byDoc.set(l.document_id, [...(byDoc.get(l.document_id) ?? []), l]);
    const records: VatLedgerRecord[] = docs.rows.map((d, i) => ({
      seq: i + 1,
      documentId: d.id,
      isAnnulment: d.is_annulment,
      kindCode: VAT_KIND_CODE[d.kind],
      number: d.number,
      issueDate: d.issue_date,
      counterpartyId: ledgerCounterpartyId({
        vatNumber: d.cp_vat,
        eik: d.cp_eik,
        country: d.cp_country,
      }),
      counterpartyName: d.cp_name,
      goods: d.goods,
      supplyCode: d.charge_basis ? CHARGE_BASIS_SUPPLY_CODE[d.charge_basis] : '',
      fields:
        book === 'sales'
          ? salesLedgerFields(d.kind, byDoc.get(d.id) ?? [], d.charge_basis, d.sign)
          : purchaseLedgerFields(d.kind, byDoc.get(d.id) ?? [], d.sign),
    }));
    const totals: Record<string, string> = {};
    for (const r of records) {
      for (const [k, v] of Object.entries(r.fields)) {
        totals[k] = new Decimal(totals[k] ?? '0').plus(v).toFixed(2);
      }
    }
    return { book, month, records, totals };
  });
}

/** The company's VAT number, for the NAP files (00-01, 02-00, 03-02). RLS: owner, chief. */
export async function loadCompanyVatNumber(
  c: PoolClient,
  companyId: string,
): Promise<string | null> {
  const r = await c.query<{ vat_number: string | null }>(
    'SELECT vat_number FROM app.company WHERE id = $1',
    [companyId],
  );
  return r.rows[0]?.vat_number ?? null;
}

export async function saveCompanyVatNumber(
  pool: Pool,
  tenant: ReportTenant,
  vatNumber: string | null,
): Promise<boolean> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query('UPDATE app.company SET vat_number = $2 WHERE id = $1', [
      tenant.companyId,
      vatNumber,
    ]);
    return r.rowCount === 1;
  });
}
