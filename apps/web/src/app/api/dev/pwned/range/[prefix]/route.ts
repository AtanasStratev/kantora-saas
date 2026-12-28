import { createHash } from 'node:crypto';
import { env } from '@/lib/env';

/** Development and e2e stand-in for the list of leaked passwords (ADR-0071): it knows one. */
const LEAKED = 'tri-sini-chasha-9471';

export async function GET(_req: Request, { params }: { params: Promise<{ prefix: string }> }) {
  if (env.NODE_ENV === 'production') return new Response('Not found', { status: 404 });
  const { prefix } = await params;
  const sha1 = createHash('sha1').update(LEAKED).digest('hex').toUpperCase();
  const lines = [`${'0'.repeat(35)}:0`];
  if (sha1.startsWith(prefix.toUpperCase())) lines.push(`${sha1.slice(5)}:42`);
  return new Response(lines.join('\r\n'), { headers: { 'Content-Type': 'text/plain' } });
}
