import 'server-only';
import { APIError } from 'better-auth/api';
import { headers } from 'next/headers';
import { clearAttempts, takeAttempt } from './attempts';
import { auth, authPool } from './auth';
import { recordSignInEvent } from './auth-events';

/**
 * The password once more, before the full data leaves, the office is deleted or the protection of
 * the account is changed: an open session alone is not enough. Five wrong tries lock it for the
 * person for 15 minutes, counted in the database for every process together (ADR-0071).
 */
const MAX_WRONG = 5;
const WINDOW_SECONDS = 15 * 60;

export async function confirmPassword(userId: string, password: string): Promise<string | null> {
  const key = ['confirm', userId];
  if ((await takeAttempt(authPool, key, WINDOW_SECONDS)) > MAX_WRONG) {
    return 'Твърде много грешни опити. Опитайте след 15 минути.';
  }
  const h = await headers();
  try {
    await auth.api.verifyPassword({ body: { password }, headers: h });
  } catch (err) {
    if (!(err instanceof APIError)) throw err;
    await recordSignInEvent(authPool, h, userId, 'password_wrong');
    return 'Паролата не е вярна.';
  }
  await clearAttempts(authPool, key);
  return null;
}
