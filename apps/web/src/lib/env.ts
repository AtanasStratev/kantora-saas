import 'server-only';
import { z } from 'zod';
import { isHttps, isPrivateDatabaseUrl, isPrivateMailUrl } from './connection-urls';

/** The development keys published in .env.example (ADR-0024): refused in production. */
const DEV_FIELD_KEYS = [
  'ZdHdFqnRKL9t9hVZ2VvwlJFApDSDj+AjHfJnGroZsc4=',
  'RGwS2I+bvLjxzNZqnWGS8Zwjo494ooLRpYVoNN4GaR4=',
];

/** Server environment, validated at startup (Zod at every boundary). */
const Env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_DATABASE_URL: z.string().min(1),
    AUTH_DATABASE_URL: z.string().min(1),
    // The panel for subscriptions (ADR-0072). Set only for the process behind its own address:
    // without it the pages of the panel do not exist.
    PANEL_DATABASE_URL: z.string().default(''),
    BETTER_AUTH_URL: z.url(),
    // Only for the process of the panel: the address of the public site, for links in the letters
    // to people of an office. Empty: the same as BETTER_AUTH_URL.
    PUBLIC_URL: z.union([z.literal(''), z.url()]).default(''),
    BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
    // Development/e2e only: multiplies the auth rate limits so repeated test runs do not
    // lock themselves out. Production refuses to start with anything but 1.
    SMTP_URL: z.string().min(1),
    MAIL_FROM: z.string().min(3),
    AUTH_RATE_LIMIT_MULTIPLIER: z.coerce.number().int().min(1).max(100).default(1),
    // VIES REST base (ADR-0023). Development and e2e use the app's own stand-in
    // (/api/dev/vies); production refuses anything but the official https service.
    VIES_API_URL: z.url().default('https://ec.europa.eu/taxation_customs/vies/rest-api'),
    // Passwords known from leaks (ADR-0071). Development and e2e use a stand-in of the app.
    PWNED_PASSWORDS_URL: z.url().default('https://api.pwnedpasswords.com'),
    // Our own proxies in front of the server, "10.0.0.0/24,…": only from them is the address of
    // the visitor taken from X-Forwarded-For. Empty: the address of the connection.
    TRUSTED_PROXIES: z.string().default(''),
    // Field-level encryption (ADR-0024): "v1:<base64 32 bytes>,v2:…", the current version
    // and a separate index key. Checked by parseFieldKeys in lib/field-keys.ts.
    FIELD_ENCRYPTION_KEYS: z.string().min(1),
    FIELD_ENCRYPTION_CURRENT: z.string().regex(/^v[0-9]{1,4}$/),
    FIELD_INDEX_KEY: z.string().min(1),
  })
  .refine((e) => e.NODE_ENV !== 'production' || e.AUTH_RATE_LIMIT_MULTIPLIER === 1, {
    message: 'AUTH_RATE_LIMIT_MULTIPLIER must be 1 in production',
  })
  .refine(
    (e) =>
      e.NODE_ENV !== 'production' ||
      e.VIES_API_URL === 'https://ec.europa.eu/taxation_customs/vies/rest-api',
    { message: 'VIES_API_URL must be the official service in production' },
  )
  .refine(
    (e) =>
      e.NODE_ENV !== 'production' || e.PWNED_PASSWORDS_URL === 'https://api.pwnedpasswords.com',
    { message: 'PWNED_PASSWORDS_URL must be the official service in production' },
  )
  .refine(
    (e) => {
      const { protocol, hostname } = new URL(e.BETTER_AUTH_URL);
      return e.NODE_ENV !== 'production' || protocol === 'https:' || hostname === 'localhost';
    },
    { message: 'BETTER_AUTH_URL must be https in production' },
  )
  .refine((e) => e.NODE_ENV !== 'production' || e.PUBLIC_URL === '' || isHttps(e.PUBLIC_URL), {
    message: 'PUBLIC_URL must be https in production',
  })
  .refine((e) => e.NODE_ENV !== 'production' || (e.PANEL_DATABASE_URL === '') === !e.PUBLIC_URL, {
    message: 'PUBLIC_URL and PANEL_DATABASE_URL are set together in production',
  })
  .refine(
    (e) =>
      e.NODE_ENV !== 'production' ||
      [e.APP_DATABASE_URL, e.AUTH_DATABASE_URL, e.PANEL_DATABASE_URL].every(
        (u) => u === '' || isPrivateDatabaseUrl(u),
      ),
    { message: 'Database connections must use sslmode=verify-full in production' },
  )
  .refine((e) => e.NODE_ENV !== 'production' || isPrivateMailUrl(e.SMTP_URL), {
    message: 'SMTP_URL must be smtps:// in production',
  })
  .refine((e) => e.NODE_ENV !== 'production' || !e.BETTER_AUTH_SECRET.startsWith('dev_only'), {
    message: 'The development secret must not be used in production',
  })
  .refine(
    (e) =>
      e.NODE_ENV !== 'production' ||
      !DEV_FIELD_KEYS.some((k) => e.FIELD_ENCRYPTION_KEYS.includes(k) || e.FIELD_INDEX_KEY === k),
    { message: 'The development field encryption keys must not be used in production' },
  );
type Env = z.infer<typeof Env>;

/**
 * `next build` imports server modules to collect page data, but secrets are only present
 * at runtime (the hosting environment injects them). During the build phase we expose
 * inert placeholders that cannot connect anywhere; every runtime start validates for real.
 */
const BUILD_PLACEHOLDERS: Env = {
  NODE_ENV: 'production',
  APP_DATABASE_URL: 'postgres://build-placeholder.invalid/none',
  AUTH_DATABASE_URL: 'postgres://build-placeholder.invalid/none',
  PANEL_DATABASE_URL: '',
  BETTER_AUTH_URL: 'http://build-placeholder.invalid',
  PUBLIC_URL: '',
  BETTER_AUTH_SECRET: 'build-phase-placeholder-not-a-secret-0000',
  AUTH_RATE_LIMIT_MULTIPLIER: 1,
  SMTP_URL: 'smtp://build-placeholder.invalid:25',
  MAIL_FROM: 'build@placeholder.invalid',
  VIES_API_URL: 'https://ec.europa.eu/taxation_customs/vies/rest-api',
  PWNED_PASSWORDS_URL: 'https://api.pwnedpasswords.com',
  TRUSTED_PROXIES: '',
  FIELD_ENCRYPTION_KEYS: 'v1:build-placeholder',
  FIELD_ENCRYPTION_CURRENT: 'v1',
  FIELD_INDEX_KEY: 'build-placeholder',
};

export const env: Env =
  process.env.NEXT_PHASE === 'phase-production-build' ? BUILD_PLACEHOLDERS : Env.parse(process.env);
