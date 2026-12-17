/**
 * Disposal of an asset (migration 20261220100000, ADR-0035): sale, scrapping or shortage.
 * One posted entry on the date of the disposal writes the asset off at the values of its
 * plan up to the month of the disposal (СС 4, т. 6.2):
 *   Дт depreciation account — accumulated depreciation;
 *   Дт the chosen account (the policy's by default) — book value;
 *   Кт asset account — cost.
 * The tax side (ЗКПО чл. 60, чл. 66) is computed from the tax plan and shown; it is
 * declared in the ГДД (Phase 6). Undone by reversing the entry.
 */
import {
  disposalTaxEffect,
  fullyDepreciated,
  type DisposalKind,
  type Money,
  type PlanEnd,
  type TaxWriteOff,
} from '@kantora/domain';
import { DatabaseError, type Pool, type PoolClient } from 'pg';
import { loadAsset, loadChanges, plansOf, type FixedAsset } from './fixed-assets';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

export type DisposalValues = {
  /** The books' currency of the disposal date. */
  currency: Money;
  end: PlanEnd;
  fullyDepreciated: boolean;
  /** Null when the asset is not a tax depreciable asset (or the tax plan can't be made). */
  tax: {
    writeOff: TaxWriteOff;
    /** ЗКПО чл. 66, ал. 1 and 2, for the ГДД. */
    increase: string;
    decrease: string;
    shortageException: boolean;
  } | null;
  taxNote: string | null;
};

export type AssetDisposal = {
  id: string;
  kind: DisposalKind;
  date: string;
  document: string | null;
  accountLabel: string;
  entryId: string;
  entryNumber: number | null;
  /** The number of the reversing entry, when the disposal was undone. */
  reversedBy: number | null;
};

class Refused extends Error {}

async function values(
  c: PoolClient,
  asset: FixedAsset,
  kind: DisposalKind,
  date: string,
): Promise<DisposalValues> {
  const changes = (await loadChanges(c, [asset.id])).get(asset.id) ?? [];
  const plans = await plansOf(c, asset, changes, date);
  const end = plans.accounting.end;
  let tax: DisposalValues['tax'] = null;
  if (plans.tax.ok && plans.tax.plan.writeOff) {
    const writeOff = plans.tax.plan.writeOff;
    tax = {
      writeOff,
      ...disposalTaxEffect({ kind, bookValue: end.bookValue, taxValue: writeOff.taxValue }),
    };
  }
  return {
    currency: date < '2026-01-01' ? 'BGN' : 'EUR',
    end,
    fullyDepreciated: fullyDepreciated(end),
    tax,
    taxNote: plans.tax.ok ? null : plans.tax.reason,
  };
}

export type DisposalPreview = { ok: true; values: DisposalValues } | { ok: false; error: string };

/** What a disposal on `date` would post, before it is confirmed. */
export async function disposalPreview(
  pool: Pool,
  tenant: ReportTenant,
  assetId: string,
  kind: DisposalKind,
  date: string,
): Promise<DisposalPreview> {
  return withTenant(pool, tenant, async (c) => {
    const asset = await loadAsset(c, assetId);
    if (!asset) return { ok: false, error: 'Активът не е намерен.' };
    if (date < asset.acquisitionDate) {
      return { ok: false, error: 'Датата на отписване е преди придобиването.' };
    }
    return { ok: true, values: await values(c, asset, kind, date) };
  });
}

export type DisposalInput = {
  kind: DisposalKind;
  date: string;
  /** The account for the book value; null: the policy's. */
  accountId: string | null;
  document: string | null;
};

export type DisposeResult =
  | { ok: true; id: string; entryId: string; number: number; values: DisposalValues }
  | { ok: false; error: string };

