import { describeError, redactText, safePath, type LogFields } from '@kantora/domain';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { subscribe } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * The server log (ADR-0069): one JSON line per event, without personal or accounting data.
 * The framework bundles this file more than once, so what is shared is kept on globalThis.
 */
type Level = 'info' | 'warn' | 'error';
type Shared = {
  request: AsyncLocalStorage<string>;
  /** Errors already written with their request; the framework prints them a second time. */
  written: WeakSet<object>;
  installed: boolean;
};
const g = globalThis as typeof globalThis & { __kantoraLog?: Shared };
const shared: Shared = (g.__kantoraLog ??= {
  request: new AsyncLocalStorage<string>(),
  written: new WeakSet<object>(),
  installed: false,
});

export const REQUEST_ID_HEADER = 'x-request-id';

export function log(level: Level, event: string, fields: LogFields = {}): void {
  const requestId = shared.request.getStore();
  const line = JSON.stringify({
    at: new Date().toISOString(),
    level,
    event,
    ...(requestId ? { requestId } : {}),
    ...fields,
  });
  (level === 'error' ? process.stderr : process.stdout).write(`${line}\n`);
}

export function logError(event: string, err: unknown, fields: LogFields = {}): void {
  if (typeof err === 'object' && err !== null) shared.written.add(err);
  log('error', event, { ...describeError(err), ...fields });
}

/** Called once when the server starts (instrumentation.ts). */
export function installServerLog({ production }: { production: boolean }): void {
  if (shared.installed) return;
  shared.installed = true;

  // Before the framework sees the request: its own number, never one sent by the caller.
  subscribe('http.server.request.start', (message) => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
    const id = randomUUID();
    request.headers[REQUEST_ID_HEADER] = id;
    response.setHeader(REQUEST_ID_HEADER, id);
    shared.request.enterWith(id);
    if (!production) return;
    if (request.url?.startsWith('/_next/')) return;
    const path = safePath(request.url ?? '');
    const started = performance.now();
    response.once('close', () => {
      // The health address is asked every few seconds: only its failures are of interest.
      if (path.startsWith('/health') && response.statusCode < 400) return;
      log('info', 'request', {
        requestId: id,
        method: request.method ?? '',
        path,
        status: response.statusCode,
        ms: Math.round(performance.now() - started),
        ...(response.writableFinished ? {} : { aborted: true }),
      });
    });
  });

  // During development the full text stays in the terminal: the data there is invented.
  if (!production) return;
  for (const [method, level] of [
    ['error', 'error'],
    ['warn', 'warn'],
    ['log', 'info'],
    ['info', 'info'],
    ['debug', 'info'],
    ['trace', 'info'],
  ] as const) {
    console[method] = (...args: unknown[]) => {
      const err = args.find((a) => typeof a === 'object' && a !== null && 'stack' in a);
      // An error with a digest is also given to onRequestError, a moment later and with its
      // route. This line is written only if that did not happen.
      if (typeof err === 'object' && err !== null && 'digest' in err) {
        setImmediate(() => {
          if (!shared.written.has(err)) logError('console', err);
        });
        return;
      }
      if (err && shared.written.has(err)) return;
      const text = typeof args[0] === 'string' ? redactText(args[0]) : '';
      if (!err && !text) return;
      log(level, 'console', { ...(text ? { text } : {}), ...(err ? describeError(err) : {}) });
    };
  }
}
