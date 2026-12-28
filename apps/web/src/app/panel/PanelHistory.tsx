import { auditTime, formatAmount, formatDate, PANEL_ACTION_LABEL } from '@kantora/domain';
import type { PanelEvent } from '@kantora/db';

function details({ action, details: d }: PanelEvent): string {
  const date = (v: string | null | undefined) => (v ? formatDate(v) : 'без срок');
  const parts = [
    action === 'payment' && d.amount ? `${formatAmount(d.amount, 2)} EUR` : '',
    'until' in d ? `срок ${date(d.until_before)} → ${date(d.until)}` : '',
    d.checked ? `проверка: ${d.checked}` : '',
    d.reason ?? '',
  ];
  return parts.filter(Boolean).join(' · ');
}

export function PanelHistory({ rows, withOffice }: { rows: PanelEvent[]; withOffice?: boolean }) {
  if (rows.length === 0) return <p className="text-sm text-fg-muted">Още няма записи.</p>;
  const th = 'px-2 py-1 font-normal';
  return (
    <table className="w-full border-collapse text-sm" aria-label="Журнал на панела">
      <thead>
        <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
          <th className={th}>Кога</th>
          <th className={th}>Кой</th>
          {withOffice ? <th className={th}>Кантора</th> : null}
          <th className={th}>Какво</th>
          <th className={th}>Подробности</th>
          <th className={th}>IP адрес</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="border-b border-line align-top">
            <td className="px-2 py-1 tabular-nums">{auditTime(r.at)}</td>
            <td className="px-2 py-1 break-words">{r.operator ?? '—'}</td>
            {withOffice ? (
              <td className="px-2 py-1 break-words">
                {r.office ?? (r.officeId ? `изтрита (${r.officeId.slice(0, 8)})` : '—')}
              </td>
            ) : null}
            <td className="px-2 py-1">{PANEL_ACTION_LABEL[r.action] ?? r.action}</td>
            <td className="px-2 py-1 break-words">{details(r)}</td>
            <td className="px-2 py-1 break-all tabular-nums">{r.ip ?? '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
