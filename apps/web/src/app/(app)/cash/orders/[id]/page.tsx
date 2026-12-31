import { CASH_ORDER_TITLE, formatAmount, formatDate } from '@kantora/domain';
import { cashOrderDocument } from '@kantora/db';
import Link from '@/components/Link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { PrintButton } from '@/components/PrintButton';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { allowed } from '@/lib/allowed';

/**
 * The printed cash order. Content by ЗСч чл. 6, ал. 3: name and number (Arabic digits),
 * date, the company, subject and amount, the compiler's name (with a line to sign), and
 * a line for the person who paid or received.
 */
export default async function CashOrderPrintPage({ params }: { params: Promise<{ id: string }> }) {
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
  const o = await cashOrderDocument(appPool, tenant, id);
  if (!o) notFound();
  const receipt = o.kind === 'receipt';
  return (
    <div className="max-w-2xl">
      <p className="mb-3 flex items-center gap-3 text-sm print:hidden">
        <Link className="text-accent underline" href="/cash">
          ← Каса
        </Link>
        <PrintButton />
      </p>
      <article
        className="rounded border border-line-strong p-6 print:border-0"
        aria-labelledby="order-title"
      >
        <p className="mb-1 text-sm">{o.companyName}</p>
        <h1 id="order-title" className="mb-1 text-xl font-semibold">
          {CASH_ORDER_TITLE[o.kind]} № {o.number}
        </h1>
        <p className="mb-4 text-sm">
          Дата: {formatDate(o.orderDate)} · Каса: {o.deskName}
          {o.status === 'annulled' ? (
            <strong className="ml-2 text-negative">АНУЛИРАН</strong>
          ) : null}
        </p>
        <dl className="mb-6 grid grid-cols-[12rem_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-fg-muted">{receipt ? 'Получено от' : 'Платено на'}</dt>
          <dd>
            {o.personName}
            {o.counterparty ? ` (${o.counterparty})` : ''}
          </dd>
          <dt className="text-fg-muted">Основание</dt>
          <dd>
            {o.basis}
            {o.documentNumber
              ? ` · документ № ${o.documentNumber}${o.documentDate ? ` от ${formatDate(o.documentDate)}` : ''}`
              : ''}
          </dd>
          <dt className="text-fg-muted">Сума</dt>
          <dd className="font-semibold tabular-nums" data-testid="order-amount">
            {formatAmount(o.amount)} {o.currency}
          </dd>
          <dt className="text-fg-muted">Кореспондираща сметка</dt>
          <dd>{o.contraAccount}</dd>
          <dt className="text-fg-muted">Статия</dt>
          <dd className="tabular-nums">№ {o.entryNumber}</dd>
        </dl>
        <div className="grid grid-cols-2 gap-8 pt-6 text-sm">
          <p>
            Съставил: {o.compiler}
            <span className="mt-8 block border-t border-line-strong pt-1 text-xs text-fg-muted">
              подпис
            </span>
          </p>
          <p>
            {receipt ? 'Внесъл' : 'Получил'}: {o.personName}
            <span className="mt-8 block border-t border-line-strong pt-1 text-xs text-fg-muted">
              подпис
            </span>
          </p>
        </div>
      </article>
    </div>
  );
}
