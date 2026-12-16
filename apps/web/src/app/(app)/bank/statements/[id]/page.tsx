import { can, formatAmount, formatDate, formatIban, isRole } from '@kantora/domain';
import { statementLines } from '@kantora/db';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { RemoveStatement } from './RemoveStatement';

/**
 * The lines of one imported statement (ADR-0026); removable while none is posted. Each line
 * opens its разнасяне (ADR-0027).
 */
export default async function StatementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
  }
  if (!isRole(role) || !can(role, 'accounting.view')) {
    return (
      <EmptyState
        title="Нямате достъп до счетоводството"
        next="Обърнете се към собственика на кантората."
      />
    );
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const lines = await statementLines(appPool, tenant, fieldKeys(), id);
  if (lines.length === 0) notFound();
  const posted = lines.filter((l) => l.status === 'posted').length;
  const firstOpen = lines.find((l) => l.status === 'open');
  return (
    <div className="max-w-6xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/bank">
          ← Банка
        </Link>
      </p>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Банково извлечение</h1>
        <span className="text-sm text-fg-muted">
          {lines.length} реда · осчетоводени {posted}
        </span>
        {firstOpen && can(role, 'accounting.post') ? (
          <Link
            className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg"
            href={`/bank/transactions/${firstOpen.id}`}
          >
            Разнасяне
          </Link>
        ) : null}
        {posted === 0 && can(role, 'accounting.post') ? (
          <span className="ml-auto">
            <RemoveStatement id={id} />
          </span>
        ) : null}
      </div>
      <table className="w-full border-collapse text-sm" aria-label="Редове на извлечението">
        <thead>
          <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
            <th className="px-2 py-1 font-normal">№</th>
            <th className="px-2 py-1 font-normal">Дата</th>
            <th className="px-2 py-1 font-normal">Контрагент</th>
            <th className="px-2 py-1 font-normal">IBAN</th>
            <th className="px-2 py-1 font-normal">Основание</th>
            <th className="px-2 py-1 text-right font-normal">Постъпление</th>
            <th className="px-2 py-1 text-right font-normal">Плащане</th>
            <th className="px-2 py-1 font-normal">Състояние</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id} className="border-b border-line">
              <td className="px-2 py-1 tabular-nums">{l.lineNo}</td>
              <td className="px-2 py-1 tabular-nums">{formatDate(l.date)}</td>
              <td className="px-2 py-1">{l.counterparty}</td>
              <td className="px-2 py-1 whitespace-nowrap tabular-nums">
                {l.counterpartyIban ? formatIban(l.counterpartyIban) : ''}
              </td>
              <td className="px-2 py-1">{l.description}</td>
              <td className="px-2 py-1 text-right tabular-nums">
                {l.amount.startsWith('-') ? '' : formatAmount(l.amount)}
              </td>
              <td className="px-2 py-1 text-right tabular-nums">
                {l.amount.startsWith('-') ? formatAmount(l.amount.slice(1)) : ''}
              </td>
              <td className="px-2 py-1">
                <Link className="text-accent underline" href={`/bank/transactions/${l.id}`}>
                  {l.status === 'posted' ? 'осчетоводен' : 'за разнасяне'}
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
