'use server';
import { annulCashOrder, createCashDesk, postCashOrder } from '@kantora/db';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';

type Result<T = object> =
  ({ error?: undefined } & T) | { error: string; problems?: string[]; limitWarning?: string };

const id = z.uuid();
const optId = z.union([z.uuid(), z.literal('')]).transform((v) => v || null);

/** A cash desk and its ledger account (owner and chief accountant). */
export async function addCashDesk(input: { name: string; accountId: string }): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = z
    .object({
      name: z.string().trim().min(1, 'Въведете наименование.').max(100),
      accountId: z.uuid('Изберете сметка.'),
    })
    .safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const r = await createCashDesk(appPool, scope.tenant, p.data);
  return r.ok ? {} : { error: r.error };
}

const OrderInput = z.object({
  deskId: z.uuid('Изберете каса.'),
  kind: z.enum(['receipt', 'payment']),
  orderDate: z.iso.date('Въведете дата.'),
  personName: z.string().max(150),
  counterpartyId: optId,
  basis: z.string().max(500),
  amount: z.string().trim().max(20),
  contraAccountId: z.uuid('Изберете кореспондираща сметка.'),
  documentNumber: z
    .string()
    .trim()
    .max(50)
    .transform((v) => v || null),
  documentDate: z.union([z.iso.date(), z.literal('')]).transform((v) => v || null),
  confirmLimit: z.boolean().default(false),
});

/** Posts a cash order with its entry (ADR-0025). */
export async function saveCashOrder(
  input: z.input<typeof OrderInput>,
): Promise<Result<{ orderId: string; number: number; entryNumber: number }>> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const p = OrderInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const r = await postCashOrder(appPool, scope.tenant, p.data);
  if (r.ok) return { orderId: r.orderId, number: r.number, entryNumber: r.entryNumber };
  if (r.limitWarning) return { error: '', limitWarning: r.limitWarning };
  return { error: 'Ордерът не е осчетоводен.', problems: r.problems };
}

/** ЗСч чл. 8: annuls a wrong order by reversing its entry. */
export async function annulOrder(orderId: string): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!id.safeParse(orderId).success) return { error: 'Невалиден ордер.' };
  const r = await annulCashOrder(appPool, scope.tenant, orderId);
  return r.ok ? {} : { error: r.problems[0] ?? 'Ордерът не е анулиран.' };
}
