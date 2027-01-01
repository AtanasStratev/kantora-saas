import {
  AUDIT_FIELD_LABEL,
  AUDIT_TABLE_LABEL,
  AUDIT_TECHNICAL_FIELDS,
  isAuditSecret,
} from '@kantora/domain';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { decryptField, type FieldKeys } from './field-crypto';

/**
 * The full export (ADR-0068): every table with data of the office, as CSV, read through RLS
 * with the rights of the person who asked. The list of tables comes from the database, so a
 * new table is exported by itself; one that is neither the office's nor listed here stops the
 * export, and with it the integration test.
 */
export type ExportScope = 'full' | 'accounting';

/** Not data of an office: published by others and the same for everyone, or not theirs to have. */
export const NOT_EXPORTED: Readonly<Record<string, string>> = {
  exchange_rate: 'published by BNB',
  exchange_rate_day: 'published by BNB',
  fs_line: 'forms of the financial statements',
  fs_template: 'forms of the financial statements',
  legal_parameter: 'rates and limits by law',
  panel_log: 'work of the support in its panel; what changed is in the log of the office',
  panel_operator: 'accounts of the support',
  purged_office: 'record of deleted offices',
  saft_nomenclature: 'published by NRA',
  saft_nomenclature_set: 'published by NRA',
  saft_schema: 'published by NRA',
  user_preference: 'theme and hidden columns of the screen',
};

/** Left out for the chief accountant: RLS returns no row of them, or only their own. */
export const OWNER_ONLY_TABLES: readonly string[] = [
  'absence',
  'audit_log',
  'child_relief_declaration',
  'civil_payment',
  'company_access', // their own only
  'contract_term',
  'data_export', // their own only
  'employee',
  'employment_contract',
  'leave_entitlement',
  'payroll_item',
  'payroll_setting',
  'payroll_slip',
  'subscription_payment',
  'tax_equalisation_input',
  'tax_equalisation_line',
];

const EXTRA_LABEL: Record<string, string> = {
  id: 'идентификатор',
  office_id: 'кантора',
  company_id: 'фирма',
  created_at: 'създаден на',
  created_by: 'създаден от',
  updated_at: 'променен на',
  updated_by: 'променен от',
  dedupe_key: 'ключ срещу повторен внос',
  file_sha256: 'контролна сума на файла',
  sha256: 'контролна сума на файла',
  actor: 'кой (потребител или програмата)',
  ip: 'IP адрес',
  at: 'кога',
  table_name: 'таблица',
  row_pk: 'ключ на записа',
  old_values: 'стари стойности',
  new_values: 'нови стойности',
  prev_hash: 'хеш на предишния запис',
  hash: 'хеш на записа',
  result: 'резултат',
  row_count: 'брой записи',
  head_id: 'последен запис',
  head_hash: 'хеш на последния запис',
  broken_id: 'първи несъвпадащ запис',
};
const TABLE_LABEL: Record<string, string> = {
  audit_log: 'Одитен журнал',
  audit_check: 'Проверка на одитния журнал',
};
export const exportTableLabel = (t: string) => TABLE_LABEL[t] ?? AUDIT_TABLE_LABEL[t] ?? null;
export const exportColumnLabel = (c: string) =>
  (AUDIT_TECHNICAL_FIELDS.includes(c) ? null : AUDIT_FIELD_LABEL[c]) ??
  EXTRA_LABEL[c] ??
  AUDIT_FIELD_LABEL[`${c}_enc`] ?? // decrypted
  null;

type Column = { name: string; type: string };
export type ExportTable = { name: string; columns: Column[]; key: string[] };

