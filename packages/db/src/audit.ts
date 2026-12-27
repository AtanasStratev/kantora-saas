import {
  AUDIT_DETAIL_TABLES,
  AUDIT_REFS,
  auditRef,
  type AuditAction,
  type AuditRef,
} from '@kantora/domain';
import type { Pool, PoolClient } from 'pg';
import { withTenant } from './tenant';

/**
 * Reading the audit log (ADR-0065). RLS gives it to the office owner only, and only for the
 * current office. Pages go by the id, newest first, so a page never shifts while others work.
 */
export type AuditTenant = { userId: string; officeId: string };
export type AuditFilter = {
  /** A company, or 'office' for changes that belong to no company. */
  company?: string;
  userId?: string;
  table?: string;
  action?: AuditAction;
  /** Days in Bulgarian time, both inclusive. */
  from?: string;
  to?: string;
  /** One record: the value of its `id`. */
  recordId?: string;
  /** Also the rows of larger records (journal lines and the like). */
  details?: boolean;
  /** Only entries older than this id. */
  before?: string;
};
export type AuditRow = {
  id: string;
  at: Date;
  company_id: string | null;
  company: string | null;
  user_id: string | null;
  /** null: the user has left the office, or a background job did it (see `actor`). */
  user_name: string | null;
  actor: string;
  ip: string | null;
  table_name: string;
  record_id: string | null;
  action: AuditAction;
  old_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
};
export type AuditPage = {
  rows: AuditRow[];
  /** `before` for the next (older) page; null on the last one. */
  next: string | null;
  /** "table:id" → the name of the record, for references and for the records themselves. */
  labels: Map<string, string>;
};

export const AUDIT_PAGE_SIZE = 50;

export async function auditLog(
  pool: Pool,
  tenant: AuditTenant,
  f: AuditFilter,
): Promise<AuditPage> {
  const rows = await withTenant(pool, tenant, async (c) => {
    const where: string[] = ['l.office_id = app.current_office_id()'];
    const args: unknown[] = [];
    const add = (sql: (n: string) => string, v: unknown) => {
      args.push(v);
      where.push(sql(`$${args.length}`));
    };
    if (f.company === 'office') where.push('l.company_id IS NULL');
    else if (f.company) add((n) => `l.company_id = ${n}`, f.company);
    if (f.userId) add((n) => `l.user_id = ${n}`, f.userId);
    if (f.table) add((n) => `l.table_name = ${n}`, f.table);
    else if (!f.details) add((n) => `l.table_name <> ALL(${n})`, AUDIT_DETAIL_TABLES);
    if (f.action) add((n) => `l.action = ${n}`, f.action);
    if (f.from) add((n) => `l.at >= (${n}::date)::timestamp AT TIME ZONE 'Europe/Sofia'`, f.from);
    if (f.to) add((n) => `l.at < (${n}::date + 1)::timestamp AT TIME ZONE 'Europe/Sofia'`, f.to);
    if (f.recordId) add((n) => `l.row_pk = jsonb_build_object('id', ${n}::text)`, f.recordId);
    if (f.before) add((n) => `l.id < ${n}::bigint`, f.before);
    args.push(AUDIT_PAGE_SIZE + 1);
    return (
      await c.query<AuditRow>(
        `SELECT l.id::text, l.at, l.company_id, co.name AS company, l.user_id, u.full_name AS user_name,
                l.actor, host(l.ip) AS ip, l.table_name, l.row_pk->>'id' AS record_id, l.action,
                l.old_values, l.new_values
         FROM (SELECT * FROM app.audit_log l WHERE ${where.join(' AND ')}
               ORDER BY l.id DESC LIMIT $${args.length}) l
         LEFT JOIN app.company co ON co.id = l.company_id
         LEFT JOIN app.users u ON u.id = l.user_id
         ORDER BY l.id DESC`,
        args,
      )
    ).rows;
  });
  const page = rows.slice(0, AUDIT_PAGE_SIZE);
  return {
    rows: page,
    next: rows.length > AUDIT_PAGE_SIZE ? (page.at(-1)?.id ?? null) : null,
    labels: await loadLabels(pool, tenant, page),
  };
}

// Fixed SQL per kind of record; the ids are parameters.
const LABEL_SQL: Record<AuditRef, string> = {
  account: `SELECT id, code || ' ' || name AS label FROM app.account`,
  bank_account: `SELECT id, name || ' …' || iban_last4 AS label FROM app.bank_account`,
  cost_object: `SELECT id, code || ' ' || name AS label FROM app.cost_object`,
  counterparty: `SELECT id, name AS label FROM app.counterparty`,
  employee: `SELECT id, full_name AS label FROM app.employee`,
  fiscal_year: `SELECT id, year || ' г.' AS label FROM app.fiscal_year`,
  journal_entry: `SELECT id, CASE WHEN number IS NULL THEN 'чернова' ELSE '№ ' || number END
                    || ' от ' || to_char(entry_date, 'DD.MM.YYYY') AS label FROM app.journal_entry`,
  period: `SELECT id, to_char(start_date, 'MM.YYYY') AS label FROM app.period`,
  stock_item: `SELECT id, code || ' ' || name AS label FROM app.stock_item`,
  users: `SELECT id, full_name AS label FROM app.users`,
  vat_document: `SELECT id, '№ ' || number AS label FROM app.vat_document`,
  warehouse: `SELECT id, code || ' ' || name AS label FROM app.warehouse`,
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isRef = (t: string): t is AuditRef => (AUDIT_REFS as readonly string[]).includes(t);

/** The current names of the records on the page, read per company under the usual RLS. */
async function loadLabels(
  pool: Pool,
  tenant: AuditTenant,
  rows: readonly AuditRow[],
): Promise<Map<string, string>> {
  const wanted = new Map<string, Map<AuditRef, Set<string>>>();
  const want = (company: string | null, ref: AuditRef, id: unknown) => {
    if (typeof id !== 'string' || !UUID.test(id)) return;
    const byRef = wanted.get(company ?? '') ?? new Map<AuditRef, Set<string>>();
    wanted.set(company ?? '', byRef);
    byRef.set(ref, (byRef.get(ref) ?? new Set()).add(id));
  };
  for (const r of rows) {
    if (isRef(r.table_name)) want(r.company_id, r.table_name, r.record_id);
    for (const values of [r.old_values, r.new_values]) {
      for (const [k, v] of Object.entries(values ?? {})) {
        const ref = auditRef(k);
        if (ref) want(r.company_id, ref, v);
      }
    }
  }
  const labels = new Map<string, string>();
  const read = async (c: PoolClient, byRef: Map<AuditRef, Set<string>>) => {
    for (const [ref, ids] of byRef) {
      const found = await c.query<{ id: string; label: string }>(
        `${LABEL_SQL[ref]} WHERE id = ANY($1)`,
        [[...ids]],
      );
      for (const x of found.rows) labels.set(`${ref}:${x.id}`, x.label);
    }
  };
  for (const [company, byRef] of wanted) {
    await withTenant(pool, company ? { ...tenant, companyId: company } : tenant, (c) =>
      read(c, byRef),
    );
  }
  return labels;
}
