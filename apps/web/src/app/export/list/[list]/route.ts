import { z } from 'zod';
import { allowed } from '@/lib/allowed';
import { getAppContext } from '@/lib/context';
import { fail, sendTable } from '@/lib/export/send';
import { LIST_IDS } from '@/lib/lists/defs';
import { LIST_SOURCES } from '@/lib/lists/load';
import { refuseOtherSite } from '@/lib/same-site';

/** Excel / PDF of a list: the rows found, their order and the columns shown (ADR-0080). */
export async function GET(req: Request, { params }: { params: Promise<{ list: string }> }) {
  const refused = refuseOtherSite(req);
  if (refused) return refused;
  const id = z.enum(LIST_IDS).safeParse((await params).list);
  if (!id.success) return fail(404, 'Няма такъв списък.');
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const format = z.enum(['xlsx', 'pdf']).safeParse(sp.format);
  if (!format.success) return fail(400, 'Невалидна заявка за износ.');
  const ctx = await getAppContext();
  if (!ctx.office || !ctx.company) return fail(400, 'Изберете фирма.');
  const source = LIST_SOURCES[id.data];
  if (!allowed(ctx.office.role, source.permission)) {
    return fail(403, 'Нямате достъп до този списък.');
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const table = await source.file(ctx, tenant, ctx.company.name, sp);
  if (!table) return fail(404, 'Списъкът не е намерен.');
  if ('problem' in table) return fail(400, table.problem);
  return sendTable(table, format.data);
}