/** The tables of one company, or (`office`) what belongs to the office and to no company. */
export async function exportedTables(
  c: PoolClient,
  part: 'office' | 'company',
  scope: ExportScope,
): Promise<ExportTable[]> {
  const r = await c.query<ExportTable>(
    `SELECT t.relname::text AS name,
            (SELECT json_agg(json_build_object('name', a.attname, 'type', y.typname) ORDER BY a.attnum)
               FROM pg_attribute a JOIN pg_type y ON y.oid = a.atttypid
              WHERE a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
            ARRAY(SELECT a.attname::text FROM pg_index i
                    CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY k(attnum, n)
                    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
                   WHERE i.indrelid = t.oid AND i.indisprimary ORDER BY k.n) AS key
     FROM pg_class t
     WHERE t.relnamespace = 'app'::regnamespace AND t.relkind IN ('r', 'p')
     ORDER BY t.relname`,
  );
  return r.rows.filter((t) => {
    if (t.name in NOT_EXPORTED) return false;
    const has = (col: string) => t.columns.some((x) => x.name === col);
    if (!has('office_id') && t.name !== 'office' && t.name !== 'users') {
      throw new Error(`app.${t.name}: decide whether it belongs to the full export`);
    }
    if (scope === 'accounting' && OWNER_ONLY_TABLES.includes(t.name)) return false;
    // In both parts: the log and the exports have rows of a company and rows of the office.
    if (t.name === 'audit_log' || t.name === 'data_export') return true;
    return (has('company_id') || t.name === 'company') === (part === 'company');
  });
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
const UTC = `'YYYY-MM-DD"T"HH24:MI:SS"Z"'`;

/**
 * Semicolons and a byte order mark, so Excel with Bulgarian settings opens it in columns.
 * A text that Excel would run as a formula gets an apostrophe in front (and so does one that
 * begins with an apostrophe, so that it can always be undone).
 */
export const CSV_BOM = '\uFEFF';
export function csvCell(value: string | null, isText: boolean): string {
  if (value === null) return '';
  const v = isText && /^['=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return v === '' || /[";\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}
export const csvRow = (cells: readonly string[]) => `${cells.join(';')}\r\n`;

const NOT_TEXT = /^(bool|int2|int4|int8|numeric|date|timestamptz|uuid|bytea|inet)$/;
const Json = z.record(z.string(), z.unknown());

/** Encrypted values and token hashes stay out of the log, as on the screen (ADR-0065). */
function maskLog(json: string): string {
  const v = Json.parse(JSON.parse(json));
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(v).map(([k, x]) => [
        k,
        isAuditSecret(k) && x !== null ? 'защитена стойност' : x,
      ]),
    ),
  );
}

export type ExportedFile = { table: string; rows: number; columns: { name: string }[] };

/**
 * Writes the tables of one part, a few thousand rows at a time. `c` is inside `withTenant`
 * with the company as context (none for the office). `open` gives the writer of one file;
 * a table without rows gets no file but is in the returned list.
 */
export async function exportTables(
  c: PoolClient,
  opts: {
    companyId: string | null;
    scope: ExportScope;
    keys: FieldKeys;
    write: (table: string, text: string, last: boolean) => Promise<void>;
  },
): Promise<ExportedFile[]> {
  const { companyId, scope, keys, write } = opts;
  const files: ExportedFile[] = [];
  for (const t of await exportedTables(c, companyId ? 'company' : 'office', scope)) {
    const cols = t.columns.filter((x) => !/_index$/.test(x.name) && x.name !== 'token_hash');
    const select = cols.map(({ name, type }) =>
      type === 'timestamptz'
        ? `to_char(${ident(name)} AT TIME ZONE 'UTC', ${UTC})`
        : type === 'bytea'
          ? `encode(${ident(name)}, 'hex')`
          : `${ident(name)}::text`,
    );
    const where =
      t.name === 'company'
        ? 'id = $1'
        : t.columns.some((x) => x.name === 'company_id')
          ? 'company_id IS NOT DISTINCT FROM $1::uuid'
          : '$1::uuid IS NULL';
    const order = t.key.length ? `ORDER BY ${t.key.map(ident).join(', ')}` : '';
    await c.query(
      `DECLARE full_export NO SCROLL CURSOR FOR
       SELECT ARRAY[${select.join(', ')}]::text[] AS v FROM app.${ident(t.name)} WHERE ${where} ${order}`,
      [companyId],
    );
    const columns = cols.map((x) => ({ name: x.name.replace(/_enc$/, '') }));
    let rows = 0;
    for (;;) {
      const batch = await c.query<{ v: (string | null)[] }>('FETCH 2000 FROM full_export');
      if (batch.rows.length === 0) break;
      let text = rows === 0 ? CSV_BOM + csvRow(columns.map((x) => x.name)) : '';
      for (const { v } of batch.rows) {
        text += csvRow(
          cols.map(({ name, type }, i) => {
            const raw = v[i] ?? null;
            if (raw === null) return '';
            if (name.endsWith('_enc')) {
              const context = `${t.name}.${name.slice(0, -4)}:${companyId ?? ''}`;
              return csvCell(decryptField(keys, raw, context), true);
            }
            if (t.name === 'audit_log' && /^(old|new)_values$/.test(name)) {
              return csvCell(maskLog(raw), true);
            }
            return csvCell(raw, !NOT_TEXT.test(type));
          }),
        );
      }
      rows += batch.rows.length;
      await write(t.name, text, false);
    }
    await c.query('CLOSE full_export');
    if (rows > 0) await write(t.name, '', true);
    files.push({ table: t.name, rows, columns });
  }
  return files;
}

// ---------------------------------------------------------------------------
// The request and its history
// ---------------------------------------------------------------------------
export type ExportRequest = { id: string; companyId: string | null; scope: ExportScope };
type RequestRow = { id: string; company_id: string | null; scope: ExportScope };

/** Inside `withTenant`. The database decides who may ask and what is in it. */
export async function requestExport(c: PoolClient, companyId: string | null): Promise<string> {
  const r = await c.query<{ id: string }>('SELECT app.request_export($1) AS id', [companyId]);
  const id = r.rows[0]?.id;
  if (!id) throw new Error('app.request_export returned nothing');
  return id;
}

/** Works once, for the same person, within ten minutes. */
export async function startExport(c: PoolClient, id: string): Promise<ExportRequest> {
  const r = await c.query<RequestRow>('SELECT id, company_id, scope FROM app.start_export($1)', [
    id,
  ]);
  const row = r.rows[0];
  if (!row) throw new Error('app.start_export returned nothing');
  return { id: row.id, companyId: row.company_id, scope: row.scope };
}

export const finishExport = (c: PoolClient, id: string, bytes: number, sha256: string) =>
  c.query('SELECT app.finish_export($1, $2, $3)', [id, bytes, sha256]);

export type ExportHistoryRow = {
  id: string;
  company: string | null;
  isOffice: boolean;
  scope: ExportScope;
  createdAt: Date;
  finishedAt: Date | null;
  /** Bytes as text: a bigint. */
  bytes: string | null;
  person: string | null;
};
export async function exportHistory(c: PoolClient): Promise<ExportHistoryRow[]> {
  const r = await c.query<ExportHistoryRow>(
    `SELECT e.id, co.name AS company, e.company_id IS NULL AS "isOffice", e.scope,
            e.created_at AS "createdAt", e.finished_at AS "finishedAt", e.bytes::text,
            coalesce(u.full_name, u.email) AS person
     FROM app.data_export e
     LEFT JOIN app.company co ON co.office_id = e.office_id AND co.id = e.company_id
     LEFT JOIN app.users u ON u.id = e.created_by
     WHERE e.started_at IS NOT NULL
     ORDER BY e.created_at DESC LIMIT 20`,
  );
  return r.rows;
}

// ---------------------------------------------------------------------------
// Deletion of the office
// ---------------------------------------------------------------------------
export type OfficeDeletion = { deleteOn: string; requestedAt: Date; started: boolean };
/** The request in force, or null. Everyone in the office may know. */
export async function officeDeletion(c: PoolClient): Promise<OfficeDeletion | null> {
  const r = await c.query<OfficeDeletion>(
    `SELECT delete_on::text AS "deleteOn", requested_at AS "requestedAt",
            purge_started_at IS NOT NULL AS started
     FROM app.office_deletion WHERE cancelled_at IS NULL AND office_id = app.current_office_id()`,
  );
  return r.rows[0] ?? null;
}
export async function requestOfficeDeletion(c: PoolClient): Promise<string> {
  const r = await c.query<{ d: string }>('SELECT app.request_office_deletion()::text AS d');
  return r.rows[0]?.d ?? '';
}
export const cancelOfficeDeletion = (c: PoolClient) =>
  c.query('SELECT app.cancel_office_deletion()');

/** For the background process: its role may run these two functions and sees no table. */
export async function officesToPurge(pool: Pool): Promise<string[]> {
  const r = await pool.query<{ id: string }>('SELECT id FROM app.offices_to_purge() AS id');
  return r.rows.map((x) => x.id);
}
/** One company, or the office when no company is left; true when all is deleted. */
export async function purgeOfficeStep(pool: Pool, officeId: string): Promise<boolean> {
  const r = await pool.query<{ done: boolean }>('SELECT app.purge_office_step($1) AS done', [
    officeId,
  ]);
  return r.rows[0]?.done ?? false;
}

export type AccountingYear = {
  year: number;
  currency: 'BGN' | 'EUR';
  hasEntries: boolean;
  /** `books`: the VAT ledgers that have something in this month. */
  periods: { id: string; month: number; books: ('sale' | 'purchase')[] }[];
};
/** What reports there are to make for the company; payroll runs in the full scope only. */
export async function accountingYears(
  c: PoolClient,
  scope: ExportScope,
): Promise<{ years: AccountingYear[]; payrollRuns: string[] }> {
  const years = await c.query<AccountingYear>(
    `SELECT fy.year, fy.ledger_currency::text AS currency,
            EXISTS (SELECT 1 FROM app.journal_entry e JOIN app.period p ON p.id = e.period_id
                     WHERE p.fiscal_year_id = fy.id AND e.status = 'posted') AS "hasEntries",
            coalesce((SELECT json_agg(json_build_object('id', p.id, 'month', p.month,
                        'books', ARRAY(SELECT DISTINCT v.book FROM app.vat_ledger_record v
                                        WHERE v.month = p.start_date)) ORDER BY p.month)
                        FROM app.period p WHERE p.fiscal_year_id = fy.id), '[]') AS periods
     FROM app.fiscal_year fy ORDER BY fy.year`,
  );
  if (scope === 'accounting') return { years: years.rows, payrollRuns: [] };
  const runs = await c.query<{ id: string }>(
    `SELECT id FROM app.payroll_run WHERE status = 'approved' ORDER BY year, month, version`,
  );
  return { years: years.rows, payrollRuns: runs.rows.map((r) => r.id) };
}
