import {
  customsPostingLines,
  isSettledKind,
  ledgerCounterpartyId,
  nextReportNumber,
  salesReportPostingLines,
  settledDocumentProblems,
  treatmentsFor,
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
  type VatEntryKind,
  type VatSettledKind,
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
  kind: VatEntryKind;
  number: string;
  issueDate: string;
  taxEventDate: string;
  /** null only for a report of sales, which has no customer. */
  counterpartyId: string | null;
  relatedId: string | null;
  /** customs: the debt to the customs; sales_report: cash or a clearing account. */
  settlementAccountId?: string | null;
  /** First day of the ledger month; default the month of the tax event (ЗДДС чл. 72). */
  ledgerMonth?: string;
  /** "Вид на стоката/услугата" in the ledger (default: the first line's description). */
  goodsDescription?: string;
  lines: {
    /** customs: only for VAT without credit (the cost of the goods), else ignored. */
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

const KIND_WORD: Record<VatEntryKind, string> = {
  invoice: 'Фактура',
  debit_note: 'ДИ',
  credit_note: 'КИ',
  customs: 'Митнически документ',
  sales_report: 'Отчет за продажбите',
};

const ddmmyyyy = (iso: string) => iso.split('-').reverse().join('.');

/** What a customs document and a sales report need besides the lines (ADR-0079). */
async function settledProblems(
  c: PoolClient,
  kind: VatSettledKind,
  input: VatDocumentInput,
): Promise<string[]> {
  const problems = settledDocumentProblems({
    kind,
    number: input.number.trim(),
    issueDate: input.issueDate,
    taxEventDate: input.taxEventDate,
    ledgerMonth: input.ledgerMonth ?? `${input.taxEventDate.slice(0, 7)}-01`,
  }).map((p) => p.message);
  if (kind === 'customs' && !input.counterpartyId) problems.push('Изберете доставчика на стоките.');
  if (!input.settlementAccountId) {
    problems.push(
      kind === 'customs'
        ? 'Изберете сметката, по която се дължи ДДС на митниците.'
        : 'Изберете сметката, по която е постъпил оборотът.',
    );
    return problems;
  }
  const a = (
    await c.query<{ code: string; needs_counterparty: boolean }>(
      'SELECT code, needs_counterparty FROM app.account WHERE id = $1',
      [input.settlementAccountId],
    )
  ).rows[0];
  if (!a) problems.push('Сметката за разплащане не е намерена.');
  else if (a.needs_counterparty) {
    problems.push(`Сметка ${a.code} се води по контрагенти. Изберете друга сметка за разплащане.`);
  }
  return problems;
}

/** Saves the document and posts it with its entry, or changes nothing. */
export async function postVatDocument(
  pool: Pool,
  tenant: ReportTenant,
  input: VatDocumentInput,
): Promise<VatPostResult> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const settings = await loadVatSettings(c);
      const settled = isSettledKind(input.kind) ? input.kind : null;
      // A line with credit of a customs document is the input VAT itself (NRA's SAF-T answers).
      const inputLines =
        settled === 'customs'
          ? input.lines.map((l) =>
              l.treatment === 'no_credit'
                ? l
                : { ...l, accountId: settings.inputVatAccountId ?? '', quantity: null },
            )
          : input.lines;
      const rates = new Map((await vatRates(c, input.taxEventDate)).map((r) => [r.key, r.percent]));
      const accounts = new Map(
        (
          await c.query<{ id: string; code: string; quantity_unit: string | null }>(
            'SELECT id, code, quantity_unit FROM app.account WHERE id = ANY($1)',
            [inputLines.map((l) => l.accountId).filter(Boolean)],
          )
        ).rows.map((a) => [a.id, a]),
      );
      const problems: string[] = settled ? await settledProblems(c, settled, input) : [];
      if (settled === 'customs' && !settings.inputVatAccountId) {
        return { ok: false, problems: ['В настройките на ДДС липсва сметка за ДДС за покупките.'] };
      }
      const allowed = treatmentsFor(input.direction, input.kind);
      const lines: (VatLine & { treatment: VatTreatment; rateKeyOrNull: string | null })[] =
        inputLines.map((l, i) => {
          if (settled && !allowed.includes(l.treatment)) {
            problems.push(`Ред ${i + 1}: този вид облагане не се използва в такъв документ.`);
          }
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
                `Ред ${i + 1}: няма проверена ставка „${l.rateKey}“ към ${ddmmyyyy(input.taxEventDate)}.`,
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
      problems.push(
        ...vatDocumentProblems(input.direction, lines, settings, input.kind).map((p) => p.message),
      );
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
                                       counterparty_id, related_id, ledger_month, goods_description,
                                       settlement_account_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::date, date_trunc('month', $7::date)::date), $11, $12)
         RETURNING id`,
        [
          tenant.officeId,
          tenant.companyId,
          input.direction,
          input.kind,
          input.number.trim(),
          input.issueDate,
          input.taxEventDate,
          settled === 'sales_report' ? null : input.counterpartyId,
          input.relatedId,
          input.ledgerMonth ?? null,
          (input.goodsDescription ?? input.lines[0]?.description ?? '').slice(0, 200),
          settled ? input.settlementAccountId : null,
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
      const settlement = input.settlementAccountId ?? '';
      const posting = !isSettledKind(input.kind)
        ? vatPostingLines(input.direction, input.kind, lines, settings)
        : input.kind === 'customs'
          ? customsPostingLines(
              lines.map((l) => ({ ...l, credit: l.treatment !== 'no_credit' })),
              settlement,
              settings,
            )
          : salesReportPostingLines(lines, settlement, settings);
      for (const p of posting) {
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
            p.withDocument && !p.withoutCounterparty ? input.counterpartyId : null,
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

/**
 * Takes a customs document or a sales report entered by mistake out of its ledger: its entry
 * is reversed on the same date and the document is no longer listed (ADR-0079). The month of
 * the ledger and the month of the entry must be open. An entry already reversed by hand keeps
 * its reversal.
 */
export async function withdrawVatDocument(
  pool: Pool,
  tenant: ReportTenant,
  p: { documentId: string; reason: string },
): Promise<{ ok: true } | { ok: false; problems: string[] }> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const d = (
        await c.query<{
          number: string;
          kind: VatSettledKind;
          entry_id: string;
          entry_date: string;
          withdrawn: boolean;
          reversed_by: string | null;
        }>(
          `SELECT d.number, d.kind, d.entry_id, to_char(e.entry_date, 'YYYY-MM-DD') AS entry_date,
                  d.reversal_id IS NOT NULL AS withdrawn,
                  (SELECT x.id FROM app.journal_entry x
                   WHERE x.reverses_entry_id = d.entry_id AND x.status = 'posted') AS reversed_by
           FROM app.vat_document d JOIN app.journal_entry e ON e.id = d.entry_id
           WHERE d.id = $1 AND d.kind IN ('customs', 'sales_report')`,
          [p.documentId],
        )
      ).rows[0];
      if (!d) return { ok: false, problems: ['Документът не е намерен.'] };
      if (d.withdrawn) return { ok: false, problems: ['Документът вече е премахнат от дневника.'] };
      const reversal =
        d.reversed_by ??
        (
          await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2, $3) AS id', [
            d.entry_id,
            d.entry_date,
            `Сторно: ${KIND_WORD[d.kind]} № ${d.number}, въведен по погрешка`,
          ])
        ).rows[0]?.id;
      await c.query(
        `UPDATE app.vat_document SET reversal_id = $2, withdrawn_reason = $3,
                withdrawn_on = (now() AT TIME ZONE 'Europe/Sofia')::date
         WHERE id = $1`,
        [p.documentId, reversal, p.reason.trim()],
      );
      return { ok: true };
    });
  } catch (err) {
    return { ok: false, problems: databaseProblems(err) };
  }
}

/** What the form starts with: the accounts used last time and the next report number. */
export async function settledDefaults(
  c: PoolClient,
): Promise<{ accounts: Partial<Record<VatSettledKind, string>>; reportNumber: string }> {
  const r = await c.query<{ kind: VatSettledKind; account: string; number: string }>(
    `SELECT DISTINCT ON (kind) kind, settlement_account_id AS account, number
     FROM app.vat_document WHERE kind IN ('customs', 'sales_report') AND reversal_id IS NULL
     ORDER BY kind, created_at DESC`,
  );
  return {
    accounts: Object.fromEntries(r.rows.map((x) => [x.kind, x.account])),
    reportNumber: nextReportNumber(r.rows.find((x) => x.kind === 'sales_report')?.number ?? null),
  };
}

export type SettledDocument = {
  id: string;
  kind: VatSettledKind;
  number: string;
  issueDate: string;
  taxEventDate: string;
  ledgerMonth: string;
  counterparty: string | null;
  goods: string;
  settlementAccount: string;
  currency: string;
  withdrawn: { on: string; reason: string } | null;
  entries: { id: string; number: number; label: string }[];
  lines: {
    description: string;
    account: string;
    treatment: VatTreatment;
    ratePercent: string | null;
    net: string;
    vat: string;
  }[];
};

/** A customs document or a sales report, for its page. */
export async function settledDocument(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
): Promise<SettledDocument | null> {
  return withTenant(pool, tenant, async (c) => {
    const d = (
      await c.query<
        Omit<SettledDocument, 'withdrawn' | 'lines'> & { on: string | null; reason: string | null }
      >(
        `SELECT d.id, d.kind, d.number, to_char(d.issue_date, 'YYYY-MM-DD') AS "issueDate",
                to_char(d.tax_event_date, 'YYYY-MM-DD') AS "taxEventDate",
                to_char(d.ledger_month, 'YYYY-MM-DD') AS "ledgerMonth", cp.name AS counterparty,
                d.goods_description AS goods, a.code || ' ' || a.name AS "settlementAccount",
                (SELECT fy.ledger_currency FROM app.fiscal_year fy
                 WHERE fy.company_id = d.company_id
                   AND d.tax_event_date BETWEEN fy.start_date AND fy.end_date) AS currency,
                to_char(d.withdrawn_on, 'YYYY-MM-DD') AS on, d.withdrawn_reason AS reason,
                (SELECT json_agg(json_build_object('id', e.id, 'number', e.number, 'label', x.label) ORDER BY x.pos)
                 FROM (VALUES (1, d.entry_id, 'осчетоводяване'), (2, d.reversal_id, 'сторно'))
                      AS x (pos, entry_id, label)
                 JOIN app.journal_entry e ON e.id = x.entry_id) AS entries
         FROM app.vat_document d
         JOIN app.account a ON a.id = d.settlement_account_id
         LEFT JOIN app.counterparty cp ON cp.id = d.counterparty_id
         WHERE d.id = $1`,
        [id],
      )
    ).rows[0];
    if (!d) return null;
    const lines = await c.query<SettledDocument['lines'][number]>(
      `SELECT l.description, a.code || ' ' || a.name AS account, l.treatment,
              trim_scale(l.rate_percent)::text AS "ratePercent",
              l.net_amount::text AS net, l.vat_amount::text AS vat
       FROM app.vat_document_line l JOIN app.account a ON a.id = l.account_id
       WHERE l.document_id = $1 ORDER BY l.line_no`,
      [id],
    );
    const { on, reason, ...rest } = d;
    return { ...rest, withdrawn: on && reason ? { on, reason } : null, lines: lines.rows };
  });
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
  /** null for a report of sales. */
  counterparty: string | null;
  net: string;
  vat: string;
  entry_id: string | null;
  entry_number: number | null;
  /** An annulled protocol, or a document taken out of its ledger. */
  annulled: boolean;
};

/**
 * Documents whose tax event is in the period; a protocol also when its tax is due for it. With
 * `wholeYear` the same for the year of the period.
 */
export async function vatDocuments(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  wholeYear = false,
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
                d.entry_id, e.number AS entry_number, (a.document_id IS NOT NULL OR d.reversal_id IS NOT NULL) AS annulled
         FROM app.vat_document d
         LEFT JOIN app.counterparty cp ON cp.id = d.counterparty_id
         JOIN app.period p ON p.id = $1 AND (${
           wholeYear
             ? `d.tax_event_date BETWEEN date_trunc('year', p.start_date)::date AND (date_trunc('year', p.start_date) + interval '1 year - 1 day')::date
                OR d.charge_month BETWEEN date_trunc('year', p.start_date)::date AND (date_trunc('year', p.start_date) + interval '1 year - 1 day')::date`
             : 'd.tax_event_date BETWEEN p.start_date AND p.end_date OR d.charge_month = p.start_date'
         })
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
  /** "Вид на документа" code (01, 02, 03, 07, 09, 81). */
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
      cp_country: string | null;
      cp_vat: string | null;
      cp_eik: string | null;
      cp_name: string | null;
      goods: string;
    }>(
      `SELECT d.id, r.is_annulment, r.sign, d.charge_basis, d.kind, d.number,
              to_char(d.issue_date, 'YYYY-MM-DD') AS issue_date, cp.country AS cp_country,
              cp.vat_number AS cp_vat, cp.eik AS cp_eik, cp.name AS cp_name, d.goods_description AS goods
       FROM app.vat_ledger_record r
       JOIN app.vat_document d ON d.id = r.document_id
       LEFT JOIN app.counterparty cp ON cp.id = d.counterparty_id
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
      counterpartyId: d.cp_country
        ? ledgerCounterpartyId({ vatNumber: d.cp_vat, eik: d.cp_eik, country: d.cp_country })
        : '',
      counterpartyName: d.cp_name ?? '',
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
