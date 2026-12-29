import 'server-only';
import { hash, verify } from '@node-rs/argon2';
import { betterAuth } from 'better-auth';
import { nextCookies } from 'better-auth/next-js';
import { twoFactor } from 'better-auth/plugins';
import { panel } from '@kantora/db';
import { Pool } from 'pg';
import { authHooks } from './auth-events';
import { COOKIE_PREFIX } from './cookies';
import { panelPool } from './db';
import { env } from './env';
import { atPublicSite } from './connection-urls';
import { sendMail, templates } from './mail';
import { CLIENT_IP_HEADER } from './request-guard';
import { logError } from './server-log';

/**
 * Authentication (ADR-0005). Better Auth owns only the `auth` schema and connects with
 * its own login role (kantora_auth), which has no rights on business data in `app`.
 */
export const authPool = new Pool({
  connectionString: env.AUTH_DATABASE_URL,
  options: '-c search_path=auth',
  max: 5,
});
authPool.on('error', (err) => logError('db.connection', err, { pool: 'auth', requestId: null }));

// Argon2id (OWASP recommended parameters: m=19 MiB, t=2, p=1).
const ARGON2 = {
  algorithm: 2 /* Argon2id */,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

// Production limits; multiplied only in development/e2e (env.ts forbids it in production).
const RL = env.AUTH_RATE_LIMIT_MULTIPLIER;

/** A letter sent from the panel to someone of an office leads to the public site, not to the panel. */
async function linkFor(userId: string, url: string): Promise<string> {
  if (!panelPool || !env.PUBLIC_URL) return url;
  return (await panel(panelPool, userId).isOperator()) ? url : atPublicSite(url, env.PUBLIC_URL);
}

export const auth = betterAuth({
  appName: 'Кантора',
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: authPool,
  advanced: {
    database: { generateId: 'uuid' },
    // The names begin with `__Host-` in production (lib/cookies.ts); the option of the library
    // would put the weaker `__Secure-` in front.
    useSecureCookies: false,
    cookiePrefix: COOKIE_PREFIX,
    defaultCookieAttributes: { secure: env.NODE_ENV === 'production' },
    // Set by our server for every request, never by the caller (request-guard.ts).
    ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 12,
    maxPasswordLength: 128,
    // No sign-in until the e-mail is confirmed: invitations rely on e-mail ownership.
    requireEmailVerification: true,
    sendResetPassword: async ({ user, url }) => {
      const protectedByCode = 'twoFactorEnabled' in user && user.twoFactorEnabled === true;
      await sendMail({
        to: user.email,
        ...templates.resetPassword(user.name, await linkFor(user.id, url), protectedByCode),
      });
    },
    resetPasswordTokenExpiresIn: 60 * 60,
    revokeSessionsOnPasswordReset: true,
    password: {
      hash: (password) => hash(password, ARGON2),
      verify: ({ hash: stored, password }) => verify(stored, password),
    },
  },
  emailVerification: {
    sendVerificationEmail: async ({ user, url }) => {
      await sendMail({ to: user.email, ...templates.verifyEmail(user.name, url) });
    },
    sendOnSignUp: true,
    sendOnSignIn: true, // re-sends the link when an unverified user tries to sign in
    autoSignInAfterVerification: true,
    expiresIn: 60 * 60 * 24,
  },
  // The link for a new password works once and only its hash is stored.
  verification: { storeIdentifier: 'hashed' },
  session: {
    expiresIn: 60 * 60 * 12, // 12 h without work; at most 24 h in all (a trigger on auth.session)
    updateAge: 60 * 15,
  },
  rateLimit: {
    enabled: true,
    storage: 'database',
    window: 60,
    max: 100 * RL,
    customRules: {
      // Per address: a whole office is behind one. Per account the limit is five wrong passwords
      // (auth-events.ts) and ten wrong codes (the library) in 15 minutes.
      '/sign-in/email': { window: 60, max: 30 * RL },
      '/sign-up/email': { window: 60, max: 10 * RL },
      '/two-factor/*': { window: 60, max: 30 * RL },
      '/change-password': { window: 60, max: 10 * RL },
      '/request-password-reset': { window: 60, max: 10 * RL },
      '/send-verification-email': { window: 60, max: 10 * RL },
    },
  },
  hooks: authHooks(authPool),
  databaseHooks: {
    session: {
      create: {
        // The library keeps only the network of an IPv6 address; people need the address itself.
        before: async (session, ctx) => ({
          data: { ...session, ipAddress: ctx?.headers?.get(CLIENT_IP_HEADER) ?? null },
        }),
      },
    },
  },
  plugins: [twoFactor({ issuer: 'Кантора' }), nextCookies()],
});

export type Session = typeof auth.$Infer.Session;
