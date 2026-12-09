import { env } from '@/lib/env';

/**
 * Development and e2e stand-in for VIES (ADR-0023), so tests never call the European
 * Commission. Not available in production. Answers by the last digit of the number:
 *   1 → valid (with a name and a consultation number), 2 → invalid,
 *   9 → the member state's service is unavailable (MS_UNAVAILABLE), else → invalid.
 */
export async function POST(req: Request) {
  if (env.NODE_ENV === 'production') return new Response('Not found', { status: 404 });
  let body: { countryCode?: unknown; vatNumber?: unknown; requesterNumber?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json(
      { actionSucceed: false, errorWrappers: [{ error: 'INVALID_INPUT' }] },
      { status: 400 },
    );
  }
  const cc = String(body.countryCode ?? '');
  const n = String(body.vatNumber ?? '');
  if (n.endsWith('9')) {
    return Response.json(
      { actionSucceed: false, errorWrappers: [{ error: 'MS_UNAVAILABLE' }] },
      { status: 500 },
    );
  }
  const valid = n.endsWith('1');
  return Response.json({
    countryCode: cc,
    vatNumber: n,
    requestDate: new Date().toISOString(),
    valid,
    requestIdentifier: valid && body.requesterNumber ? `TEST${n}` : '',
    name: valid ? 'ТЕСТОВ КОНТРАГЕНТ (заместител на VIES)' : '---',
    address: valid ? 'Тестов адрес 1' : '---',
  });
}
