/**
 * Names and attributes of the cookies (ASVS 3.3). In production every name starts with `__Host-`:
 * the browser then takes the cookie only over HTTPS and never from another subdomain. Development
 * is without HTTPS, where such a name is refused.
 */
const PRODUCTION = process.env.NODE_ENV === 'production';
export const COOKIE_PREFIX = PRODUCTION ? '__Host-kantora' : 'kantora';
const YEAR = 60 * 60 * 24 * 365;

export const cookieName = (name: string): string => `${COOKIE_PREFIX}-${name}`;

export const OFFICE_COOKIE = cookieName('office');
export const COMPANY_COOKIE = cookieName('company');
export const PERIOD_COOKIE = cookieName('period');

export const COOKIE = {
  path: '/',
  sameSite: 'lax',
  httpOnly: true,
  secure: PRODUCTION,
  maxAge: YEAR,
} as const;

/** Removing needs the same attributes: the browser ignores a `__Host-` cookie without `secure`. */
export const COOKIE_GONE = { ...COOKIE, maxAge: 0 } as const;
