import type { Instrumentation } from 'next';

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { installServerLog } = await import('./lib/server-log');
  installServerLog({ production: process.env.NODE_ENV === 'production' });
}

/** Every error of a page, an action or a route, with its request (ADR-0069). */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { logError } = await import('./lib/server-log');
  const id = request.headers['x-request-id'];
  logError('request.error', err, {
    ...(typeof id === 'string' ? { requestId: id } : {}),
    method: request.method,
    route: context.routePath,
    kind: context.routeType,
  });
};
