/** Legal parameters in the database (PROMPT.md 3.1). */
import {
  BGN_PER_EUR,
  LEGAL_PARAMETERS,
  yearCoverage,
  type ParameterVersion,
} from '@kantora/domain';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('legal parameters', () => {
  it('the code constant for BGN/EUR equals the sourced parameter', async () => {
    const r = await app.query<{ v: string }>(
      `SELECT app.legal_numeric('eur_bgn_conversion_rate', DATE '2026-01-01')::text AS v`,
    );
    expect(Number(r.rows[0]!.v)).toBe(Number(BGN_PER_EUR.toString()));
    expect(r.rows[0]!.v.replace(/0+$/, '')).toBe(BGN_PER_EUR.toString());
  });

  it('there is no value before the date it took effect', async () => {
    const r = await app.query<{ v: string | null }>(
      `SELECT app.legal_numeric('eur_bgn_conversion_rate', DATE '2025-12-31') AS v`,
    );
    expect(r.rows[0]!.v).toBeNull();
  });

  it('every parameter has a source and a verification date', async () => {
    const r = await app.query<{ key: string }>(
      `SELECT key FROM app.legal_parameter
       WHERE coalesce(source_url, '') = '' OR coalesce(source_ref, '') = '' OR verified_at IS NULL`,
    );
    expect(r.rows).toEqual([]);
  });

  it('the application cannot change legal parameters', async () => {
    await expect(
      app.query(
        `UPDATE app.legal_parameter SET value_numeric = 2 WHERE key = 'eur_bgn_conversion_rate'`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      app.query(
        `INSERT INTO app.legal_parameter (key, value_numeric, valid_from, source_url, source_ref, verified_at)
         VALUES ('x', 1, DATE '2026-01-01', 'u', 'r', DATE '2026-01-01')`,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('overlapping versions of the same key are rejected by the database', async () => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.system_actor', 'test', true)`);
      await expect(
        c.query(
          `INSERT INTO app.legal_parameter (key, value_numeric, valid_from, source_url, source_ref, verified_at)
           VALUES ('eur_bgn_conversion_rate', 2, DATE '2027-01-01', 'u', 'r', DATE '2026-01-01')`,
        ),
      ).rejects.toThrow(/legal_parameter_no_overlap/);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('tax depreciation under ЗКПО: norms by category and the tax asset threshold by acquisition date', async () => {
    const v = async (key: string, on: string) =>
      (
        await app.query<{ v: string | null }>(`SELECT app.legal_numeric($1, $2::date)::text AS v`, [
          key,
          on,
        ])
      ).rows[0]!.v;
    const norms = await Promise.all(
      [1, 2, 3, 4, 5, 7].map((n) => v(`tax_depreciation_norm_cat${n}`, '2025-06-30')),
    );
    expect(norms.map(Number)).toEqual([4, 30, 10, 50, 25, 15]);
    expect(Number(await v('tax_depreciation_norm_cat5_electric', '2026-01-01'))).toBe(50);
    expect(await v('tax_depreciation_norm_cat5_electric', '2025-12-31')).toBeNull();
    // 700 лв. for assets acquired up to 2026; 1000 euro from 2027.
    expect(Number(await v('tax_asset_threshold_bgn', '2026-12-31'))).toBe(700);
    expect(await v('tax_asset_threshold_bgn', '2027-01-01')).toBeNull();
    expect(Number(await v('tax_asset_threshold_eur', '2027-01-01'))).toBe(1000);
    const cat6 = await app.query<{ value_json: { numerator: number; denominator: number } }>(
      `SELECT value_json FROM app.legal_parameter WHERE key = 'tax_depreciation_norm_cat6_max'`,
    );
    expect(cat6.rows[0]!.value_json).toEqual({ numerator: 100, denominator: 3 });
  });

  it('every key is known, with its way of renewal; 2026 and 2027 are whole (ADR-0076)', async () => {
    const { rows } = await app.query<ParameterVersion>(
      `SELECT key, valid_from::text AS "validFrom", valid_to::text AS "validTo",
              verified_at::date::text AS "verifiedAt" FROM app.legal_parameter`,
    );
    expect([...new Set(rows.map((r) => r.key))].sort()).toEqual(
      Object.keys(LEGAL_PARAMETERS).sort(),
    );
    for (const year of [2026, 2027])
      expect(yearCoverage(rows, year)).toEqual({ year, missing: [], ending: [] });
    // A value set yearly ends with its year: a new year never starts with an old one.
    const crossing = rows.filter(
      (r) =>
        LEGAL_PARAMETERS[r.key]?.renewal === 'yearly' &&
        r.validTo?.slice(0, 4) !== r.validFrom.slice(0, 4),
    );
    expect(crossing).toEqual([]);
  });

  it('reverse charge for grain goes on until the end of 2030 (ДВ бр. 110/2026, § 104)', async () => {
    const on = async (day: string) =>
      (
        await app.query<{ v: string | null }>(
          `SELECT app.legal_numeric('vat_reverse_charge_annex2_part2', $1::date)::text AS v`,
          [day],
        )
      ).rows[0]?.v ?? null;
    expect(Number(await on('2026-12-31'))).toBe(1);
    expect(Number(await on('2027-01-01'))).toBe(1);
    expect(Number(await on('2030-12-31'))).toBe(1);
    expect(await on('2031-01-01')).toBeNull();
  });
});
