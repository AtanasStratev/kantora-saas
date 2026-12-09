'use server';
import { createBankAccount, setBankAccountActive } from '@kantora/db';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';

type Result = { error?: undefined } | { error: string };

const Input = z.object({
  name: z.string().trim().min(1, 'Въведете наименование.').max(100),
  bankName: z.string().trim().max(100),
  iban: z.string().max(60),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'Валутата е код от 3 букви, напр. EUR.'),
  accountId: z.uuid('Изберете сметка от сметкоплана.'),
});

/**
 * A bank account of the company (owner and chief accountant). The IBAN is encrypted before
 * the database and never logged (ADR-0024).
 */
export async function addBankAccount(input: z.input<typeof Input>): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = Input.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const r = await createBankAccount(appPool, scope.tenant, fieldKeys(), p.data);
  return r.ok ? {} : { error: r.error };
}

export async function toggleBankAccount(id: string, active: boolean): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалидна сметка.' };
  const ok = await setBankAccountActive(appPool, scope.tenant, id, active === true);
  return ok ? {} : { error: 'Сметката не е променена.' };
}
