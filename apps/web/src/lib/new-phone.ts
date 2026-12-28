import 'server-only';
import { APIError } from 'better-auth/api';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import { headers } from 'next/headers';
import { clearAttempts, takeAttempt } from './attempts';
import { auth, authPool, type Session } from './auth';
import { notifySecurityChange, recordSignInEvent } from './auth-events';
import { confirmPassword } from './confirm-password';
import { newBackupCodes, randomText, totpUri, verifyTotp } from './totp';

/**
 * Moving the codes to a new phone (ADR-0071). It asks for the password and for a code of the old
 * phone or a backup code. The old codes stay in force until the new phone has given a right one,
 * so closing the page half-way locks nobody out.
 */
const MAX_CODES = 5;
const WINDOW_SECONDS = 15 * 60;
const TOO_MANY = 'Твърде много грешни кодове. Опитайте след 15 минути.';

export type NewPhone = { uri: string; backupCodes: string[] };

export async function startNewPhone(
  user: Session['user'],
  password: string,
  code: string,
): Promise<NewPhone | { error: string }> {
  const refused = await confirmPassword(user.id, password);
  if (refused) return { error: refused };
  const key = ['old-code', user.id];
  if ((await takeAttempt(authPool, key, WINDOW_SECONDS)) > MAX_CODES) return { error: TOO_MANY };
  const h = await headers();
  try {
    if (/^\d{6}$/.test(code)) await auth.api.verifyTOTP({ body: { code }, headers: h });
    else await auth.api.verifyBackupCode({ body: { code, disableSession: true }, headers: h });
  } catch (err) {
    if (!(err instanceof APIError)) throw err;
    return {
      error:
        err.body?.code === 'CODE_ALREADY_USED'
          ? 'Този код вече е използван. Изчакайте следващия в приложението.'
          : 'Кодът не е верен. Въведете кода от стария телефон или резервен код.',
    };
  }
  await clearAttempts(authPool, key);
  const secret = randomText(32);
  const backupCodes = newBackupCodes();
  const { secretConfig } = await auth.$context;
  await authPool.query(
    `INSERT INTO auth.pending_two_factor (user_id, secret, backup_codes, expires_at)
     VALUES ($1, $2, $3, now() + interval '15 minutes')
     ON CONFLICT (user_id) DO UPDATE SET secret = excluded.secret,
       backup_codes = excluded.backup_codes, expires_at = excluded.expires_at`,
    [
      user.id,
      await symmetricEncrypt({ key: secretConfig, data: secret }),
      await symmetricEncrypt({ key: secretConfig, data: JSON.stringify(backupCodes) }),
    ],
  );
  return { uri: totpUri(secret, 'Кантора', user.email), backupCodes };
}

export async function finishNewPhone(session: Session, code: string): Promise<string | null> {
  const { user } = session;
  const key = ['new-code', user.id];
  if ((await takeAttempt(authPool, key, WINDOW_SECONDS)) > MAX_CODES) return TOO_MANY;
  const { rows } = await authPool.query<{ secret: string }>(
    'SELECT secret FROM auth.pending_two_factor WHERE user_id = $1 AND expires_at > now()',
    [user.id],
  );
  const pending = rows[0];
  if (!pending) return 'Времето изтече. Започнете отначало.';
  const { secretConfig } = await auth.$context;
  const secret = await symmetricDecrypt({ key: secretConfig, data: pending.secret });
  if (!verifyTotp(secret, code)) return 'Кодът не е верен. Въведете новия код от приложението.';

  const client = await authPool.connect();
  try {
    await client.query('BEGIN');
    const used = await client.query<{ secret: string; backup_codes: string }>(
      'DELETE FROM auth.pending_two_factor WHERE user_id = $1 AND secret = $2 RETURNING secret, backup_codes',
      [user.id, pending.secret],
    );
    const row = used.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return 'Започнато е ново преместване. Започнете отначало.';
    }
    await client.query(
      `UPDATE auth."twoFactor" SET secret = $2, "backupCodes" = $3,
         "failedVerificationCount" = 0, "lockedUntil" = NULL WHERE "userId" = $1`,
      [user.id, row.secret, row.backup_codes],
    );
    // Whoever has the old phone may have a session open too.
    await client.query('DELETE FROM auth.session WHERE "userId" = $1 AND id <> $2', [
      user.id,
      session.session.id,
    ]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
  // The code just used does not open a new session as well.
  await takeAttempt(authPool, ['code', user.id, code], 120);
  await clearAttempts(authPool, key);
  await recordSignInEvent(authPool, await headers(), user.id, 'two_factor_replaced');
  await notifySecurityChange(user, 'Кодовете за вход са преместени на нов телефон.');
  return null;
}
