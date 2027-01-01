'use server';
import { parseCountry, parseEik, parseVatNumber } from '@kantora/domain';
import { setCounterpartySaft, withTenant } from '@kantora/db';
import { DatabaseError, type PoolClient } from 'pg';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';

/**
 * Counterparties, cost objects and the analytic needs of an account (ADR-0014). Every
 * action checks the permission here; RLS and the triggers check again in the database.
 */
type Result<T = object> = ({ error?: undefined } & T) | { error: string };

function dbError(err: unknown, duplicate: string): { error: string } {
  if (err instanceof DatabaseError) {
    if (['23514', '22023', '42501'].includes(err.code ?? '')) return { error: err.message };
    if (err.code === '23505') return { error: duplicate };
  }
  throw err;
}

/** The code must be in the country list of the NRA (SAF-T, MF.TT.12), e.g. not "UK". */
async function countryProblem(c: PoolClient, code: string): Promise<string | null> {
  const r = await c.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM app.saft_nomenclature WHERE kind = 'country' AND code = $1) AS ok`,
    [code],
  );
  return r.rows[0]?.ok
    ? null
    : `Няма държава с код „${code}“. Кодът е от 2 букви, напр. BG, DE, US.`;
}

const CounterpartyInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Въведете наименование.')
    .max(200, 'Наименованието е твърде дълго.'),
  eik: z.string().max(40),
  vatNumber: z.string().max(40),
  /** Empty: from the VAT number, otherwise BG. */
  country: z.string().max(40).optional(),
  address: z.string().trim().max(300, 'Адресът е твърде дълъг.'),
  /** Населено място: mandatory in every SAF-T address (S.AD.5, ADR-0057). */
  city: z.string().trim().max(35, 'Населеното място е до 35 знака (SAF-T).').optional(),
});
export type CounterpartyInput = z.input<typeof CounterpartyInput>;

/** Accountants create counterparties while entering documents (no detour to a manager). */
export async function createCounterparty(
  input: CounterpartyInput,
): Promise<Result<{ id: string; name: string; eik: string | null; country: string }>> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const p = CounterpartyInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const eik = parseEik(p.data.eik);
  if (!eik.ok) return { error: eik.error };
  const vat = parseVatNumber(p.data.vatNumber);
  if (!vat.ok) return { error: vat.error };
  const country = parseCountry(p.data.country ?? '', vat.value);
  if (!country.ok) return { error: country.error };
  try {
    return await withTenant(appPool, scope.tenant, async (c) => {
      const problem = await countryProblem(c, country.value);
      if (problem) return { error: problem };
      const r = await c.query<{ id: string }>(
        `INSERT INTO app.counterparty
           (office_id, company_id, name, eik, vat_number, address, city, country)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          scope.tenant.officeId,
          scope.tenant.companyId,
          p.data.name,
          eik.value,
          vat.value,
          p.data.address,
          p.data.city || null,
          country.value,
        ],
      );
      const id = r.rows[0]?.id;
      if (!id) throw new Error('counterparty insert returned no id');
      return { id, name: p.data.name, eik: eik.value, country: country.value };
    });
  } catch (err) {
    return dbError(err, `Контрагент с ЕИК ${eik.value ?? ''} вече има в тази фирма.`);
  }
}

const CounterpartySaft = z.object({
  id: z.uuid(),
  city: z.string().trim().max(35, 'Населеното място е до 35 знака (SAF-T).'),
  relatedParty: z.boolean(),
  country: z.string().max(40),
});

/** Country, населено място and "свързано лице" of a counterparty, for SAF-T (ADR-0057). */
export async function saveCounterpartySaft(
  input: z.input<typeof CounterpartySaft>,
): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const p = CounterpartySaft.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  if (!p.data.country.trim()) return { error: 'Въведете държавата: код от 2 букви.' };
  const country = parseCountry(p.data.country, null);
  if (!country.ok) return { error: country.error };
  try {
    return await withTenant(appPool, scope.tenant, async (c) => {
      const problem = await countryProblem(c, country.value);
      if (problem) return { error: problem };
      const { id, city, relatedParty } = p.data;
      const ok = await setCounterpartySaft(c, id, city || null, relatedParty, country.value);
      return ok ? {} : { error: 'Контрагентът не е намерен.' };
    });
  } catch (err) {
    return dbError(err, '');
  }
}

