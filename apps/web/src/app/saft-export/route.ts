import {
  can,
  isIsoDate,
  isRole,
  saftAnnualFileName,
  saftMonthlyFileName,
  saftOnDemandFileName,
  type SaftIssue,
} from '@kantora/domain';
import { withTenant, writeSaftAnnual, writeSaftMonthly, writeSaftOnDemand } from '@kantora/db';
import { z } from 'zod';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';

/**
 * The monthly (ADR-0057), the annual (`kind=annual`, ADR-0058) or the on-request
 * (`kind=ondemand&from&to`, ADR-0059) SAF-T file, streamed as it is generated: one read-only snapshot
 * transaction, chunks sent as they are written, nothing cached or kept on the server.
 * Accounting view is enough to read the books; RLS checks the same in the database.
 */
const Year = z.coerce.number().int().min(2000).max(2100);
const Day = z.string().refine(isIsoDate);
const Query = z.union([
  z.object({ kind: z.literal('annual'), year: Year }),
  z.object({ kind: z.literal('ondemand'), from: Day, to: Day }),
  z.object({
    kind: z.undefined().optional(),
    year: Year,
    month: z.coerce.number().int().min(1).max(12),
  }),
]);
/** SoftwareCompanyName / SoftwareID / SoftwareVersion (H.5–H.7). */
const SOFTWARE = { company: 'Кантора', id: 'Кантора — счетоводство за кантори', version: '1.0' };

const fail = (status: number, message: string) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

export async function GET(req: Request) {
  const q = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return fail(400, 'Невалидна заявка.');
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) return fail(400, 'Изберете фирма.');
  if (!isRole(role) || !can(role, 'accounting.view')) {
    return fail(403, 'Нямате достъп до счетоводството.');
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  // The response starts with the first chunk; if the file is refused (readiness errors),
  // nothing has been written and the refusal is returned instead.
  let started!: () => void;
  const firstChunk = new Promise<'started'>((resolve) => {
    started = () => resolve('started');
  });
  const generation = withTenant(
    appPool,
    tenant,
    (c): Promise<{ ok: true } | { ok: false; issues: SaftIssue[] }> => {
      const common = {
        keys: fieldKeys(),
        companyId: tenant.companyId,
        software: SOFTWARE,
        write: async (s: string) => {
          started();
          await writer.ready;
          await writer.write(encoder.encode(s));
        },
      };
      if (q.data.kind === 'annual') return writeSaftAnnual(c, { ...common, year: q.data.year });
      if (q.data.kind === 'ondemand') {
        return writeSaftOnDemand(c, { ...common, from: q.data.from, to: q.data.to });
      }
      return writeSaftMonthly(c, { ...common, year: q.data.year, month: q.data.month });
    },
    { snapshot: true },
  );
  generation.then(
    (r) => (r.ok ? writer.close() : undefined),
    (err: unknown) => writer.abort(err),
  );

  const first = await Promise.race([firstChunk, generation]);
  if (first !== 'started') {
    void writer.abort().catch(() => undefined);
    if (first.ok) return fail(500, 'Файлът е празен.');
    return fail(409, first.issues.map((i) => i.message).join('\n'));
  }
  // The readiness check refused a company without an EIK, so it is set here.
  const eik = ctx.company.eik ?? '';
  const name =
    q.data.kind === 'annual'
      ? saftAnnualFileName(eik, q.data.year)
      : q.data.kind === 'ondemand'
        ? saftOnDemandFileName(eik, q.data.from, q.data.to)
        : saftMonthlyFileName(eik, q.data.year, q.data.month);
  return new Response(readable, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
    },
  });
}
