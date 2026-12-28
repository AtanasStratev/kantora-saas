'use server';
import { DatabaseError } from 'pg';
import { z } from 'zod';
import { confirmPassword } from '@/lib/confirm-password';
import { inviteBack } from '@/lib/lost-phone';
import { requirePanel } from '@/lib/panel';

type Result = { error?: string; done?: string };

const Reason = z.string().trim().min(1, 'Въведете причина.').max(200);
const Day = (message: string) => z.iso.date(message);
const Password = z.string().min(1, 'Въведете паролата си.').max(128);

/** Every action: valid input, an operator (asked again by the database), then the one function. */
async function act<T>(
  schema: z.ZodType<T>,
  input: unknown,
  fn: (p: T, ctx: Awaited<ReturnType<typeof requirePanel>>) => Promise<Result>,
): Promise<Result> {
  const ctx = await requirePanel();
  const p = schema.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  try {
    return await fn(p.data, ctx);
  } catch (err) {
    if (err instanceof DatabaseError && ['42501', '23514'].includes(err.code ?? '')) {
      return { error: err.message };
    }
    throw err;
  }
}

const Payment = z.object({
  officeId: z.uuid(),
  paidOn: Day('Въведете дата на плащането.'),
  amount: z.string('Въведете сума.').regex(/^\d{1,10}(\.\d{1,2})?$/, 'Въведете сума.'),
  until: Day('Въведете до кога е платено.'),
  note: z.string().trim().max(200),
});
export async function recordPayment(input: {
  officeId: string;
  paidOn: string | null;
  amount: string | null;
  until: string | null;
  note: string;
}): Promise<Result> {
  return act(Payment, input, async ({ officeId, ...p }, { panel }) => {
    await panel.recordPayment(officeId, p);
    return { done: 'Плащането е записано и срокът е удължен.' };
  });
}

const Term = z.object({ officeId: z.uuid(), until: Day('Въведете срок.'), reason: Reason });
export async function setTerm(input: {
  officeId: string;
  until: string | null;
  reason: string;
}): Promise<Result> {
  return act(Term, input, async (p, { panel }) => {
    await panel.setTerm(p.officeId, p.until, p.reason);
    return { done: 'Срокът е сменен.' };
  });
}

const Suspend = z.object({
  officeId: z.uuid(),
  suspend: z.boolean(),
  reason: Reason,
  password: Password,
});
export async function suspendOffice(input: z.input<typeof Suspend>): Promise<Result> {
  return act(Suspend, input, async (p, { panel, user }) => {
    const refused = await confirmPassword(user.id, p.password);
    if (refused) return { error: refused };
    await panel.suspend(p.officeId, p.suspend, p.reason);
    return { done: p.suspend ? 'Кантората е спряна.' : 'Кантората е пусната.' };
  });
}

const Annul = z.object({ officeId: z.uuid(), paymentId: z.uuid(), reason: Reason });
export async function annulPayment(input: z.input<typeof Annul>): Promise<Result> {
  return act(Annul, input, async (p, { panel }) => {
    await panel.annulPayment(p.officeId, p.paymentId, p.reason);
    return {};
  });
}

const Reset = z.object({
  officeId: z.uuid(),
  email: z.email('Имейлът не е валиден.').max(254),
  checked: z.string().trim().min(1, 'Опишете как е проверена самоличността.').max(200),
  password: Password,
});
export async function resetOwner(input: z.input<typeof Reset>): Promise<Result> {
  return act(Reset, { ...input, email: input.email.trim() }, async (p, { panel, user }) => {
    const refused = await confirmPassword(user.id, p.password);
    if (refused) return { error: refused };
    const person = await panel.resetTwoFactor(p.officeId, p.email, p.checked);
    const mailed = await inviteBack(person, 'поддръжката на програмата');
    return {
      done: mailed
        ? 'Защитата е нулирана и връзката за нова парола е изпратена.'
        : 'Защитата е нулирана, но имейлът не тръгна. Нека поиска връзка от „Забравена парола“.',
    };
  });
}
