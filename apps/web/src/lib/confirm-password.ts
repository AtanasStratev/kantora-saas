import 'server-only';
import { APIError } from 'better-auth/api';
import { headers } from 'next/headers';
import { auth } from './auth';

/**
 * The password once more, before the full data leaves or the office is deleted: an open
 * session alone is not enough. Five wrong tries lock it for the person for 15 minutes. The
 * count is in the memory of this process: more than one server process needs a shared one.
 */
const MAX_WRONG = 5;
const WINDOW_MS = 15 * 60 * 1000;
const wrong = new Map<string, { count: number; until: number }>();

export async function confirmPassword(userId: string, password: string): Promise<string | null> {
  const now = Date.now();
  for (const [k, v] of wrong) if (v.until <= now) wrong.delete(k);
  const w = wrong.get(userId);
  if (w && w.count >= MAX_WRONG) return 'Твърде много грешни опити. Опитайте след 15 минути.';
  // Counted before the check, so that parallel tries are counted too.
  wrong.set(userId, { count: (w?.count ?? 0) + 1, until: now + WINDOW_MS });
  try {
    await auth.api.verifyPassword({ body: { password }, headers: await headers() });
  } catch (err) {
    if (err instanceof APIError) return 'Паролата не е вярна.';
    throw err;
  }
  wrong.delete(userId);
  return null;
}
