import { can, isRole } from '@kantora/domain';
import { payrollRun } from '@kantora/db';
import { z } from 'zod';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { toPdf } from '@/lib/export/pdf';
import { contentDisposition } from '@/lib/export/table';
import { toXlsx } from '@/lib/export/xlsx';
import { fieldKeys } from '@/lib/field-keys';
import { registerTable, slipTable } from '@/lib/payroll-register';
import { refuseOtherSite } from '@/lib/same-site';

/**
 * The payroll register in Excel / PDF and one pay slip in PDF (ADR-0049). Owner and payroll
 * only (the permission here, RLS in the database); nothing is cached.
 */
const Query = z.object({ format: z.enum(['xlsx', 'pdf']), slip: z.uuid().optional() });
const MIME = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
} as const;
const fail = (status: number, message: string) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  const refused = refuseOtherSite(req);
  if (refused) return refused;
  const { runId } = await params;
  const q = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success || !z.uuid().safeParse(runId).success) return fail(400, 'Невалидна заявка.');
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) return fail(400, 'Изберете фирма.');
  if (!isRole(role) || !can(role, 'payroll.view')) return fail(403, 'Нямате достъп до ТРЗ.');
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const run = await payrollRun(appPool, tenant, fieldKeys(), runId);
  if (!run) return fail(404, 'Няма такава ведомост.');
  let table = registerTable(run, ctx.company.name);
  if (q.data.slip) {
    const s = run.slips.find((x) => x.id === q.data.slip);
    if (!s) return fail(404, 'Няма такъв фиш.');
    table = slipTable(run, s, ctx.company.name);
  }
  const body = q.data.format === 'xlsx' ? await toXlsx(table) : await toPdf(table, new Date());
  return new Response(body as BodyInit, {
    headers: {
      'Content-Type': MIME[q.data.format],
      'Content-Disposition': contentDisposition(table.fileName, q.data.format),
      'Cache-Control': 'no-store',
    },
  });
}
