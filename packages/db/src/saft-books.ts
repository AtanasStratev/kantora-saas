import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { saftPartyId, type SaftBooks } from '@kantora/domain';
import { analyticReport } from './analytic-reports';
import { journalList, trialBalance, type ReportTenant } from './reports';
import { withTenant } from './tenant';
import { vatLedger } from './vat';

/**
 * One month as the REPORTS show it (ADR-0062): the trial balance, the analytic report by
 * counterparty of the accounts the file keeps by party, and the VAT ledgers. This is the
 * other side of `saftReconcileMonthly`; it reads nothing the generator of the file reads.
 * An analytic report that does not reconcile with its account is an error in the books,
 * reported instead of compared.
 */
export async function saftMonthlyBooks(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  month: number,
): Promise<SaftBooks> {
  const meta = await withTenant(pool, tenant, async (c) => ({
    accounts: (
      await c.query<{ id: string; code: string; saft: string | null; by_cp: boolean }>(
        `SELECT id, code, saft_account_code AS saft,
                (needs_counterparty OR coalesce(saft_account_code, '') ~ '^4[01]') AS by_cp
         FROM app.account`,
      )
    ).rows,
    parties: (
      await c.query<{ id: string; eik: string | null; vat_number: string | null; country: string }>(
        'SELECT id, eik, vat_number, country FROM app.counterparty',
      )
    ).rows,
  }));
  const saftOf = new Map(meta.accounts.map((a) => [a.id, a.saft]));
  const partyId = new Map(
    meta.parties.map((x) => [
      x.id,
      saftPartyId({ id: x.id, eik: x.eik, vatNumber: x.vat_number, country: x.country.trim() })
        .value,
    ]),
  );
  const tb = await trialBalance(pool, tenant, periodId, month, month);
  const parties: SaftBooks['parties'] = [];
  for (const a of meta.accounts.filter((x) => x.by_cp)) {
    const r = await analyticReport(pool, tenant, a.id, 'counterparty', periodId, month, month);
    if (!r.reconciled) {
      throw new Error(`Аналитичната справка на сметка ${a.code} не се равнява със сметката.`);
    }
    for (const row of r.rows) {
      if (!row.counterparty_id) continue;
      parties.push({ key: `${partyId.get(row.counterparty_id)}|${a.saft}`, ...row });
    }
  }
  const sl = await vatLedger(pool, tenant, periodId, 'sales');
  const pl = await vatLedger(pool, tenant, periodId, 'purchases');
  return {
    entries: (await journalList(pool, tenant, periodId)).length,
    accounts: tb.rows.map((r) => ({
      code: r.code,
      saftCode: saftOf.get(r.account_id) ?? null,
      opening: new Decimal(r.od).minus(r.oc).toFixed(2),
      debit: r.td,
      credit: r.tc,
      closing: new Decimal(r.cd).minus(r.cc).toFixed(2),
    })),
    parties,
    sales: { records: sl.records.length, totals: sl.totals },
    purchases: { records: pl.records.length, totals: pl.totals },
  };
}
