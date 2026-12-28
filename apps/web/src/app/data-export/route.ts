import { can, isRole } from '@kantora/domain';
import { finishExport, startExport, withTenant, type ExportRequest } from '@kantora/db';
import { createHash } from 'node:crypto';
import { DatabaseError } from 'pg';
import { z } from 'zod';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { folderName, writeFullExport } from '@/lib/full-export';
import { logError } from '@/lib/server-log';
import { refuseOtherSite } from '@/lib/same-site';

/**
 * The download of a full export asked for on /data with the password (ADR-0068). The address
 * works once, for the same person, within ten minutes; the database checks it. Streamed as it
 * is made, like the SAF-T file; one that reached its end is recorded with its SHA-256.
 */
const fail = (status: number, message: string) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

export async function GET(req: Request) {
  const refused = refuseOtherSite(req);
  if (refused) return refused;
  const id = z.uuid().safeParse(new URL(req.url).searchParams.get('id'));
  if (!id.success) return fail(400, 'Невалидна заявка.');
  const ctx = await getAppContext();
  const { office } = ctx;
  if (!office || !isRole(office.role) || !can(office.role, 'data.export')) {
    return fail(403, 'Нямате право да свалите тези данни.');
  }
  const tenant = { userId: ctx.user.id, officeId: office.id };
  let request: ExportRequest;
  try {
    request = await withTenant(appPool, tenant, (c) => startExport(c, id.data));
  } catch (err) {
    if (err instanceof DatabaseError && err.code === '42501') return fail(403, err.message);
    throw err;
  }
  const company = ctx.companies.find((c) => c.id === request.companyId) ?? null;
  if (request.companyId && !company) return fail(404, 'Фирмата не е намерена.');

  const now = new Date();
  const hash = createHash('sha256');
  let bytes = 0;
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  void withTenant(
    appPool,
    tenant,
    (c) =>
      writeFullExport(c, {
        tenant,
        office: office.name,
        scope: request.scope,
        company,
        companies: ctx.companies,
        now,
        write: async (chunk) => {
          hash.update(chunk);
          bytes += chunk.byteLength;
          await writer.ready;
          await writer.write(chunk);
        },
      }),
    { snapshot: true },
  )
    .then(async () => {
      // Recorded before the stream is closed: a whole file is always in the history.
      const sha256 = hash.digest('hex');
      await withTenant(appPool, tenant, (c) => finishExport(c, request.id, bytes, sha256));
      await writer.close();
    })
    // The browser shows a broken download; nothing is recorded as finished.
    .catch((err: unknown) => {
      logError('data-export.failed', err);
      return writer.abort(err).catch(() => undefined);
    });

  const name = `${company ? folderName(1, company).slice(4) : office.name} ${now.toISOString().slice(0, 10)}`;
  return new Response(readable, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="export.zip"; filename*=UTF-8''${encodeURIComponent(`${name}.zip`).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16)}`)}`,
      'Cache-Control': 'no-store',
    },
  });
}
