'use server';
import {
  closeYear,
  openNextYear,
  runCarryForward,
  setClosingAccounts,
  undoCarryForward,
  undoYearClose,
} from '@kantora/db';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';

/** Годишно приключване (ADR-0038). RLS checks the same rights again in the database. */
type Result<T = object> = ({ error?: undefined } & T) | { error: string };

export async function openYearAfter(): Promise<Result<{ year: number }>> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  if (!scope.period) return { error: 'Изберете период (Alt+P).' };
  const r = await openNextYear(appPool, scope.tenant, scope.period.id);
  return r.ok ? { year: r.year } : { error: r.error };
}

const Prefixes = z
  .string()
  .trim()
  .max(200)
  .transform((s) => s.split(/[\s,;]+/).filter(Boolean))
  .pipe(
    z.array(z.string().regex(/^[0-9A-Za-z]{1,10}$/, 'Въведете началото на номерата, напр. 6, 7.')),
  );

/** Marks the accounts whose code starts with one of the prefixes ("6, 7"). */
export async function markClosingByPrefix(
  prefixes: string,
  closes: boolean,
): Promise<Result<{ changed: number }>> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = Prefixes.safeParse(prefixes);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  if (p.data.length === 0) return { error: 'Въведете началото на номерата, напр. 6, 7.' };
  const r = await setClosingAccounts(appPool, scope.tenant, { prefixes: p.data, closes });
  return r.ok ? { changed: r.changed } : { error: r.error };
}

export async function markClosingAccount(accountId: string, closes: boolean): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const id = z.uuid().safeParse(accountId);
  if (!id.success) return { error: 'Невалидна сметка.' };
  const r = await setClosingAccounts(appPool, scope.tenant, { ids: [id.data], closes });
  return r.ok ? {} : { error: r.error };
}

export async function closeTheYear(resultAccountId: string): Promise<Result<{ number: number }>> {
  const scope = await companyScope('period.lock');
  if ('error' in scope) return { error: scope.error };
  if (!scope.period) return { error: 'Изберете период (Alt+P).' };
  const id = z.uuid('Изберете сметка за финансовия резултат.').safeParse(resultAccountId);
  if (!id.success) return { error: id.error.issues[0]?.message ?? 'Невалидна сметка.' };
  const r = await closeYear(appPool, scope.tenant, scope.period.id, id.data);
  return r.ok ? { number: r.number } : { error: r.error };
}

export async function undoTheYearClose(): Promise<Result<{ number: number }>> {
  const scope = await companyScope('period.lock');
  if ('error' in scope) return { error: scope.error };
  if (!scope.period) return { error: 'Изберете период (Alt+P).' };
  const r = await undoYearClose(appPool, scope.tenant, scope.period.id);
  return r.ok ? { number: r.number } : { error: r.error };
}

/** Пренос на салдата в следващата година (ADR-0042); `redo` after a correction of the year. */
export async function carryBalancesForward(
  redo: boolean,
): Promise<Result<{ number: number; reversed: number | null }>> {
  const scope = await companyScope('period.lock');
  if ('error' in scope) return { error: scope.error };
  if (!scope.period) return { error: 'Изберете период (Alt+P).' };
  const r = await runCarryForward(appPool, scope.tenant, scope.period.id, { redo: redo === true });
  return r.ok ? { number: r.number, reversed: r.reversed } : { error: r.error };
}

export async function undoTheCarryForward(): Promise<Result<{ number: number }>> {
  const scope = await companyScope('period.lock');
  if ('error' in scope) return { error: scope.error };
  if (!scope.period) return { error: 'Изберете период (Alt+P).' };
  const r = await undoCarryForward(appPool, scope.tenant, scope.period.id);
  return r.ok ? { number: r.number } : { error: r.error };
}
