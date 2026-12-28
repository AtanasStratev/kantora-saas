import { readViesAnswer, viesRequest, type ViesResult } from '@kantora/domain';

/** The official REST base (confirmed by GET …/check-status, 2026-12-10; ADR-0023). */
export const VIES_OFFICIAL_URL = 'https://ec.europa.eu/taxation_customs/vies/rest-api';

/**
 * One VIES check. Sends only the VAT number checked and the company's own VAT number as
 * requester; never user data. A slow or failing service gives an error result, not a
 * thrown error. `fetchImpl` and `baseUrl` are for tests.
 */
export async function checkVatNumber(
  full: string,
  requester: string | null,
  opts: { baseUrl: string; timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<ViesResult> {
  const r = viesRequest(full, requester);
  if (!r.ok) return { status: 'error', error: r.error };
  const f = opts.fetchImpl ?? fetch;
  try {
    const res = await f(`${opts.baseUrl.replace(/\/$/, '')}/check-vat-number`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(r.request),
      redirect: 'error',
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      cache: 'no-store',
    });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return readViesAnswer(res.status, body);
  } catch (e) {
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    return {
      status: 'error',
      error: timeout
        ? 'VIES не отговори навреме. Опитайте по-късно.'
        : 'Няма връзка с VIES. Опитайте по-късно.',
    };
  }
}
