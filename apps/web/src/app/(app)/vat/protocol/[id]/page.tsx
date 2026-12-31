import { can, formatAmount, formatDate, needsQuantity, vatTotals } from '@kantora/domain';
import { vatProtocolDocument } from '@kantora/db';
import Link from '@/components/Link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { PrintButton } from '@/components/PrintButton';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { monthLabel } from '@/lib/months';
import { AnnulForm } from './AnnulForm';
import { allowed } from '@/lib/allowed';

/** The protocol as a paper, with the content of чл. 117, ал. 2 and ал. 4 ЗДДС (ADR-0064). */
export default async function ProtocolPage({ params }: { params: Promise<{ id: string }> }) {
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
  const d = await vatProtocolDocument(appPool, tenant, id);
  if (!d) notFound();
  const totals = vatTotals(d.lines);
  const showQuantity = needsQuantity(d.basis) || d.lines.some((l) => l.quantity);
  const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(
    new Date(),
  );
  const amount = 'px-2 py-1 text-right tabular-nums';
  return (
    <div className="max-w-3xl">
      <p className="mb-3 flex items-center gap-3 text-sm print:hidden">
        <Link className="text-accent underline" href="/vat">
          ← Документи по ДДС
        </Link>
        <PrintButton />
      </p>
      <article
        className="rounded border border-line-strong p-6 print:border-0"
        aria-labelledby="protocol-title"
      >
        <h1 id="protocol-title" className="mb-1 text-xl font-semibold">
          Протокол № {d.number}
          {d.annulled ? <strong className="ml-3 text-negative">АНУЛИРАН</strong> : null}
        </h1>
        <p className="mb-4 text-sm">
          Дата на издаване: {formatDate(d.issueDate)} · по чл. 117, {d.original ? 'ал. 4' : 'ал. 1'}{' '}
          от ЗДДС
        </p>
        {d.annulled ? (
          <p className="mb-4 text-sm">
            Анулиран на {formatDate(d.annulled.on)}. Основание за анулирането: {d.annulled.reason}
          </p>
        ) : null}
        <dl className="mb-5 grid grid-cols-[13rem_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-fg-muted">Издател (получател)</dt>
          <dd>
            {d.company.name}, ДДС № {d.company.vatNumber ?? '—'}
          </dd>
          <dt className="text-fg-muted">Доставчик</dt>
          <dd>
            {d.supplier.name}
            {d.supplier.vatNumber ? `, ДДС № ${d.supplier.vatNumber}` : ''}
            {d.supplier.eik ? `, ЕИК ${d.supplier.eik}` : ''}
            {d.supplier.vatNumber || d.supplier.eik ? '' : `, ${d.supplier.country}`}
          </dd>
          {d.supplierDoc ? (
            <>
              <dt className="text-fg-muted">Фактура на доставчика</dt>
              <dd>
                № {d.supplierDoc.number} от {formatDate(d.supplierDoc.date)}
              </dd>
            </>
          ) : null}
          {d.original ? (
            <>
              <dt className="text-fg-muted">Първоначален протокол</dt>
              <dd>
                № {d.original.number} от {formatDate(d.original.date)}
              </dd>
            </>
          ) : null}
          <dt className="text-fg-muted">
            {d.original ? 'Дата на изменението' : 'Дата на данъчното събитие'}
          </dt>
          <dd>{formatDate(d.taxEventDate)}</dd>
          <dt className="text-fg-muted">
            {d.original ? 'Основание за новия протокол' : 'Основание'}
          </dt>
          <dd>{d.ground}</dd>
        </dl>
        {d.original ? (
          <p className="mb-2 text-sm font-semibold">
            {d.decrease ? 'Намаление' : 'Увеличение'} на данъчната основа и данъка
          </p>
        ) : null}
        <table className="mb-6 w-full border-collapse text-sm" aria-label="Стоки и услуги">
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className="px-2 py-1 font-normal">Стока или услуга</th>
              {showQuantity ? <th className={`${amount} font-normal`}>Количество</th> : null}
              <th className={`${amount} font-normal`}>Данъчна основа</th>
              <th className={`${amount} font-normal`}>Ставка</th>
              <th className={`${amount} font-normal`}>Данък</th>
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l, i) => (
              <tr key={i} className="border-b border-line">
                <td className="px-2 py-1">{l.description}</td>
                {showQuantity ? (
                  <td className={amount}>
                    {l.quantity ? `${l.quantity.replace('.', ',')} ${l.unit ?? ''}` : ''}
                  </td>
                ) : null}
                <td className={amount}>{formatAmount(l.net)}</td>
                <td className={amount}>{l.ratePercent.replace('.', ',')} %</td>
                <td className={amount}>{formatAmount(l.vat)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td className="px-2 py-1">Общо в {d.currency}</td>
              {showQuantity ? <td /> : null}
              <td className={amount} data-testid="protocol-net">
                {formatAmount(totals.net)}
              </td>
              <td />
              <td className={amount} data-testid="protocol-vat">
                {formatAmount(totals.vat)}
              </td>
            </tr>
          </tfoot>
        </table>
        <p className="w-1/2 pt-6 text-sm">
          Съставил:
          <span className="mt-8 block border-t border-line-strong pt-1 text-xs text-fg-muted">
            име и подпис
          </span>
        </p>
      </article>
      <section className="mt-6 text-sm print:hidden" aria-labelledby="protocol-books">
        <h2 id="protocol-books" className="mb-2 text-base font-semibold">
          В счетоводството
        </h2>
        <p className="mb-2">
          Данъкът е изискуем на {formatDate(d.chargeableDate)}. Дневник за продажбите:{' '}
          {monthLabel(d.chargeMonth)}. Дневник за покупките: {monthLabel(d.creditMonth)}.
        </p>
        <p className="mb-6">
          Статии:{' '}
          {d.entries.map((e, i) => (
            <span key={e.id}>
              {i ? ', ' : ''}
              <Link className="text-accent underline" href={`/journal/${e.id}`}>
                № {e.number}
              </Link>{' '}
              ({e.label})
            </span>
          ))}
        </p>
        {!d.annulled && can(role, 'accounting.post') ? (
          <AnnulForm
            documentId={d.id}
            number={d.number}
            period={{
              year: Number(todayIso.slice(0, 4)),
              month: Number(todayIso.slice(5, 7)),
              today: todayIso,
            }}
            defaultDate={todayIso > d.issueDate ? todayIso : d.issueDate}
          />
        ) : null}
      </section>
    </div>
  );
}
