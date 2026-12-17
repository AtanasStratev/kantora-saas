'use server';
import {
  copyFsMapping,
  setCompanyFramework,
  setCompanySizeCategory,
  setFsMapping,
} from '@kantora/db';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';

/**
 * ГФО (ADR-0040): the account → line mapping and the company category. Both are settings
 * of the company (company.edit: owner and chief accountant); RLS checks the same again.
 */
type Result<T = object> = ({ error?: undefined } & T) | { error: string };

const Statement = z.enum(['balance', 'income']);
const LineCode = z.string().regex(/^[0-9A-Z]{2,8}$/, 'Изберете ред от формата.');
const FsSetSchema = z.enum(['nas', 'ifrs']);
const Prefixes = z
  .string()
  .trim()
  .max(200)
  .transform((s) => s.split(/[\s,;]+/).filter(Boolean))
  .pipe(
    z
      .array(
        z.string().regex(/^[0-9A-Za-z]{1,10}$/, 'Въведете началото на номерата, напр. 60, 61.'),
      )
      .min(1, 'Въведете началото на номерата, напр. 60, 61.'),
  );

const ByPrefix = z.object({
  set: FsSetSchema,
  statement: Statement,
  prefixes: Prefixes,
  line: LineCode,
  reverse: LineCode.or(z.literal('')),
});

/** Puts every account whose number starts with one of the prefixes on a line. */
export async function mapByPrefix(input: {
  set: string;
  statement: string;
  prefixes: string;
  line: string;
  reverse: string;
}): Promise<Result<{ changed: number }>> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  if (!scope.period) return { error: 'Изберете период (Alt+P).' };
  const p = ByPrefix.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const r = await setFsMapping(appPool, scope.tenant, scope.period.id, {
    set: p.data.set,
    statement: p.data.statement,
    prefixes: p.data.prefixes,
    line: p.data.line,
    reverse: p.data.reverse || null,
  });
  return r.ok ? { changed: r.changed } : { error: r.error };
}

const OneAccount = z.object({
  set: FsSetSchema,
  statement: Statement,
  accountId: z.uuid(),
  line: LineCode.or(z.literal('')),
  reverse: LineCode.or(z.literal('')),
});

/** Sets (or, with an empty line, removes) the line of one account. */
export async function mapAccount(input: {
  set: string;
  statement: string;
  accountId: string;
  line: string;
  reverse: string;
}): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  if (!scope.period) return { error: 'Изберете период (Alt+P).' };
  const p = OneAccount.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const r = await setFsMapping(appPool, scope.tenant, scope.period.id, {
    set: p.data.set,
    statement: p.data.statement,
    accountIds: [p.data.accountId],
    line: p.data.line || null,
    reverse: p.data.reverse || null,
  });
  return r.ok ? {} : { error: r.error };
}

/** Copies the mapping of another company of the office to the accounts without a line. */
export async function copyMappingFrom(companyId: string): Promise<Result<{ copied: number }>> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const id = z.uuid('Изберете фирма.').safeParse(companyId);
  if (!id.success) return { error: id.error.issues[0]?.message ?? 'Изберете фирма.' };
  if (!scope.ctx.companies.some((c) => c.id === id.data))
    return { error: 'Фирмата не е намерена.' };
  const r = await copyFsMapping(appPool, { ...scope.tenant, companyId: id.data }, scope.tenant);
  return r.ok ? { copied: r.copied } : { error: r.error };
}

const Category = z.enum(['micro', 'small', 'medium', 'large']).or(z.literal(''));

export async function setSizeCategory(category: string): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const c = Category.safeParse(category);
  if (!c.success) return { error: 'Невалидна категория.' };
  const r = await setCompanySizeCategory(appPool, scope.tenant, c.data || null);
  return r.ok ? {} : { error: r.error };
}

export async function setFramework(framework: string): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const f = FsSetSchema.safeParse(framework);
  if (!f.success) return { error: 'Невалидна рамка.' };
  const r = await setCompanyFramework(appPool, scope.tenant, f.data);
  return r.ok ? {} : { error: r.error };
}
