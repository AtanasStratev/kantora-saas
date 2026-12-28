import { createHash } from 'node:crypto';

/** Range API of Have I Been Pwned: https://haveibeenpwned.com/API/v3#PwnedPasswords */
export const PWNED_OFFICIAL_URL = 'https://api.pwnedpasswords.com';

/**
 * Is the password in a known leak? Only the first five of the 40 characters of its SHA-1 leave the
 * server; hundreds of other passwords share them, and the answer is padded. Neither the password
 * nor who is asking is sent. null = the service did not answer: registration does not stop for it.
 */
export async function breachedPassword(
  password: string,
  opts: { baseUrl: string; timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<boolean | null> {
  const sha1 = createHash('sha1').update(password).digest('hex').toUpperCase();
  try {
    const res = await (opts.fetchImpl ?? fetch)(
      `${opts.baseUrl.replace(/\/$/, '')}/range/${sha1.slice(0, 5)}`,
      {
        headers: { 'Add-Padding': 'true' },
        redirect: 'error',
        signal: AbortSignal.timeout(opts.timeoutMs ?? 3_000),
        cache: 'no-store',
      },
    );
    if (!res.ok) return null;
    const suffix = sha1.slice(5);
    // "SUFFIX:COUNT"; the padding lines have a count of 0.
    return (await res.text())
      .split('\n')
      .some((l) => l.slice(0, 35).toUpperCase() === suffix && Number(l.slice(36)) > 0);
  } catch {
    return null;
  }
}
