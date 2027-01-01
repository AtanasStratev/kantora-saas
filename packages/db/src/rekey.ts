import { transactionKey } from '@kantora/domain';
import type { Pool } from 'pg';
import {
  blindIndex,
  decryptField,
  encryptField,
  fieldKeyVersion,
  type FieldKeys,
} from './field-crypto';

/**
 * Writes every encrypted field anew with the current key (ADR-0078), and with a previous index key
 * also the values for exact lookup. Runs as the owner of the schema while the program is stopped:
 * approved payrolls and rows of closed periods are changed too, so the triggers of a table are off
 * inside its transaction. What the fields say stays the same, and each value is read back before it
 * is stored. The audit log gets one record for each table of a company.
 */
type Field = {
  table: string;
  column: string;
  context: (company: string) => string;
  index?: string;
};

export const ENCRYPTED_FIELDS: readonly Field[] = [
  {
    table: 'bank_account',
    column: 'iban_enc',
    context: (c) => `bank_account.iban:${c}`,
    index: 'iban_index',
  },
  {
    table: 'bank_transaction',
    column: 'counterparty_iban_enc',
    context: (c) => `bank_transaction.counterparty_iban:${c}`,
    index: 'counterparty_iban_index',
  },
  { table: 'civil_payment', column: 'amount_enc', context: (c) => `civil_payment.amount:${c}` },
  {
    table: 'civil_payment',
    column: 'other_insurable_enc',
    context: (c) => `civil_payment.other_insurable:${c}`,
  },
  { table: 'contract_term', column: 'salary_enc', context: (c) => `contract_term.salary:${c}` },
  { table: 'employee', column: 'address_enc', context: (c) => `employee.address:${c}` },
  { table: 'employee', column: 'egn_enc', context: (c) => `employee.egn:${c}`, index: 'egn_index' },
  { table: 'employee', column: 'iban_enc', context: (c) => `employee.iban:${c}` },
  {
    table: 'employment_contract',
    column: 'amount_enc',
    context: (c) => `employment_contract.amount:${c}`,
  },
  { table: 'payroll_item', column: 'data_enc', context: (c) => `payroll_item.data:${c}` },
  { table: 'payroll_slip', column: 'data_enc', context: (c) => `payroll_slip.data:${c}` },
  {
    table: 'tax_equalisation_input',
    column: 'data_enc',
    context: (c) => `tax_equalisation_input.data:${c}`,
  },
  {
    table: 'tax_equalisation_line',
    column: 'data_enc',
    context: (c) => `tax_equalisation_line.data:${c}`,
  },
];

type Row = Record<string, string | null> & { at: string };
export type RekeyResult = { tables: Record<string, number>; unknownDuplicates: number };

/** The key of a bank row against a second import: found with the old index key, made with the new. */
function newDedupeKey(
  row: Row,
  iban: string | null,
  keys: FieldKeys,
  old: FieldKeys,
): string | null {
  const context = `bank_transaction.key:${row.bank_account_id ?? ''}`;
  const base = transactionKey({
    row: 0,
    date: row.booking_date ?? '',
    amount: row.amount ?? '',
    counterparty: row.counterparty_name ?? '',
    counterpartyIban: iban,
    description: row.description ?? '',
    reference: row.reference ?? '',
  });
  for (let n = 1; n <= 200; n++) {
    const text = n === 1 ? base : `${base}|#${n}`;
    const now = blindIndex(keys, text, context);
    if (row.dedupe_key === now || row.dedupe_key === blindIndex(old, text, context)) return now;
  }
  return null;
}

