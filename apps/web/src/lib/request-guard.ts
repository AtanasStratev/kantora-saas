import { reportDenied, setClientIpSource } from '@kantora/db';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { subscribe } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { clientIp, parseTrustedProxies } from './client-ip';
import { log } from './server-log';

/**
 * What every request gets before the framework sees it (ADR-0071): the true address of the
 * visitor and a Content-Security-Policy with its own nonce. Not in `proxy.ts`, which copies the
 * body of every request into memory and cuts it at 10 MB (ADR-0069).
 */
export const CLIENT_IP_HEADER = 'x-kantora-client-ip';

/** Headers a proxy sets; from anyone else they are removed. */
const PROXY_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'forwarded',
];

export function contentSecurityPolicy(nonce: string, production: boolean): string {
  return [
    `default-src 'self'`,
    // The development server evaluates code to replace modules while editing.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${production ? '' : ` 'unsafe-eval'`}`,
    // Widths and heights set in attributes; a style cannot run code.
    `style-src 'self' 'unsafe-inline'`,
    // data: is the QR code drawn in the browser.
    `img-src 'self' data:`,
    `font-src 'self'`,
    `connect-src 'self'${production ? '' : ' ws://localhost:3000'}`,
    `object-src 'none'`,
    `base-uri 'none'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
  ].join('; ');
}

const g = globalThis as typeof globalThis & { __kantoraGuard?: boolean };

/** Called once when the server starts (instrumentation.ts). */
export function installRequestGuard(opts: { production: boolean; trustedProxies: string }): void {
  if (g.__kantoraGuard) return;
  g.__kantoraGuard = true;
  const proxies = parseTrustedProxies(opts.trustedProxies);
  const current = new AsyncLocalStorage<string | null>();
  setClientIpSource(() => current.getStore() ?? null);
  // A refusal of the database: a role that may not, or an attempt at someone else's data.
  reportDenied((table) => log('warn', 'access.denied', { table }));

  subscribe('http.server.request.start', (message) => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
    const peer = request.socket.remoteAddress;
    const ip = clientIp(peer, request.headers['x-forwarded-for'], proxies);
    // Without a proxy, or from someone who is not ours, these are only what the caller wrote.
    if (ip === clientIp(peer, undefined, proxies)) {
      for (const h of PROXY_HEADERS) Reflect.deleteProperty(request.headers, h);
    }
    Reflect.deleteProperty(request.headers, CLIENT_IP_HEADER);
    if (ip) request.headers[CLIENT_IP_HEADER] = ip;
    current.enterWith(ip);

    const policy = contentSecurityPolicy(randomBytes(16).toString('base64'), opts.production);
    // The framework reads the nonce from the request and puts it on its own scripts.
    delete request.headers['content-security-policy-report-only'];
    request.headers['content-security-policy'] = policy;
    response.setHeader('Content-Security-Policy', policy);
  });
}