/** Writes the asset off with one posted entry on the date of the disposal. */
export async function disposeAsset(
  pool: Pool,
  tenant: ReportTenant,
  assetId: string,
  input: DisposalInput,
): Promise<DisposeResult> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      // Serialized with the accruals, the changes and other disposals of the company.
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('depreciation_run'), hashtext($1))`, [
        tenant.companyId,
      ]);
      const asset = await loadAsset(c, assetId);
      if (!asset) throw new Refused('Активът не е намерен.');
      if (asset.disposedOn) throw new Refused('Активът вече е отписан.');
      const p = (
        await c.query<{ id: string; locked: boolean; currency: Money }>(
          `SELECT p.id, p.locked_at IS NOT NULL AS locked, fy.ledger_currency::text AS currency
           FROM app.period p JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id
           WHERE $1::date BETWEEN p.start_date AND p.end_date`,
          [input.date],
        )
      ).rows[0];
      if (!p) throw new Refused('За датата на отписване няма отворена година в книгите.');
      if (p.locked) throw new Refused('Периодът е заключен: отписване в него не се записва.');
      const v = await values(c, asset, input.kind, input.date);
      if (v.end.currency !== p.currency) {
        throw new Refused('Стойностите на актива не са във валутата на книгите за годината.');
      }
      const accountId =
        input.accountId ??
        (
          await c.query<{ id: string | null }>(
            'SELECT disposal_account_id AS id FROM app.asset_setting',
          )
        ).rows[0]?.id ??
        null;
      if (!accountId) {
        throw new Refused(
          'Изберете сметка за балансовата стойност или я задайте в „ДМА: настройки“.',
        );
      }
      const accts = (
        await c.query<{ asset_account_id: string; depreciation_account_id: string }>(
          'SELECT asset_account_id, depreciation_account_id FROM app.fixed_asset WHERE id = $1',
          [assetId],
        )
      ).rows[0];
      if (!accts) throw new Refused('Активът не е намерен.');
      const label = `${asset.inventoryNo} ${asset.name}`;
      const entryId = (
        await c.query<{ id: string }>(
          `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [
            tenant.officeId,
            tenant.companyId,
            p.id,
            input.date,
            `Отписване на актив № ${label}`.slice(0, 500),
            tenant.userId,
          ],
        )
      ).rows[0]?.id;
      if (!entryId) throw new Error('journal_entry insert returned no id');
      const lines: [string, 'D' | 'C', string][] = [
        [accts.depreciation_account_id, 'D', v.end.accumulated],
        [accountId, 'D', v.end.bookValue],
        [accts.asset_account_id, 'C', v.end.cost],
      ];
      let n = 0;
      for (const [account, side, amount] of lines) {
        if (Number(amount) <= 0) continue;
        await c.query(
          `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount, description)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            tenant.officeId,
            tenant.companyId,
            entryId,
            ++n,
            account,
            side,
            amount,
            `Отписване: ${label}`.slice(0, 500),
          ],
        );
      }
      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO app.fixed_asset_disposal (office_id, company_id, asset_id, kind, disposal_date, account_id, entry_id, document)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [
            tenant.officeId,
            tenant.companyId,
            assetId,
            input.kind,
            input.date,
            accountId,
            entryId,
            input.document?.trim() || null,
          ],
        )
      ).rows[0]?.id;
      if (!id) throw new Error('disposal insert returned no id');
      const number = (
        await c.query<{ number: number }>(
          `UPDATE app.journal_entry SET status = 'posted' WHERE id = $1 RETURNING number`,
          [entryId],
        )
      ).rows[0]?.number;
      if (number === undefined) throw new Error('posting returned no number');
      return { ok: true as const, id, entryId, number, values: v };
    });
  } catch (err) {
    return failure(err);
  }
}

/** Undoes a disposal by reversing its entry on the same date. */
export async function undoDisposal(
  pool: Pool,
  tenant: ReportTenant,
  disposalId: string,
): Promise<{ ok: true; number: number } | { ok: false; error: string }> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const d = (
        await c.query<{ entry_id: string; date: string; label: string; live: boolean }>(
          `SELECT d.entry_id, d.disposal_date::text AS date, f.inventory_no || ' ' || f.name AS label,
                  app.depreciation_run_is_live(d.entry_id) AS live
           FROM app.fixed_asset_disposal d JOIN app.fixed_asset f ON f.id = d.asset_id
           WHERE d.id = $1`,
          [disposalId],
        )
      ).rows[0];
      if (!d) throw new Refused('Отписването не е намерено.');
      if (!d.live) throw new Refused('Отписването вече е отменено.');
      const rev = (
        await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2, $3) AS id', [
          d.entry_id,
          d.date,
          `Отмяна: отписване на актив № ${d.label}`.slice(0, 500),
        ])
      ).rows[0]?.id;
      const number = (
        await c.query<{ number: number }>('SELECT number FROM app.journal_entry WHERE id = $1', [
          rev,
        ])
      ).rows[0]?.number;
      if (number === undefined) throw new Error('reversal has no number');
      return { ok: true as const, number };
    });
  } catch (err) {
    return failure(err);
  }
}

/** The disposals of an asset, the latest first (undone ones say by which entry). */
export async function assetDisposals(
  pool: Pool,
  tenant: ReportTenant,
  assetId: string,
): Promise<AssetDisposal[]> {
  return withTenant(pool, tenant, async (c) =>
    (
      await c.query<{
        id: string;
        kind: DisposalKind;
        date: string;
        document: string | null;
        account_label: string;
        entry_id: string;
        number: number | null;
        reversed_by: number | null;
      }>(
        `SELECT d.id, d.kind, d.disposal_date::text AS date, d.document,
                a.code || ' ' || a.name AS account_label, d.entry_id, e.number,
                (SELECT x.number FROM app.journal_entry x WHERE x.reverses_entry_id = d.entry_id) AS reversed_by
         FROM app.fixed_asset_disposal d
         JOIN app.account a ON a.id = d.account_id
         JOIN app.journal_entry e ON e.id = d.entry_id
         WHERE d.asset_id = $1
         ORDER BY d.created_at DESC`,
        [assetId],
      )
    ).rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      date: r.date,
      document: r.document,
      accountLabel: r.account_label,
      entryId: r.entry_id,
      entryNumber: r.number,
      reversedBy: r.reversed_by,
    })),
  );
}

function failure(err: unknown): { ok: false; error: string } {
  if (err instanceof Refused) return { ok: false, error: err.message };
  if (err instanceof DatabaseError) {
    if (err.code === '42501') return { ok: false, error: 'Нямате право да отписвате активи.' };
    if (err.code === '23503') return { ok: false, error: 'Сметката не е намерена.' };
    if (err.code === '23514' || err.code === '23505' || err.code === '22023') {
      return { ok: false, error: err.message };
    }
  }
  throw err;
}