export async function setCounterpartyActive(id: string, active: boolean): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const v = z.uuid().safeParse(id);
  if (!v.success) return { error: 'Невалиден контрагент.' };
  try {
    const n = await withTenant(
      appPool,
      scope.tenant,
      async (c) =>
        (
          await c.query('UPDATE app.counterparty SET is_active = $2 WHERE id = $1', [
            v.data,
            active,
          ])
        ).rowCount,
    );
    return n ? {} : { error: 'Контрагентът не е намерен.' };
  } catch (err) {
    return dbError(err, 'Такъв запис вече съществува.');
  }
}

const CostObjectInput = z.object({
  code: z
    .string()
    .trim()
    .regex(
      /^[0-9A-Za-zА-Яа-я][0-9A-Za-zА-Яа-я./-]{0,29}$/,
      'Кодът е до 30 знака: букви, цифри, точка, тире, наклонена черта.',
    ),
  name: z.string().trim().min(1, 'Въведете наименование.').max(200),
});

export async function createCostObject(input: z.infer<typeof CostObjectInput>): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = CostObjectInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  try {
    await withTenant(appPool, scope.tenant, (c) =>
      c.query(
        'INSERT INTO app.cost_object (office_id, company_id, code, name) VALUES ($1, $2, $3, $4)',
        [scope.tenant.officeId, scope.tenant.companyId, p.data.code, p.data.name],
      ),
    );
    return {};
  } catch (err) {
    return dbError(err, `Обект с код ${p.data.code} вече има.`);
  }
}

export async function setCostObjectActive(id: string, active: boolean): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const v = z.uuid().safeParse(id);
  if (!v.success) return { error: 'Невалиден обект.' };
  try {
    const n = await withTenant(
      appPool,
      scope.tenant,
      async (c) =>
        (await c.query('UPDATE app.cost_object SET is_active = $2 WHERE id = $1', [v.data, active]))
          .rowCount,
    );
    return n ? {} : { error: 'Обектът не е намерен.' };
  } catch (err) {
    return dbError(err, 'Такъв запис вече съществува.');
  }
}

const UnitInput = z.object({
  accountId: z.uuid(),
  unit: z.string().trim().max(20, 'Мярката е до 20 знака.'),
});

/** The unit of the quantities an account keeps; empty = none (ADR-0066). */
export async function setAccountUnit(input: z.input<typeof UnitInput>): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = UnitInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  try {
    const n = await withTenant(
      appPool,
      scope.tenant,
      async (c) =>
        (
          await c.query('UPDATE app.account SET quantity_unit = $2 WHERE id = $1', [
            p.data.accountId,
            p.data.unit || null,
          ])
        ).rowCount,
    );
    return n ? {} : { error: 'Сметката не е намерена.' };
  } catch (err) {
    return dbError(err, 'Такъв запис вече съществува.');
  }
}

const NeedInput = z.object({
  accountId: z.uuid(),
  need: z.enum(['counterparty', 'document', 'cost_object', 'currency']),
  value: z.boolean(),
});

/**
 * Turns an analytic need of an account on or off. It applies to entries posted from now
 * on; entries already posted keep what they have (their analytic report shows a
 * "без …" row for lines without it).
 */
export async function setAccountNeed(input: z.infer<typeof NeedInput>): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = NeedInput.safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  const column = {
    counterparty: 'needs_counterparty',
    document: 'needs_document',
    cost_object: 'needs_cost_object',
    currency: 'is_currency',
  }[p.data.need]; // fixed column names, never user input
  try {
    const n = await withTenant(
      appPool,
      scope.tenant,
      async (c) =>
        (
          await c.query(`UPDATE app.account SET ${column} = $2 WHERE id = $1`, [
            p.data.accountId,
            p.data.value,
          ])
        ).rowCount,
    );
    return n ? {} : { error: 'Сметката не е намерена.' };
  } catch (err) {
    return dbError(err, 'Такъв запис вече съществува.');
  }
}
