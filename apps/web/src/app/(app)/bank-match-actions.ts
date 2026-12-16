'use server';
import { postMatch, undoMatch } from '@kantora/db';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';

type Result<T = object> = ({ error?: undefined } & T) | { error: string; problems?: string[] };

const money = z
  .string()
  .trim()
  .max(20)
  .transform((v) => v.replace(',', '.'));

const MatchInput = z.object({
  transactionId: z.uuid(),
  allocations: z
    .array(
      z.object({
        accountId: z.uuid(),
        counterpartyId: z.uuid(),
        documentNumber: z.string().trim().min(1).max(50),
        amount: money,
      }),
    )
    .max(50),
  rest: z
    .object({
      accountId: z.uuid('Изберете сметка за остатъка.'),
      counterpartyId: z.union([z.uuid(), z.literal('')]).transform((v) => v || null),
      amount: money,
    })
    .nullable(),
});

/** Posts the payment of a statement line against the chosen documents (ADR-0027). */
export async function confirmMatch(
  input: z.input<typeof MatchInput>,
): Promise<Result<{ entryNumber: number }>> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const p = MatchInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const r = await postMatch(appPool, scope.tenant, p.data);
  return r.ok
    ? { entryNumber: r.entryNumber }
    : { error: 'Редът не е разнесен.', problems: r.problems };
}

/** Undoes a match by reversing its entry. */
export async function undoBankMatch(transactionId: string): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(transactionId).success) return { error: 'Невалиден ред.' };
  const r = await undoMatch(appPool, scope.tenant, transactionId);
  return r.ok ? {} : { error: r.problems[0] ?? 'Разнасянето не е отменено.' };
}
