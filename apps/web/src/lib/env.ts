import 'server-only';
import { z } from 'zod';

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
    BETTER_AUTH_URL: z.url(),
    BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
    // Development/e2e only: multiplies the auth rate limits so repeated test runs do not
    // lock themselves out. Production refuses to start with anything but 1.
    SMTP_URL: z.string().min(1),
    MAIL_FROM: z.string().min(3),
    AUTH_RATE_LIMIT_MULTIPLIER: z.coerce.number().int().min(1).max(100).default(1),
    // VIES REST base (ADR-0023). Development and e2e use the app's own stand-in
    // (/api/dev/vies); production refuses anything but the official https service.
    VIES_API_URL: z.url().default('https://ec.europa.eu/taxation_customs/vies/rest-api'),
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
  BETTER_AUTH_URL: 'http://build-placeholder.invalid',
  BETTER_AUTH_SECRET: 'build-phase-placeholder-not-a-secret-0000',
  AUTH_RATE_LIMIT_MULTIPLIER: 1,
  SMTP_URL: 'smtp://build-placeholder.invalid:25',
  MAIL_FROM: 'build@placeholder.invalid',
  VIES_API_URL: 'https://ec.europa.eu/taxation_customs/vies/rest-api',
  FIELD_ENCRYPTION_KEYS: 'v1:build-placeholder',
  FIELD_ENCRYPTION_CURRENT: 'v1',
  FIELD_INDEX_KEY: 'build-placeholder',
};

export const env: Env =
  process.env.NEXT_PHASE === 'phase-production-build' ? BUILD_PLACEHOLDERS : Env.parse(process.env);
