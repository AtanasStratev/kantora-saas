'use server';
import { SAFT_ACCOUNT_TYPES } from '@kantora/domain';
import { applySaftSuggestions, setAccountSaft, withTenant } from '@kantora/db';
import { DatabaseError } from 'pg';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';

type Result<T = object> = ({ error?: undefined } & T) | { error: string };

const AccountSaft = z.object({
  accountId: z.uuid(),
  code: z
    .string()
    .trim()
    .regex(/^([1-9][0-9]{2,4})?$/, 'Кодът по SAF-T е от 3 до 5 цифри.'),
  type: z.union([z.enum(SAFT_ACCOUNT_TYPES), z.literal('')]),
});

/** Saves the SAF-T code and type of one account (ADR-0055). Empty clears it. */
export async function saveAccountSaft(input: z.input<typeof AccountSaft>): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = AccountSaft.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  try {
    const ok = await withTenant(appPool, scope.tenant, (c) =>
      setAccountSaft(c, p.data.accountId, p.data.code || null, p.data.type || null),
    );
    return ok ? {} : { error: 'Сметката не е намерена.' };
  } catch (err) {
    if (err instanceof DatabaseError && err.code === '23514') return { error: err.message };
    throw err;
  }
}

/** Fills every unmapped account that has a single suggested code. */
export async function fillSaftSuggestions(version: string): Promise<Result<{ filled: number }>> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  if (!/^[0-9]+\.[0-9]+(\.[0-9]+)?$/.test(version)) return { error: 'Невалидна версия.' };
  const filled = await withTenant(appPool, scope.tenant, (c) => applySaftSuggestions(c, version));
  return { filled };
}
