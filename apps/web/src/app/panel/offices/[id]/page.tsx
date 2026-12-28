import { formatDate, subscriptionLabel } from '@kantora/domain';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { SubscriptionPayments } from '@/components/SubscriptionPayments';
import { requirePanel } from '@/lib/panel';
import { PanelHistory } from '../../PanelHistory';
import { AnnulPayment, PaymentForm, ResetOwner, SuspendForm, TermForm } from './OfficeForms';

export default async function PanelOfficePage({ params }: { params: Promise<{ id: string }> }) {
  const { panel } = await requirePanel();
  const id = z.uuid().safeParse((await params).id);
  const office = id.success ? (await panel.offices(id.data))[0] : undefined;
  if (!office) notFound();
  const [payments, history] = await Promise.all([
    panel.payments(office.id),
    panel.history({ officeId: office.id }),
  ]);
  const card = 'rounded border border-line bg-surface-raised p-4';
  return (
    <div className="max-w-6xl">
      <h1 className="mb-3 text-xl font-semibold">{office.name}</h1>
      <dl className="mb-6 grid w-fit grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sm">
        <dt className="text-fg-muted">Абонамент</dt>
        <dd className={office.state === 'ok' ? '' : 'text-warning'}>{subscriptionLabel(office)}</dd>
        <dt className="text-fg-muted">Срок до</dt>
        <dd className="tabular-nums">{office.until ? formatDate(office.until) : 'без срок'}</dd>
        <dt className="text-fg-muted">Фирми и хора</dt>
        <dd className="tabular-nums">
          {office.companies} и {office.members}
        </dd>
        <dt className="text-fg-muted">Създадена на</dt>
        <dd className="tabular-nums">{formatDate(office.createdOn)}</dd>
      </dl>
      {office.deleteOn ? (
        <p className="mb-6 max-w-3xl rounded border border-warning p-3 text-sm">
          Собственикът е поискал изтриване на {formatDate(office.deleteOn)} г. Абонаментът не се
          променя, докато не го откаже.
        </p>
      ) : (
        <div className="mb-8 grid items-start gap-4 md:grid-cols-2">
          <section className={card} aria-labelledby="pay-title">
            <h2 id="pay-title" className="mb-3 font-semibold">
              Запиши плащане
            </h2>
            <PaymentForm officeId={office.id} />
          </section>
          <section className={card} aria-labelledby="term-title">
            <h2 id="term-title" className="mb-3 font-semibold">
              Смени срока без плащане
            </h2>
            <TermForm officeId={office.id} />
          </section>
          <section className={card} aria-labelledby="stop-title">
            <h2 id="stop-title" className="mb-3 font-semibold">
              {office.status === 'suspended' ? 'Пусни отново' : 'Спри кантората'}
            </h2>
            <SuspendForm
              key={office.status}
              officeId={office.id}
              office={office.name}
              suspended={office.status === 'suspended'}
            />
          </section>
          <section className={card} aria-labelledby="reset-title">
            <h2 id="reset-title" className="mb-3 font-semibold">
              Собственик без телефон и резервни кодове
            </h2>
            <ResetOwner officeId={office.id} />
          </section>
        </div>
      )}
      <h2 className="mb-2 font-semibold">Плащания</h2>
      <SubscriptionPayments
        rows={payments}
        {...(office.deleteOn
          ? {}
          : { action: (p) => <AnnulPayment officeId={office.id} paymentId={p.id} /> })}
      />
      <h2 className="mt-8 mb-2 font-semibold">Журнал</h2>
      <PanelHistory rows={history.rows} />
    </div>
  );
}
