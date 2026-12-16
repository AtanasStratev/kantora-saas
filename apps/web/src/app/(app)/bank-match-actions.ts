'use server';
import { postMatch, setStatementClosing, undoMatch } from '@kantora/db';
import { parseAmount } from '@kantora/domain';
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

/** The bank's closing balance of a statement, typed from it; empty clears it (ADR-0028). */
export async function saveStatementClosing(input: {
  statementId: string;
  date: string;
  balance: string;
}): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const p = z
    .object({
      statementId: z.uuid(),
      date: z.union([z.iso.date('Въведете дата.'), z.literal('')]),
      balance: z.string().trim().max(25),
    })
    .safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const { statementId, date, balance } = p.data;
  if (!date && !balance) {
    const r = await setStatementClosing(appPool, scope.tenant, statementId, null);
    return r.ok ? {} : { error: r.error };
  }
  if (!date) return { error: 'Въведете датата на крайното салдо.' };
  const amount = parseAmount(balance);
  if (!amount.ok) return { error: amount.error };
  const r = await setStatementClosing(appPool, scope.tenant, statementId, {
    date,
    balance: amount.value,
  });
  return r.ok ? {} : { error: r.error };
}
