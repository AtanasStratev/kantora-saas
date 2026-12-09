import { z } from 'zod';

/**
 * Checking a VAT number in VIES, the European Commission's service (ADR-0023). Pure
 * parts only: the request from a number and the reading of the answer. The network call
 * is in apps/web/src/lib/vies. Source: the service's OpenAPI description
 * (swagger_publicVAT.yaml) and its check-status list, read 2026-12-10.
 */

/** Member state codes listed by VIES check-status (Greece is EL, Northern Ireland XI). */
export const VIES_COUNTRIES = [
  'AT',
  'BE',
  'BG',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'EL',
  'ES',
  'FI',
  'FR',
  'HR',
  'HU',
  'IE',
  'IT',
  'LT',
  'LU',
  'LV',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SE',
  'SI',
  'SK',
  'XI',
] as const;

export type ViesRequest = {
  countryCode: string;
  vatNumber: string;
  requesterMemberStateCode?: string;
  requesterNumber?: string;
};

/**
 * The request for a full VAT number ("DE123…"). With the company's own VAT number as
 * requester, VIES returns a consultation number (requestIdentifier).
 */
export function viesRequest(
  full: string,
  requester: string | null,
): { ok: true; request: ViesRequest } | { ok: false; error: string } {
  const v = full.replace(/\s+/g, '').toUpperCase();
  const cc = v.slice(0, 2);
  if (!(VIES_COUNTRIES as readonly string[]).includes(cc) || v.length < 4) {
    return { ok: false, error: 'Номерът не започва с код на държава членка (напр. DE, EL, XI).' };
  }
  const request: ViesRequest = { countryCode: cc, vatNumber: v.slice(2) };
  const r = requester?.replace(/\s+/g, '').toUpperCase() ?? '';
  if (r.length > 2 && (VIES_COUNTRIES as readonly string[]).includes(r.slice(0, 2))) {
    request.requesterMemberStateCode = r.slice(0, 2);
    request.requesterNumber = r.slice(2);
  }
  return { ok: true, request };
}

const Ok = z.object({
  countryCode: z.string(),
  vatNumber: z.string(),
  requestDate: z.string().optional(),
  valid: z.boolean(),
  requestIdentifier: z.string().optional(),
  name: z.string().optional(),
  address: z.string().optional(),
});
const Failed = z.object({
  actionSucceed: z.literal(false),
  errorWrappers: z
    .array(z.object({ error: z.string(), message: z.string().optional() }))
    .optional(),
});

export type ViesResult =
  | {
      status: 'valid' | 'invalid';
      name: string | null;
      address: string | null;
      requestDate: string | null;
      requestIdentifier: string | null;
    }
  | { status: 'error'; error: string };

/** Placeholder texts some member states return instead of a name or address. */
const blank = (s: string | undefined) => {
  const t = (s ?? '').trim();
  return t === '' || /^-+$/.test(t) ? null : t;
};

/** Reads the answer of POST /check-vat-number (HTTP status and parsed JSON body). */
export function readViesAnswer(httpStatus: number, body: unknown): ViesResult {
  const ok = Ok.safeParse(body);
  if (httpStatus === 200 && ok.success) {
    return {
      status: ok.data.valid ? 'valid' : 'invalid',
      name: blank(ok.data.name),
      address: blank(ok.data.address),
      requestDate: ok.data.requestDate ?? null,
      requestIdentifier: blank(ok.data.requestIdentifier),
    };
  }
  const failed = Failed.safeParse(body);
  const code = failed.success ? failed.data.errorWrappers?.[0]?.error : undefined;
  return {
    status: 'error',
    error: code
      ? `VIES не отговори за номера (${code}). Опитайте по-късно.`
      : `VIES не отговори (HTTP ${httpStatus}). Опитайте по-късно.`,
  };
}
