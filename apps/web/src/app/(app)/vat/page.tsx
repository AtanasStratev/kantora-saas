import {
  can,
  formatAmount,
  formatDate,
  isProtocol,
  isSettledKind,
  pageOf,
  VAT_KIND_LABEL,
} from '@kantora/domain';
import { vatDocuments } from '@kantora/db';
import Link from '@/components/Link';
import { Pager } from '@/components/Pager';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { periodLabel } from '@/lib/period';
import { allowed } from '@/lib/allowed';

/**
 * Документи по ДДС за периода (по дата на данъчното събитие). Дневниците, справката-
 * декларацията и файловете за НАП идват с официалното описание на НАП (docs/phase3-plan.md).
 */
export default async function VatPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company || !ctx.period) {
    return (
      <EmptyState title="Изберете фирма и период" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />
    );
  }
  if (!allowed(role, 'accounting.view')) {
    return (
      <EmptyState
        title="Нямате достъп до счетоводството"
        next="Обърнете се към собственика на кантората."
      />
    );
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const docs = await vatDocuments(appPool, tenant, ctx.period.id);
  const shown = pageOf(docs, (await searchParams).page);
  const canPost = can(role, 'accounting.post');

  return (
    <div className="max-w-6xl">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Документи по ДДС — {periodLabel(ctx.period)}</h1>
        {canPost ? (
          <span className="ml-auto flex items-center gap-3">
            <Link
              href="/vat/protocol/new"
              className="rounded border border-line-strong px-3 py-1.5"
            >
              Нов протокол
            </Link>
            <Link
              href="/vat/new"
              className="rounded bg-accent px-3 py-1.5 font-medium text-accent-fg"
            >
              Нов документ
            </Link>
          </span>
        ) : null}
      </div>
      <nav aria-label="ДДС" className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {[
          ['/vat/ledger?book=sales', 'Дневник за продажбите'],
          ['/vat/ledger?book=purchases', 'Дневник за покупките'],
          ['/vat/return', 'Справка-декларация'],
          ['/vat/vies', 'VIES-декларация'],
          ['/vat/reconciliation', 'Равняване'],
          ['/vat/settings', 'Настройки на ДДС'],
        ].map(([href, label]) => (
          <Link key={href} href={href ?? ''} className="text-accent underline">
            {label}
          </Link>
        ))}
      </nav>
      {docs.length === 0 ? (
        <EmptyState
          title="Няма документи за периода"
          next={canPost ? 'Въведете документ с „Нов документ“.' : 'Счетоводителят ги въвежда.'}
        />
      ) : (
        <>
          <Pager of={shown} what="документа" />
          <table className="w-full border-collapse text-sm" aria-label="Документи по ДДС">
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="w-24 px-2 py-1 font-normal">Вид</th>
                <th className="w-72 px-2 py-1 font-normal">Документ</th>
                <th className="w-28 px-2 py-1 font-normal">Дата</th>
                <th className="px-2 py-1 font-normal">Контрагент</th>
                <th className="w-32 px-2 py-1 text-right font-normal">Основа</th>
                <th className="w-28 px-2 py-1 text-right font-normal">ДДС</th>
                <th className="w-20 px-2 py-1 text-right font-normal">Статия</th>
              </tr>
            </thead>
            <tbody>
              {shown.rows.map((d) => (
                <tr key={d.id} className="border-b border-line">
                  <td className="px-2 py-1">
                    {d.direction === 'purchase' ? 'Покупка' : 'Продажба'}
                  </td>
                  <td className="px-2 py-1">
                    {isProtocol(d.kind) || isSettledKind(d.kind) ? (
                      <Link
                        className="text-accent underline"
                        href={`/vat/${isProtocol(d.kind) ? 'protocol' : 'document'}/${d.id}`}
                      >
                        {VAT_KIND_LABEL[d.kind]} № {d.number}
                      </Link>
                    ) : (
                      `${VAT_KIND_LABEL[d.kind]} № ${d.number}`
                    )}
                    {d.annulled ? (
                      <span className="block text-xs text-negative">
                        {isProtocol(d.kind) ? 'анулиран' : 'извън дневника'}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-2 py-1 tabular-nums">{formatDate(d.tax_event_date)}</td>
                  <td className="px-2 py-1">{d.counterparty ?? '—'}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{formatAmount(d.net)}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{formatAmount(d.vat)}</td>
                  <td className="px-2 py-1 text-right tabular-nums">
                    {d.entry_id ? (
                      <Link className="text-accent underline" href={`/journal/${d.entry_id}`}>
                        {d.entry_number}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager below of={shown} what="документа" />
        </>
      )}
    </div>
  );
}
