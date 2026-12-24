import {
  SAFT_ACCOUNT_CODE,
  saftReadiness,
  suggestSaftAccount,
  suggestSaftAccountType,
  type SaftAccountSuggestion,
  type SaftAccountType,
  type SaftIssue,
} from '@kantora/domain';
import type { PoolClient } from 'pg';

/**
 * Account → SAF-T mapping and the readiness check (ADR-0055). All functions run inside
 * withTenant: they see only the current company.
 */

export type SaftMappingRow = {
  id: string;
  code: string;
  name: string;
  isPostable: boolean;
  isActive: boolean;
  saftCode: string | null;
  saftCodeName: string | null;
  saftType: SaftAccountType | null;
  suggestion: SaftAccountSuggestion;
  suggestedType: SaftAccountType | null;
};

type NraAccount = { code: string; name: string; section: string | null };

async function nraAccounts(c: PoolClient, version: string): Promise<Map<string, NraAccount>> {
  const r = await c.query<NraAccount>(
    `SELECT code, name, attrs->>'section' AS section FROM app.saft_nomenclature
     WHERE version = $1 AND kind = 'account'`,
    [version],
  );
  return new Map(r.rows.map((x) => [x.code, x]));
}

/** The chart of accounts with SAF-T codes, their NRA names and suggestions. */
export async function saftMapping(
  c: PoolClient,
  version: string,
): Promise<{ rows: SaftMappingRow[]; nra: NraAccount[] }> {
  const nra = await nraAccounts(c, version);
  const codes = new Set(nra.keys());
  const r = await c.query<{
    id: string;
    code: string;
    name: string;
    is_postable: boolean;
    is_active: boolean;
    saft_account_code: string | null;
    saft_account_type: SaftAccountType | null;
  }>(
    `SELECT id, code, name, is_postable, is_active, saft_account_code, saft_account_type
     FROM app.account ORDER BY code COLLATE "C"`,
  );
  const rows = r.rows.map((a) => {
    const suggestion = suggestSaftAccount(a.code, codes);
    const typeFrom = a.saft_account_code ?? (suggestion.kind === 'match' ? suggestion.code : null);
    return {
      id: a.id,
      code: a.code,
      name: a.name,
      isPostable: a.is_postable,
      isActive: a.is_active,
      saftCode: a.saft_account_code,
      saftCodeName: a.saft_account_code ? (nra.get(a.saft_account_code)?.name ?? null) : null,
      saftType: a.saft_account_type,
      suggestion,
      suggestedType: typeFrom ? suggestSaftAccountType(nra.get(typeFrom)?.section) : null,
    };
  });
  return { rows, nra: [...nra.values()].sort((x, y) => (x.code < y.code ? -1 : 1)) };
}

/** Sets (or clears) the SAF-T code and type of one account. */
export async function setAccountSaft(
  c: PoolClient,
  accountId: string,
  code: string | null,
  type: SaftAccountType | null,
): Promise<boolean> {
  if (code !== null && !SAFT_ACCOUNT_CODE.test(code)) {
    throw new RangeError('Кодът по SAF-T е от 3 до 5 цифри.');
  }
  const r = await c.query(
    `UPDATE app.account SET saft_account_code = $2, saft_account_type = $3 WHERE id = $1`,
    [accountId, code, type],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * Fills the accounts that have no code with the suggested code and type, where the
 * suggestion is a single match. Accounts already mapped, and those that need a choice,
 * are left alone. Returns how many accounts were filled.
 */
export async function applySaftSuggestions(c: PoolClient, version: string): Promise<number> {
  const { rows } = await saftMapping(c, version);
  let n = 0;
  for (const a of rows) {
    if (a.saftCode || a.suggestion.kind !== 'match') continue;
    await setAccountSaft(c, a.id, a.suggestion.code, a.saftType ?? a.suggestedType);
    n++;
  }
  return n;
}

/**
 * What is missing for a SAF-T file of the current company for the days from..to:
 * the nomenclature version, the company's ЕИК, the accounts' codes and types, and the
 * counterparties on posted lines of those days.
 */
export async function saftReadinessFor(
  c: PoolClient,
  from: string,
  to: string,
): Promise<{ version: string | null; issues: SaftIssue[] }> {
  const v = await c.query<{ v: string | null }>('SELECT app.saft_version_on($1::date) AS v', [to]);
  const version = v.rows[0]?.v ?? null;
  const nra = version ? await nraAccounts(c, version) : new Map<string, NraAccount>();
  const company = await c.query<{ eik: string | null }>(
    `SELECT eik FROM app.company WHERE id = app.current_company_id()`,
  );
  const accounts = await c.query<{
    id: string;
    code: string;
    name: string;
    is_postable: boolean;
    is_active: boolean;
    saft_account_code: string | null;
    saft_account_type: SaftAccountType | null;
  }>(
    `SELECT id, code, name, is_postable, is_active, saft_account_code, saft_account_type
     FROM app.account ORDER BY code COLLATE "C"`,
  );
  const parties = await c.query<{
    id: string;
    name: string;
    eik: string | null;
    vat_number: string | null;
    country: string;
    address: string;
  }>(
    `SELECT DISTINCT p.id, p.name, p.eik, p.vat_number, p.country, p.address
     FROM app.counterparty p
     JOIN app.journal_line l ON l.counterparty_id = p.id
     JOIN app.journal_entry e ON e.id = l.entry_id
     WHERE e.status = 'posted' AND e.entry_date BETWEEN $1::date AND $2::date
     ORDER BY p.name`,
    [from, to],
  );
  const issues = saftReadiness({
    version,
    companyEik: company.rows[0]?.eik ?? null,
    nraAccounts: new Set(nra.keys()),
    accounts: accounts.rows.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      isPostable: a.is_postable,
      isActive: a.is_active,
      saftCode: a.saft_account_code,
      saftType: a.saft_account_type,
    })),
    counterparties: parties.rows.map((p) => ({
      id: p.id,
      name: p.name,
      eik: p.eik,
      vatNumber: p.vat_number,
      country: p.country,
      address: p.address,
    })),
  });
  return { version, issues };
}
