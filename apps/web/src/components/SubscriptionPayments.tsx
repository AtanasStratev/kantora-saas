import { formatAmount, formatDate } from '@kantora/domain';
import type { SubscriptionPayment } from '@kantora/db';
import type { ReactNode } from 'react';

/** What was paid for the subscription, newest first; `action` only in the panel. */
export function SubscriptionPayments({
  rows,
  action,
}: {
  rows: SubscriptionPayment[];
  action?: (p: SubscriptionPayment) => ReactNode;
}) {
  if (rows.length === 0) return <p className="text-sm text-fg-muted">Още няма плащания.</p>;
  const th = 'px-2 py-1 font-normal';
  return (
    <table className="w-full border-collapse text-sm" aria-label="Плащания">
      <thead>
        <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
          <th className={th}>Платено на</th>
          <th className={`${th} text-right`}>Сума, EUR</th>
          <th className={th}>Платено до</th>
          <th className={th}>Бележка</th>
          {action ? <th className={th}>Действие</th> : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.id} className="border-b border-line align-top">
            <td className="px-2 py-1 tabular-nums">{formatDate(p.paidOn)}</td>
            <td
              className={`px-2 py-1 text-right tabular-nums ${p.annulReason ? 'line-through' : ''}`}
            >
              {formatAmount(p.amount, 2)}
            </td>
            <td className="px-2 py-1 tabular-nums">{formatDate(p.paidUntil)}</td>
            <td className="px-2 py-1 break-words">
              {p.note}
              {p.annulReason ? (
                <span className="block text-negative">Анулирано: {p.annulReason}</span>
              ) : null}
            </td>
            {action ? <td className="px-2 py-1">{p.annulReason ? null : action(p)}</td> : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
