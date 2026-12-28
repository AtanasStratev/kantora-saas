import 'server-only';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { auth, type Session } from './auth';

/**
 * The session, read once for one page: the two layouts and the page all ask for it (ADR-0070).
 * `cache` lives as long as the rendering of one request, never longer.
 */
export const currentSession = cache(async (): Promise<Session | null> =>
  auth.api.getSession({ headers: await headers() }),
);

/**
 * Returns the session or redirects to /login. Unless `allowWithout2fa` is set, also
 * redirects users who have not finished TOTP setup: 2FA is mandatory (ADR-0005), so no
 * data is reachable before it is enabled.
 */
export async function requireSession(opts: { allowWithout2fa?: boolean } = {}): Promise<Session> {
  const session = await currentSession();
  if (!session) {
    redirect('/login');
  }
  if (!opts.allowWithout2fa && !session.user.twoFactorEnabled) {
    redirect('/2fa/setup');
  }
  return session;
}
