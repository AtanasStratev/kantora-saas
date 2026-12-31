import { MATCH_REASON_LABEL, can, formatAmount, formatDate, formatIban } from '@kantora/domain';
import { matchScreen } from '@kantora/db';
import Link from '@/components/Link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { Badge, EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { loadAccounts, loadCounterparties } from '@/lib/ledger-data';
import { MatchForm, UndoMatch } from './MatchForm';
import { allowed } from '@/lib/allowed';

/**
 * Разнасяне of one statement line (ADR-0027): the suggestions first (Enter confirms the
 * selected one), then a manual choice of documents, part amounts and the rest on an account.
 */
export default async function TransactionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string }>;
}) {
  const { id } = await params;
  const { done } = await searchParams;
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
  const s = await matchScreen(appPool, tenant, fieldKeys(), id);
  if (!s) notFound();
  const { line } = s;
  const canPost = can(role, 'accounting.post');
  const statementHref = `/bank/statements/${line.statementId}`;
  const incoming = !line.amount.startsWith('-');
  const [accounts, counterparties] =
    canPost && line.status === 'open' && !s.blocker
      ? await Promise.all([loadAccounts(tenant), loadCounterparties(tenant)])
      : [[], []];
  const doneNumber = done && /^\d{1,9}$/.test(done) ? done : null;

  return (
    <div className="max-w-5xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href={statementHref}>
          ← Извлечението
        </Link>
      </p>
      {doneNumber ? (
        <p role="status" className="mb-3 text-sm text-positive">
          Предишният ред е разнесен: статия № {doneNumber}.
        </p>
      ) : null}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Разнасяне на ред {line.lineNo}</h1>
        {line.status === 'posted' ? <Badge kind="posted" /> : null}
      </div>

      <dl className="mb-5 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 rounded border border-line p-3 text-sm">
        <dt className="text-fg-muted">Сметка</dt>
        <dd>{line.bankName}</dd>
        <dt className="text-fg-muted">Дата</dt>
        <dd className="tabular-nums">{formatDate(line.date)}</dd>
        <dt className="text-fg-muted">{incoming ? 'Постъпление' : 'Плащане'}</dt>
        <dd className="font-semibold tabular-nums">
          {formatAmount(line.amount)} {line.currency}
        </dd>
        <dt className="text-fg-muted">Контрагент</dt>
        <dd>{line.counterparty || '—'}</dd>
        <dt className="text-fg-muted">IBAN</dt>
        <dd className="tabular-nums">
          {line.counterpartyIban ? formatIban(line.counterpartyIban) : '—'}
        </dd>
        <dt className="text-fg-muted">Основание</dt>
        <dd>{line.description || '—'}</dd>
        {line.reference ? (
          <>
            <dt className="text-fg-muted">Референция</dt>
            <dd>{line.reference}</dd>
          </>
        ) : null}
      </dl>

      {line.status === 'posted' ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span>
            Осчетоводен със статия № {line.entryNumber}
            {line.matchedCounterparty ? ` · ${line.matchedCounterparty}` : ''}.
          </span>
          {line.entryId ? (
            <Link className="text-accent underline" href={`/journal/${line.entryId}`}>
              Към статията
            </Link>
          ) : null}
          {canPost ? <UndoMatch id={line.id} /> : null}
          {s.nextOpenId ? (
            <Link className="text-accent underline" href={`/bank/transactions/${s.nextOpenId}`}>
              Следващ неразнесен ред
            </Link>
          ) : null}
        </div>
      ) : s.blocker ? (
        <p role="alert" className="rounded border border-warning p-3 text-sm">
          {s.blocker}
        </p>
      ) : !canPost ? (
        <p className="text-sm text-fg-muted">Нямате право да осчетоводявате.</p>
      ) : (
        <MatchForm
          line={{ id: line.id, amount: line.amount, currency: line.currency }}
          suggestions={s.suggestions.map((g) => ({
            allocations: g.allocations.map((a) => ({
              key: `${a.item.accountId}|${a.item.counterpartyId}|${a.item.documentNumber}`,
              amount: a.amount,
            })),
            reasons: g.reasons.map((r) => MATCH_REASON_LABEL[r]),
            partial: g.partial,
          }))}
          items={s.items.map((i) => ({
            key: `${i.accountId}|${i.counterpartyId}|${i.documentNumber}`,
            accountId: i.accountId,
            counterpartyId: i.counterpartyId,
            counterparty: i.counterpartyName,
            number: i.documentNumber,
            date: i.documentDate,
            open: i.flow.replace('-', ''),
          }))}
          accounts={accounts
            .filter((a) => a.isPostable && a.isActive)
            .map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }))}
          counterparties={counterparties
            .filter((c) => c.isActive)
            .map((c) => ({ id: c.id, label: c.eik ? `${c.name} (${c.eik})` : c.name }))}
          nextHref={s.nextOpenId ? `/bank/transactions/${s.nextOpenId}` : statementHref}
        />
      )}
    </div>
  );
}
