import { can, isRole } from '@kantora/domain';
import { z } from 'zod';
import { getAppContext } from '@/lib/context';
import { toPdf } from '@/lib/export/pdf';
import { contentDisposition, type ReportTable } from '@/lib/export/table';
import { toXlsx } from '@/lib/export/xlsx';
import { periodLabel } from '@/lib/period';
import { vatLedger, vatLedgerTable } from '@/lib/vat-ledger';
import { assetRegister, assetTaxYear, corporateTaxState, financialStatements } from '@kantora/db';
import { appPool } from '@/lib/db';
import { assetRegisterTable, assetTaxYearTable } from '@/lib/asset-reports';
import { corporateTaxTable } from '@/lib/corporate-tax';
import { fsPriorTemplate, fsTable } from '@/lib/financial-statements';
import { refuseOtherSite } from '@/lib/same-site';
import {
  accountCard,
  accountCardTable,
  analyticReport,
  analyticTable,
  counterpartyStatement,
  statementTable,
  chronologicalRegister,
  generalLedger,
  generalLedgerTable,
  journalList,
  journalTable,
  monthRange,
  registerTable,
  trialBalance,
  trialBalanceTable,
} from '@/lib/reports';

/**
 * Excel / PDF of what a report screen shows (phase 2 step 7). Same queries as the screens
 * (lib/reports.ts), same session, RLS and permission checks; nothing is cached.
 */
const Query = z.object({
  format: z.enum(['xlsx', 'pdf']),
  from: z.string().optional(),
  to: z.string().optional(),
  id: z.uuid().optional(),
  by: z.enum(['counterparty', 'document', 'cost_object', 'total']).optional(),
  book: z.enum(['sales', 'purchases']).optional(),
  statement: z.enum(['balance', 'income']).optional(),
  form: z.enum(['full', 'small', 'micro']).optional(),
  unit: z.enum(['units', 'thousands']).optional(),
  set: z.enum(['nas', 'ifrs']).optional(),
  template: z.literal('prior').optional(),
});

const MIME = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
} as const;

const fail = (status: number, message: string) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

export async function GET(req: Request, { params }: { params: Promise<{ report: string }> }) {
  const refused = refuseOtherSite(req);
  if (refused) return refused;
  const { report } = await params;
  const q = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return fail(400, 'Невалидна заявка за износ.');
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company || !ctx.period) return fail(400, 'Изберете фирма и период.');
  if (!isRole(role) || !can(role, 'accounting.view')) {
    return fail(403, 'Нямате достъп до счетоводството.');
  }
  const period = ctx.period;
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const { from, to } = monthRange(q.data, period.month);
  const meta = {
    company: ctx.company.name,
    year: period.year,
    from,
    to,
    currency: period.ledgerCurrency,
  };

  let table: ReportTable;
  if (report === 'trial-balance') {
    table = trialBalanceTable(await trialBalance(tenant, period.id, from, to), meta);
  } else if (report === 'account-card') {
    if (!q.data.id) return fail(400, 'Липсва сметка.');
    const card = await accountCard(tenant, q.data.id, period.id, from, to);
    if (!card.account) return fail(404, 'Сметката не е намерена.');
    table = accountCardTable(card, meta);
  } else if (report === 'general-ledger') {
    table = generalLedgerTable(await generalLedger(tenant, period.id, from, to), meta);
  } else if (report === 'register') {
    table = registerTable(await chronologicalRegister(tenant, period.id, from, to), meta);
  } else if (report === 'analytic') {
    if (!q.data.id) return fail(400, 'Липсва сметка.');
    const by = q.data.by ?? 'counterparty';
    const rep = await analyticReport(tenant, q.data.id, by, period.id, from, to);
    if (!rep.account) return fail(404, 'Сметката не е намерена.');
    table = analyticTable(rep, by, meta);
  } else if (report === 'statement') {
    if (!q.data.id) return fail(400, 'Липсва контрагент.');
    const st = await counterpartyStatement(tenant, q.data.id, period.id, from, to);
    if (!st.counterparty) return fail(404, 'Контрагентът не е намерен.');
    table = statementTable(st, meta);
  } else if (report === 'vat-ledger') {
    const led = await vatLedger(tenant, period.id, q.data.book ?? 'sales');
    table = vatLedgerTable(led, {
      company: ctx.company.name,
      label: periodLabel(period),
      currency: period.ledgerCurrency,
    });
  } else if (report === 'journal') {
    table = journalTable(await journalList(tenant, period.id), {
      ...meta,
      month: period.month,
      label: periodLabel(period),
    });
  } else if (report === 'asset-register') {
    const r = await assetRegister(appPool, tenant, period.id);
    if (!r) return fail(404, 'Периодът не е намерен.');
    table = assetRegisterTable(r, ctx.company.name);
  } else if (report === 'asset-tax-year') {
    const r = await assetTaxYear(appPool, tenant, period.id);
    if (!r) return fail(404, 'Периодът не е намерен.');
    table = assetTaxYearTable(r, ctx.company.name);
  } else if (report === 'corporate-tax') {
    const r = await corporateTaxState(appPool, tenant, period.id);
    if (!r) return fail(404, 'Периодът не е намерен.');
    table = corporateTaxTable(r, ctx.company.name);
  } else if (report === 'financial-statements') {
    const r = await financialStatements(appPool, tenant, period.id, {
      form: q.data.template ? 'full' : q.data.form,
      unit: q.data.unit,
      set: q.data.set,
    });
    if (!r?.templates) return fail(404, 'Няма форма на ГФО за тази година.');
    table = q.data.template
      ? fsPriorTemplate(r, ctx.company.name)
      : fsTable(r, q.data.statement ?? 'balance', ctx.company.name);
  } else {
    return fail(404, 'Няма такава справка.');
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
