/** Rules for the addresses the server connects to (ADR-0073). Pure, for env.ts and its tests. */

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

export function isHttps(url: string): boolean {
  return new URL(url).protocol === 'https:';
}

/** Encrypted and with the name in the certificate checked, or not leaving this computer. */
export function isPrivateDatabaseUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return LOOPBACK.includes(u.hostname) || u.searchParams.get('sslmode') === 'verify-full';
}

/**
 * Encrypted from the first byte (`smtps://`). A name without a dot is a container on the private
 * network of the same server: the mailbox of the trial server, which sends nothing out.
 */
export function isPrivateMailUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  if (u.protocol === 'smtps:') return true;
  return u.protocol === 'smtp:' && (LOOPBACK.includes(u.hostname) || /^[a-z]+$/.test(u.hostname));
}

/** The same path and query, at the address of the public site. */
export function atPublicSite(url: string, publicUrl: string): string {
  const u = new URL(url);
  return new URL(`${u.pathname}${u.search}`, publicUrl).toString();
}
