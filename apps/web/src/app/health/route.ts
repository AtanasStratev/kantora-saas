import { checkHealth } from '@/lib/health';

/** Does the service work, with its database (ADR-0069)? Public, so it says only yes or no. */
export const dynamic = 'force-dynamic';

export async function GET() {
  const ok = await checkHealth();
  return Response.json(
    { status: ok ? 'ok' : 'unavailable' },
    { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
}
