'use server';
import { headers } from 'next/headers';
import { z } from 'zod';
import { authPool } from '@/lib/auth';
import { recordSignInEvent } from '@/lib/auth-events';
import { finishNewPhone, startNewPhone, type NewPhone } from '@/lib/new-phone';
import { requireSession } from '@/lib/session';

type Result = { error?: string };

/** By its number, not by its key: the key of a session never reaches the page (ADR-0071). */
export async function endSession(sessionId: string): Promise<Result> {
  const { user } = await requireSession();
  const r = await authPool.query('DELETE FROM auth.session WHERE id = $1 AND "userId" = $2', [
    z.uuid().parse(sessionId),
    user.id,
  ]);
  if (r.rowCount) await recordSignInEvent(authPool, await headers(), user.id, 'session_ended');
  return {};
}

export async function endOtherSessions(): Promise<Result> {
  const { user, session } = await requireSession();
  await authPool.query('DELETE FROM auth.session WHERE "userId" = $1 AND id <> $2', [
    user.id,
    session.id,
  ]);
  await recordSignInEvent(authPool, await headers(), user.id, 'sessions_ended');
  return {};
}

const Start = z.object({
  password: z.string().min(1, 'Въведете паролата си.').max(128),
  code: z.string().trim().min(6, 'Въведете код от стария телефон или резервен код.').max(20),
});

export async function beginNewPhone(
  input: z.input<typeof Start>,
): Promise<NewPhone | { error: string }> {
  const { user } = await requireSession();
  const p = Start.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  return startNewPhone(user, p.data.password, p.data.code);
}

export async function confirmNewPhone(code: string): Promise<Result> {
  const session = await requireSession();
  const p = z.string().max(20).safeParse(code);
  const error = p.success
    ? await finishNewPhone(session, p.data.replace(/\s/g, ''))
    : 'Грешен код.';
  return error ? { error } : {};
}
