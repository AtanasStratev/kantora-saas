import {
  can,
  formatAmount,
  formatDate,
  TREATMENT_LABEL,
  VAT_KIND_LABEL,
  vatTotals,
} from '@kantora/domain';
import { settledDocument } from '@kantora/db';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { allowed } from '@/lib/allowed';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { monthLabel } from '@/lib/months';
import { WithdrawForm } from './WithdrawForm';

/** A customs document or a report of sales: what was entered, its entries, and the way out. */
export default async function SettledDocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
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
  const d = await settledDocument(appPool, tenant, id);
  if (!d) notFound();
  const customs = d.kind === 'customs';
  const totals = vatTotals(d.lines);
  const amount = 'px-2 py-1 text-right tabular-nums';
  return (
    <div className="max-w-4xl">
      <p className="mb-3 text-sm">
        <Link className="text-accent underline" href="/vat">
          ← Документи по ДДС
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">
        {VAT_KIND_LABEL[d.kind]} № {d.number}
      </h1>
      {d.withdrawn ? (
        <p className="mb-3 text-sm text-negative">
          Извън дневника от {formatDate(d.withdrawn.on)}. Причина: {d.withdrawn.reason}
        </p>
      ) : null}
      <dl className="mb-5 grid grid-cols-[16rem_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-fg-muted">{customs ? 'Дата на издаване' : 'Дата на отчета'}</dt>
        <dd>{formatDate(d.issueDate)}</dd>
        {customs ? (
          <>
            <dt className="text-fg-muted">Дата на митническото задължение</dt>
            <dd>{formatDate(d.taxEventDate)}</dd>
            <dt className="text-fg-muted">Доставчик на стоките</dt>
            <dd>{d.counterparty}</dd>
          </>
        ) : null}
        <dt className="text-fg-muted">
          {customs ? 'ДДС се дължи по сметка' : 'Оборотът е по сметка'}
        </dt>
        <dd>{d.settlementAccount}</dd>
        <dt className="text-fg-muted">Дневник за {customs ? 'покупките' : 'продажбите'}</dt>
        <dd>{d.withdrawn ? 'не влиза' : monthLabel(d.ledgerMonth)}</dd>
        <dt className="text-fg-muted">Вид на стоката/услугата</dt>
        <dd>{d.goods || '—'}</dd>
        <dt className="text-fg-muted">Статии</dt>
        <dd>
          {d.entries.map((e, i) => (
            <span key={e.id}>
              {i ? ', ' : ''}
              <Link className="text-accent underline" href={`/journal/${e.id}`}>
                № {e.number}
              </Link>{' '}
              ({e.label})
            </span>
          ))}
        </dd>
      </dl>
      <table className="mb-6 w-full border-collapse text-sm" aria-label="Редове на документа">
        <thead>
          <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
            <th className="px-2 py-1 font-normal">Сметка</th>
            <th className="px-2 py-1 font-normal">Описание</th>
            <th className="px-2 py-1 font-normal">Вид облагане</th>
            <th className={`${amount} font-normal`}>Данъчна основа</th>
            <th className={`${amount} font-normal`}>Ставка</th>
            <th className={`${amount} font-normal`}>ДДС</th>
          </tr>
        </thead>
        <tbody>
          {d.lines.map((l, i) => (
            <tr key={i} className="border-b border-line">
              <td className="px-2 py-1">{l.account}</td>
              <td className="px-2 py-1">{l.description}</td>
              <td className="px-2 py-1">{TREATMENT_LABEL[l.treatment]}</td>
              <td className={amount}>{formatAmount(l.net)}</td>
              <td className={amount}>
                {l.ratePercent === null ? '—' : `${l.ratePercent.replace('.', ',')} %`}
              </td>
              <td className={amount}>{formatAmount(l.vat)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <td colSpan={3} className="px-2 py-1">
              Общо в {d.currency}
            </td>
            <td className={amount}>{formatAmount(totals.net)}</td>
            <td />
            <td className={amount}>{formatAmount(totals.vat)}</td>
          </tr>
        </tfoot>
      </table>
      {!d.withdrawn && can(role, 'accounting.post') ? (
        <WithdrawForm documentId={d.id} number={d.number} />
      ) : null}
    </div>
  );
}
