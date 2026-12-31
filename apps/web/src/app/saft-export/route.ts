import {
  isIsoDate,
  saftAnnualFileName,
  saftMonthlyFileName,
  saftOnDemandFileName,
  type SaftIssue,
} from '@kantora/domain';
import { createHash } from 'node:crypto';
import {
  logSaftFile,
  withTenant,
  writeSaftAnnual,
  writeSaftMonthly,
  writeSaftOnDemand,
} from '@kantora/db';
import { z } from 'zod';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { SAFT_SOFTWARE } from '@/lib/saft';
import { logError } from '@/lib/server-log';
import { refuseOtherSite } from '@/lib/same-site';
import { allowed } from '@/lib/allowed';

/**
 * The monthly (ADR-0057), the annual (`kind=annual`, ADR-0058) or the on-request
 * (`kind=ondemand&from&to`, ADR-0059) SAF-T file, streamed as it is generated: one read-only snapshot
 * transaction, chunks sent as they are written, nothing cached or kept on the server.
 * Accounting view is enough to read the books; RLS checks the same in the database.
 * A file sent to the end goes into the history with its SHA-256 (ADR-0061).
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

const fail = (status: number, message: string) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

export async function GET(req: Request) {
  const refused = refuseOtherSite(req);
  if (refused) return refused;
  const q = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return fail(400, 'Невалидна заявка.');
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) return fail(400, 'Изберете фирма.');
  if (!allowed(role, 'accounting.view')) {
    return fail(403, 'Нямате достъп до счетоводството.');
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const pad = (n: number) => String(n).padStart(2, '0');
  const q2 = q.data;
  const span =
    q2.kind === 'annual'
      ? { kind: 'annual' as const, from: `${q2.year}-01-01`, to: `${q2.year}-12-31` }
      : q2.kind === 'ondemand'
        ? { kind: 'ondemand' as const, from: q2.from, to: q2.to }
        : {
            kind: 'monthly' as const,
            from: `${q2.year}-${pad(q2.month)}-01`,
            to: `${q2.year}-${pad(q2.month)}-${pad(new Date(Date.UTC(q2.year, q2.month, 0)).getUTCDate())}`,
          };
  const hash = createHash('sha256');
  let bytes = 0;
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
    (
      c,
    ): Promise<
      | { ok: true; summary: { version: string; fileName: string } }
      | { ok: false; issues: SaftIssue[] }
    > => {
      const common = {
        keys: fieldKeys(),
        companyId: tenant.companyId,
        software: SAFT_SOFTWARE,
        write: async (s: string) => {
          started();
          const chunk = encoder.encode(s);
          hash.update(chunk);
          bytes += chunk.byteLength;
          await writer.ready;
          await writer.write(chunk);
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
    async (r) => {
      if (!r.ok) return;
      // The history row is written before the last byte: a file that reaches the user is
      // always in the history; if the row cannot be written, the download fails.
      try {
        await withTenant(appPool, tenant, (c) =>
          logSaftFile(c, {
            action: 'download',
            ...span,
            version: r.summary.version,
            fileName: r.summary.fileName,
            bytes,
            sha256: hash.digest('hex'),
          }),
        );
        await writer.close();
      } catch (err: unknown) {
        logError('saft-export.failed', err);
        await writer.abort(err).catch(() => undefined);
      }
    },
    (err: unknown) => {
      logError('saft-export.failed', err);
      return writer.abort(err).catch(() => undefined);
    },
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