export async function rekey(
  pool: Pool,
  keys: FieldKeys,
  opts: { previousIndexKey?: Buffer; officeId?: string } = {},
): Promise<RekeyResult> {
  const old = opts.previousIndexKey ? { ...keys, indexKey: opts.previousIndexKey } : null;
  const result: RekeyResult = { tables: {}, unknownDuplicates: 0 };
  for (const table of new Set(ENCRYPTED_FIELDS.map((f) => f.table))) {
    const fields = ENCRYPTED_FIELDS.filter((f) => f.table === table);
    const indexed = old !== null && fields.some((f) => f.index);
    const bank = old !== null && table === 'bank_transaction';
    const columns = [
      ...fields.flatMap((f) => [f.column, ...(f.index ? [f.index] : [])]),
      ...(bank ? ['dedupe_key'] : []),
    ];
    const extra = bank
      ? ', bank_account_id, booking_date::text, amount::text, counterparty_name, description, reference'
      : '';
    const pending = indexed
      ? 'true'
      : `(${fields.map((f) => `split_part(${f.column}, '.', 1) <> $1`).join(' OR ')})`;
    const companies = await pool.query<{ office_id: string; company_id: string }>(
      `SELECT DISTINCT office_id, company_id FROM app.${table}
       WHERE ${indexed ? '$1::text IS NOT NULL' : pending} AND ($2::uuid IS NULL OR office_id = $2)`,
      [keys.current, opts.officeId ?? null],
    );
    for (const { office_id, company_id } of companies.rows) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SET LOCAL lock_timeout = '20s'`);
        await c.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
        const { rows } = await c.query<Row>(
          `SELECT ctid::text AS at, ${columns.join(', ')}${extra} FROM app.${table}
           WHERE company_id = $2 AND ${indexed ? '$1::text IS NOT NULL' : pending}`,
          [keys.current, company_id],
        );
        const changed: (string | null)[][] = [];
        for (const row of rows) {
          const values = new Map<string, string | null>(columns.map((k) => [k, row[k] ?? null]));
          let iban: string | null = null;
          for (const f of fields) {
            const stored = row[f.column];
            if (!stored) continue;
            const context = f.context(company_id);
            const plain = decryptField(keys, stored, context);
            if (table === 'bank_transaction') iban = plain;
            if (fieldKeyVersion(stored) !== keys.current) {
              const written = encryptField(keys, plain, context);
              if (decryptField(keys, written, context) !== plain)
                throw new Error('Read back failed.');
              values.set(f.column, written);
            }
            if (indexed && f.index) values.set(f.index, blindIndex(keys, plain, context));
          }
          if (bank && old) {
            const key = newDedupeKey(row, iban, keys, old);
            if (key) values.set('dedupe_key', key);
            else result.unknownDuplicates++;
          }
          if (columns.some((k) => values.get(k) !== (row[k] ?? null))) {
            changed.push([row.at, ...columns.map((k) => values.get(k) ?? null)]);
          }
        }
        for (let i = 0; i < changed.length; i += 1000) {
          const part = changed.slice(i, i + 1000);
          await c.query(
            `UPDATE app.${table} t SET ${columns.map((k) => `${k} = u.${k}`).join(', ')}
             FROM unnest($1::tid[], ${columns.map((_, n) => `$${n + 2}::text[]`).join(', ')}) AS u(at, ${columns.join(', ')})
             WHERE t.ctid = u.at`,
            [0, ...columns.map((_, n) => n + 1)].map((n) => part.map((r) => r[n] ?? null)),
          );
        }
        await c.query(`ALTER TABLE app.${table} ENABLE TRIGGER USER`);
        if (changed.length) {
          await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 0))`, [
            office_id,
          ]);
          await c.query(
            `INSERT INTO app.audit_log (office_id, company_id, actor, at, table_name, row_pk, action, new_values, prev_hash, hash)
             SELECT l.office_id, l.company_id, l.actor, l.at, l.table_name, l.row_pk, l.action, l.new_values, l.prev_hash,
                    app.audit_hash(l)
             FROM jsonb_populate_record(NULL::app.audit_log, jsonb_build_object(
               'office_id', $1::uuid, 'company_id', $2::uuid, 'actor', 'system:rekey', 'at', clock_timestamp(),
               'table_name', $3::text, 'row_pk', jsonb_build_object('company_id', $2::uuid), 'action', 'UPDATE',
               'new_values', jsonb_build_object('key_version', $4::text, 'rewritten_rows', $5::int),
               'prev_hash', (SELECT a.hash FROM app.audit_log a WHERE a.office_id = $1::uuid ORDER BY a.id DESC LIMIT 1))) l`,
            [office_id, company_id, table, keys.current, changed.length],
          );
        }
        await c.query('COMMIT');
        result.tables[table] = (result.tables[table] ?? 0) + changed.length;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => undefined);
        throw e;
      } finally {
        c.release();
      }
    }
  }
  return result;
}

/** How many values are still with each key; the audit log keeps old ones for ever. */
export async function keyVersions(
  pool: Pool,
): Promise<{ place: string; version: string; count: number }[]> {
  const parts = ENCRYPTED_FIELDS.map(
    (f) =>
      `SELECT '${f.table}' AS place, split_part(${f.column}, '.', 1) AS version FROM app.${f.table} WHERE ${f.column} IS NOT NULL`,
  );
  parts.push(
    `SELECT 'audit_log', split_part(v.value, '.', 1)
     FROM app.audit_log a, LATERAL jsonb_each_text(coalesce(a.old_values, '{}') || coalesce(a.new_values, '{}')) v
     WHERE v.key LIKE '%\\_enc' AND v.value IS NOT NULL`,
  );
  const { rows } = await pool.query<{ place: string; version: string; count: number }>(
    `SELECT place, version, count(*)::int AS count FROM (${parts.join(' UNION ALL ')}) x GROUP BY 1, 2 ORDER BY 1, 2`,
  );
  return rows;
}
