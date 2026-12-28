'use server';
import { withUser } from '@kantora/db';
import { cookies } from 'next/headers';
import { DatabaseError } from 'pg';
import { COMPANY_COOKIE, COOKIE, COOKIE_GONE, OFFICE_COOKIE, PERIOD_COOKIE } from '@/lib/cookies';
import { appPool } from '@/lib/db';
import { requireSession } from '@/lib/session';

export async function acceptInvite(token: string): Promise<{ error?: string }> {
  const session = await requireSession();
  try {
    const officeId = await withUser(appPool, session.user.id, async (c) => {
      const r = await c.query<{ office: string }>('SELECT app.accept_invitation($1) AS office', [
        token,
      ]);
      return r.rows[0]?.office;
    });
    if (officeId) {
      const jar = await cookies();
      jar.set(OFFICE_COOKIE, officeId, COOKIE);
      jar.set(COMPANY_COOKIE, '', COOKIE_GONE);
      jar.set(PERIOD_COOKIE, '', COOKIE_GONE);
    }
    return {};
  } catch (err) {
    if (err instanceof DatabaseError && (err.code === '42501' || err.code === '22023')) {
      return { error: err.message };
    }
    throw err;
  }
}
