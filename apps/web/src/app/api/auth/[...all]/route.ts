import { toNextJsHandler } from 'better-auth/next-js';
import { auth } from '@/lib/auth';

/**
 * Only what the screens use is open (ADR-0071). The library has more, for example turning the
 * second factor off with the password alone, or listing the keys of the sessions; those are
 * called by our server or not at all.
 */
const OPEN = {
  POST: [
    /^\/sign-(in|up)\/email$/,
    /^\/sign-out$/,
    /^\/(request-password-reset|reset-password|change-password)$/,
    /^\/two-factor\/(enable|verify-totp|verify-backup-code)$/,
  ],
  GET: [/^\/verify-email$/, /^\/reset-password\/[\w-]+$/],
};
const handler = toNextJsHandler(auth);

async function guarded(req: Request, method: 'GET' | 'POST'): Promise<Response> {
  const path = new URL(req.url).pathname.slice('/api/auth'.length);
  if (!OPEN[method].some((re) => re.test(path))) return new Response('Not found', { status: 404 });
  const res = await handler[method](req);
  if (!res.headers.get('content-type')?.includes('application/json')) return res;
  // The key of the session travels in an HttpOnly cookie; scripts of the page do not need it.
  const text = await res.text();
  const body: unknown = text ? JSON.parse(text) : null; // A redirect has none.
  if (body && typeof body === 'object' && 'token' in body) delete body.token;
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  return new Response(text ? JSON.stringify(body) : null, { status: res.status, headers });
}

export const GET = (req: Request) => guarded(req, 'GET');
export const POST = (req: Request) => guarded(req, 'POST');
