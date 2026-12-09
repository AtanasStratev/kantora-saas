import type { ViesResult } from '@kantora/domain';
import type { Pool } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * VIES checks of counterparties' VAT numbers (ADR-0023). The network call is made by the
 * web app outside any transaction; here the result is only stored (append-only) and read.
 */
export type VatNumberCheck = {
  id: string;
  vatNumber: string;
  status: 'valid' | 'invalid' | 'error';
  name: string | null;
  address: string | null;
  requestIdentifier: string | null;
  requestDate: string | null;
  error: string | null;
  checkedAt: string;
};

/** The counterparty's VAT number as stored (null when it has none or is not visible). */
export async function counterpartyVatNumber(
  pool: Pool,
  tenant: ReportTenant,
  counterpartyId: string,
): Promise<{ vatNumber: string | null; companyVatNumber: string | null } | null> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{ vat_number: string | null; company_vat: string | null }>(
      `SELECT cp.vat_number, co.vat_number AS company_vat
       FROM app.counterparty cp JOIN app.company co ON co.id = cp.company_id
       WHERE cp.id = $1`,
      [counterpartyId],
    );
    const row = r.rows[0];
    return row ? { vatNumber: row.vat_number, companyVatNumber: row.company_vat } : null;
  });
}

const cut = (s: string | null, n: number) => (s === null ? null : [...s].slice(0, n).join(''));

export async function recordVatNumberCheck(
  pool: Pool,
  tenant: ReportTenant,
  counterpartyId: string,
  vatNumber: string,
  result: ViesResult,
): Promise<string> {
  return withTenant(pool, tenant, async (c) => {
    const ok = result.status !== 'error' ? result : null;
    const r = await c.query<{ id: string }>(
      `INSERT INTO app.vat_number_check (office_id, company_id, counterparty_id, vat_number, status,
                                         name, address, request_identifier, request_date, error, checked_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [
        tenant.officeId,
        tenant.companyId,
        counterpartyId,
        vatNumber,
        result.status,
        cut(ok?.name ?? null, 500),
        cut(ok?.address ?? null, 1000),
        cut(ok?.requestIdentifier ?? null, 100),
        ok?.requestDate ?? null,
        result.status === 'error' ? cut(result.error, 500) : null,
        tenant.userId,
      ],
    );
    return r.rows[0]?.id ?? '';
  });
}

/** Checks of one counterparty, newest first. */
export async function vatNumberChecks(
  pool: Pool,
  tenant: ReportTenant,
  counterpartyId: string,
): Promise<VatNumberCheck[]> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{
      id: string;
      vat_number: string;
      status: VatNumberCheck['status'];
      name: string | null;
      address: string | null;
      request_identifier: string | null;
      request_date: string | null;
      error: string | null;
      checked_at: string;
    }>(
      `SELECT id, vat_number, status, name, address, request_identifier,
              to_char(request_date AT TIME ZONE 'Europe/Sofia', 'YYYY-MM-DD"T"HH24:MI') AS request_date, error,
              to_char(checked_at AT TIME ZONE 'Europe/Sofia', 'YYYY-MM-DD"T"HH24:MI') AS checked_at
       FROM app.vat_number_check x WHERE counterparty_id = $1
       ORDER BY x.checked_at DESC, x.id`,
      [counterpartyId],
    );
    return r.rows.map((x) => ({
      id: x.id,
      vatNumber: x.vat_number,
      status: x.status,
      name: x.name,
      address: x.address,
      requestIdentifier: x.request_identifier,
      requestDate: x.request_date,
      error: x.error,
      checkedAt: x.checked_at,
    }));
  });
}
