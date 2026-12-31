import {
  childReliefRefs,
  formatDate,
  monthlyChildRelief,
  type ChildReliefMonthly,
  type ChildReliefRefs,
} from '@kantora/domain';
import { DatabaseError, type Pool } from 'pg';
import { z } from 'zod';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Advance use of the reliefs for children (ЗДБРБ 2026, ПЗР § 3, ал. 4–8;
 * from 2027 ЗДДФЛ, чл. 22г¹; ADR-0052, ADR-0076): one
 * declaration per person and year; from its month the monthly tax base is lowered.
 */
export type ChildReliefDeclaration = {
  year: number;
  declaredOn: string;
  children: number;
  disabledChildren: number;
};

export const ChildReliefInput = z.object({
  declaredOn: z.iso.date(),
  children: z.number().int().min(0).max(3),
  disabledChildren: z.number().int().min(0).max(9),
});

function failure(e: unknown): { ok: false; error: string } {
  if (e instanceof DatabaseError) {
    if (e.code === '42501')
      return { ok: false, error: 'Нямате право да променяте данните за ТРЗ.' };
    if (e.code === '23514') {
      return { ok: false, error: 'Посочете поне едно дете; датата е в годината на декларацията.' };
    }
  }
  throw e;
}

export async function childReliefDeclarations(
  pool: Pool,
  tenant: ReportTenant,
  employeeId: string,
): Promise<ChildReliefDeclaration[]> {
  return withTenant(pool, tenant, async (c) =>
    (
      await c.query<{
        year: number;
        declared_on: string;
        children: number;
        disabled_children: number;
      }>(
        `SELECT year, declared_on::text, children, disabled_children FROM app.child_relief_declaration
         WHERE employee_id = $1 ORDER BY year DESC`,
        [employeeId],
      )
    ).rows.map((r) => ({
      year: r.year,
      declaredOn: r.declared_on,
      children: r.children,
      disabledChildren: r.disabled_children,
    })),
  );
}

/** The declaration is given once a year (§ 3, ал. 5); a correction replaces it. */
export async function saveChildReliefDeclaration(
  pool: Pool,
  tenant: ReportTenant,
  employeeId: string,
  input: z.infer<typeof ChildReliefInput>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const x = ChildReliefInput.parse(input);
  const year = Number(x.declaredOn.slice(0, 4));
  if (year < 2026) return { ok: false, error: 'Авансовото облекчение за деца е от 2026 г.' };
  const amounts = await monthlyAmounts(pool, year);
  if (!amounts) {
    return {
      ok: false,
      error: `За ${year} г. няма текст на закон с месечните суми на облекчението за деца.`,
    };
  }
  try {
    return await withTenant(pool, tenant, async (c) => {
      await c.query(
        `INSERT INTO app.child_relief_declaration (office_id, company_id, employee_id, year, declared_on, children, disabled_children)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (company_id, employee_id, year) DO UPDATE SET
           declared_on = EXCLUDED.declared_on, children = EXCLUDED.children,
           disabled_children = EXCLUDED.disabled_children`,
        [
          tenant.officeId,
          tenant.companyId,
          employeeId,
          year,
          x.declaredOn,
          x.children,
          x.disabledChildren,
        ],
      );
      return { ok: true as const };
    });
  } catch (e) {
    return failure(e);
  }
}

export async function deleteChildReliefDeclaration(
  pool: Pool,
  tenant: ReportTenant,
  employeeId: string,
  year: number,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const n = await withTenant(
      pool,
      tenant,
      async (c) =>
        (
          await c.query(
            `DELETE FROM app.child_relief_declaration WHERE employee_id = $1 AND year = $2`,
            [employeeId, year],
          )
        ).rowCount ?? 0,
    );
    return n === 1
      ? { ok: true }
      : { ok: false, error: 'Няма такава декларация или нямате право.' };
  } catch (e) {
    return failure(e);
  }
}

const Monthly = z.object({
  one: z.string(),
  two: z.string(),
  three: z.string(),
  disabledChild: z.string(),
});

async function monthlyAmounts(pool: Pool, year: number): Promise<ChildReliefMonthly | null> {
  const r = await pool.query<{ j: unknown }>(
    `SELECT value_json AS j FROM app.legal_parameter
     WHERE key = 'tax_relief_children_monthly' AND valid_from <= $1::date
       AND (valid_to IS NULL OR $1::date <= valid_to)`,
    [`${year}-12-31`],
  );
  const j = r.rows[0]?.j;
  return j ? Monthly.parse(j) : null;
}

/** The relief for the month, if a declaration was given by its last day. */
export async function childReliefForMonth(
  pool: Pool,
  tenant: ReportTenant,
  employeeId: string,
  year: number,
  lastDay: string,
): Promise<{ amount: string; basis: string; refs: ChildReliefRefs } | { error: string } | null> {
  const d = (await childReliefDeclarations(pool, tenant, employeeId)).find(
    (x) => x.year === year && x.declaredOn <= lastDay,
  );
  if (!d) return null;
  const amounts = await monthlyAmounts(pool, year);
  if (!amounts) return { error: `За ${year} г. няма месечни суми на облекчението за деца.` };
  const parts = [
    d.children > 0
      ? `${d.children === 3 ? '3 и повече деца' : d.children === 1 ? '1 дете' : '2 деца'}`
      : '',
    d.disabledChildren > 0 ? `${d.disabledChildren} с увреждане` : '',
  ].filter(Boolean);
  const refs = childReliefRefs(year);
  return {
    refs,
    amount: monthlyChildRelief(d.children, d.disabledChildren, amounts),
    basis: `${refs.amount}: ${parts.join(', ')}; декларация от ${formatDate(d.declaredOn)}`,
  };
}
