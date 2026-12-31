import 'server-only';
import {
  deviceLabel,
  guessablePassword,
  type SignInEvent,
  type SignInMethod,
} from '@kantora/domain';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import type { Pool } from 'pg';
import { clearAttempts, takeAttempt } from './attempts';
import { breachedPassword } from './breached-password';
import { ipGroup } from './client-ip';
import { env } from './env';
import { sendMail, templates } from './mail';
import { CLIENT_IP_HEADER } from './request-guard';
import { log, logError } from './server-log';

/**
 * What Better Auth does not do by itself (ADR-0071): every sign-in and every failure is recorded,
 * wrong passwords are counted per account and address, a code works once, and a new password is
 * neither guessable nor known from a leak.
 */
type Ctx = Parameters<typeof getSessionFromCtx>[0];
const RL = env.AUTH_RATE_LIMIT_MULTIPLIER;

/** Five wrong passwords for one account from one address, then a pause of 15 minutes. */
const WRONG = { max: 5 * RL, seconds: 15 * 60 };
/** Mails one address may be sent in an hour. */
const MAILS = { max: 5 * RL, seconds: 60 * 60 };
/** A code is right for 90 seconds (a step to each side): in that time it works once. */
const CODE_SECONDS = 120;

/** What the hook before a request found out and the one after it needs. */
const found = new WeakMap<
  Headers,
  { user?: { id: string; name: string; email: string }; signedIn?: boolean }
>();

export async function recordSignInEvent(
  pool: Pool,
  headers: Headers | undefined,
  userId: string,
  kind: SignInEvent,
  method: SignInMethod | null = null,
): Promise<void> {
  await pool.query(
    'INSERT INTO auth.event (user_id, kind, method, ip, device) VALUES ($1, $2, $3, $4, $5)',
    [
      userId,
      kind,
      method,
      headers?.get(CLIENT_IP_HEADER) ?? null,
      deviceLabel(headers?.get('user-agent')),
    ],
  );
}

/** Tells the person that the protection of their account was changed; a failure is only logged. */
export async function notifySecurityChange(
  user: { name: string; email: string },
  what: string,
): Promise<void> {
  try {
    await sendMail({ to: user.email, ...templates.securityChange(user.name, what) });
  } catch (err) {
    logError('mail.failed', err);
  }
}

const text = (body: unknown, key: string): string => {
  const v = (body as Record<string, unknown> | null | undefined)?.[key];
  return typeof v === 'string' ? v : '';
};
const emailOf = (body: unknown) => text(body, 'email').trim().toLowerCase();
const refuse = (status: 'BAD_REQUEST' | 'UNAUTHORIZED' | 'TOO_MANY_REQUESTS', code: string) => {
  // The watch of the server counts these (ADR-0077). Whose they are is in auth.event.
  if (status === 'TOO_MANY_REQUESTS') log('warn', 'sign-in.stopped', { code });
  return new APIError(status, { code, message: code });
};

/** The person behind a code: signed in, or between the password and the code. */
async function codeUser(ctx: Ctx): Promise<{ id: string; signedIn: boolean } | null> {
  const session = await getSessionFromCtx(ctx);
  if (session) return { id: session.user.id, signedIn: true };
  const cookie = await ctx.getSignedCookie(
    ctx.context.createAuthCookie('two_factor').name,
    ctx.context.secret,
  );
  if (!cookie) return null;
  const pending = await ctx.context.internalAdapter.findVerificationValue(cookie);
  return pending ? { id: pending.value, signedIn: false } : null;
}

export async function checkNewPassword(password: string, about: readonly string[]): Promise<void> {
  if (password.length < 12) return; // The library says it in its own words.
  if (guessablePassword(password, about)) throw refuse('BAD_REQUEST', 'PASSWORD_GUESSABLE');
  const breached = await breachedPassword(password, { baseUrl: env.PWNED_PASSWORDS_URL });
  if (breached) throw refuse('BAD_REQUEST', 'PASSWORD_COMPROMISED');
  if (breached === null) log('warn', 'password.breach-check.unavailable');
}

export const authHooks = (pool: Pool) => {
  const wrongKey = (ctx: Ctx, email: string) => [
    'password',
    email,
    ipGroup(ctx.headers?.get(CLIENT_IP_HEADER) ?? ''),
  ];
  const userByEmail = async (ctx: Ctx, email: string) =>
    (await ctx.context.internalAdapter.findUserByEmail(email))?.user ?? null;
  const event = (ctx: Ctx, userId: string, kind: SignInEvent, method?: SignInMethod) =>
    recordSignInEvent(pool, ctx.headers, userId, kind, method);

  const before = createAuthMiddleware(async (ctx) => {
    switch (ctx.path) {
      case '/sign-in/email': {
        const email = emailOf(ctx.body);
        const n = await takeAttempt(pool, wrongKey(ctx, email), WRONG.seconds);
        if (n > WRONG.max) {
          if (n === WRONG.max + 1) {
            const user = await userByEmail(ctx, email);
            if (user) await event(ctx, user.id, 'too_many');
          }
          throw refuse('TOO_MANY_REQUESTS', 'TOO_MANY_WRONG_PASSWORDS');
        }
        return;
      }
      case '/sign-out': {
        const session = await getSessionFromCtx(ctx);
        if (session) await event(ctx, session.user.id, 'sign_out');
        return;
      }
      case '/sign-up/email':
        await checkNewPassword(text(ctx.body, 'password'), [
          text(ctx.body, 'name'),
          emailOf(ctx.body),
        ]);
        return;
      case '/change-password': {
        const session = await getSessionFromCtx(ctx);
        if (!session) return;
        const { user } = session;
        const n = await takeAttempt(pool, ['confirm', user.id], WRONG.seconds);
        if (n > WRONG.max) throw refuse('TOO_MANY_REQUESTS', 'TOO_MANY_WRONG_PASSWORDS');
        await checkNewPassword(text(ctx.body, 'newPassword'), [user.name, user.email]);
        return;
      }
      case '/reset-password': {
        const token = text(ctx.body, 'token');
        const row = await ctx.context.internalAdapter.findVerificationValue(
          `reset-password:${token}`,
        );
        const user = row ? await ctx.context.internalAdapter.findUserById(row.value) : null;
        await checkNewPassword(text(ctx.body, 'newPassword'), user ? [user.name, user.email] : []);
        // Afterwards the link is used up and no longer says whose it was.
        if (user && ctx.headers) found.set(ctx.headers, { user });
        return;
      }
      case '/request-password-reset':
      case '/send-verification-email': {
        const n = await takeAttempt(pool, ['mail', emailOf(ctx.body)], MAILS.seconds);
        if (n > MAILS.max) throw refuse('TOO_MANY_REQUESTS', 'TOO_MANY_MAILS');
        return;
      }
      case '/two-factor/verify-totp':
      case '/two-factor/verify-backup-code': {
        // The library would remember the device for 30 days without a code: not offered here.
        if ((ctx.body as { trustDevice?: unknown } | undefined)?.trustDevice) {
          throw refuse('BAD_REQUEST', 'TRUST_DEVICE_NOT_ALLOWED');
        }
        if (ctx.path !== '/two-factor/verify-totp') return;
        const user = await codeUser(ctx);
        if (user?.signedIn && ctx.headers) found.set(ctx.headers, { signedIn: true });
        const code = text(ctx.body, 'code');
        if (user && (await takeAttempt(pool, ['code', user.id, code], CODE_SECONDS)) > 1) {
          throw refuse('UNAUTHORIZED', 'CODE_ALREADY_USED');
        }
        return;
      }
      default:
        return;
    }
  });

  const after = createAuthMiddleware(async (ctx) => {
    const { returned, newSession } = ctx.context;
    const error = returned instanceof APIError ? returned : null;
    switch (ctx.path) {
      case '/sign-in/email': {
        const email = emailOf(ctx.body);
        if (newSession) {
          await clearAttempts(pool, wrongKey(ctx, email));
          await event(
            ctx,
            newSession.user.id,
            newSession.user.twoFactorEnabled ? 'password_ok' : 'sign_in',
          );
        } else if (error?.body?.code === 'INVALID_EMAIL_OR_PASSWORD') {
          const user = await userByEmail(ctx, email);
          if (user) await event(ctx, user.id, 'password_wrong');
          // Someone without an account: the fact only, not what was typed.
          else log('warn', 'sign-in.unknown');
        }
        return;
      }
      case '/verify-email':
        if (newSession) await event(ctx, newSession.user.id, 'sign_in', 'email_link');
        return;
      case '/two-factor/verify-totp':
      case '/two-factor/verify-backup-code': {
        const method = ctx.path === '/two-factor/verify-totp' ? 'totp' : 'backup_code';
        if (error) {
          const user = await codeUser(ctx);
          if (user) {
            const locked = error.status === 'TOO_MANY_REQUESTS';
            if (locked) log('warn', 'sign-in.stopped', { code: 'TOO_MANY_CODES' });
            await event(ctx, user.id, locked ? 'too_many' : 'code_wrong', method);
          }
          return;
        }
        // Without a new session it is the check before a new phone (new-phone.ts).
        if (!newSession) return;
        const { user } = newSession;
        const enrolled = ctx.headers && found.get(ctx.headers)?.signedIn;
        await event(ctx, user.id, enrolled ? 'two_factor_enabled' : 'sign_in', method);
        return;
      }
      case '/change-password': {
        const session = await getSessionFromCtx(ctx);
        const user = newSession?.user ?? session?.user;
        if (!user) return;
        if (error) {
          if (error.body?.code === 'INVALID_PASSWORD') await event(ctx, user.id, 'password_wrong');
          return;
        }
        await clearAttempts(pool, ['confirm', user.id]);
        await event(ctx, user.id, 'password_changed');
        await notifySecurityChange(user, 'Паролата ви беше сменена.');
        return;
      }
      case '/reset-password': {
        const user = ctx.headers && found.get(ctx.headers)?.user;
        if (error || !user) return;
        await event(ctx, user.id, 'password_reset');
        await notifySecurityChange(user, 'Паролата ви беше сменена през връзка от имейл.');
        return;
      }
      default:
        return;
    }
  });
  return { before, after };
};
