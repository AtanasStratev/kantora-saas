import { auditTime, signInEventLabel, signInMethodLabel } from '@kantora/domain';
import type { SignInEventRow } from '@kantora/db';

const BAD = ['password_wrong', 'code_wrong', 'too_many'];

/** Sign-ins and changes of the protection, newest first (ADR-0071). */
export function SignInEvents({
  rows,
  withPerson = false,
}: {
  rows: SignInEventRow[];
  withPerson?: boolean;
}) {
  const th = 'px-2 py-1 font-normal';
  return (
    <table className="w-full border-collapse text-sm" aria-label="Входове">
      <thead>
        <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
          <th className={th}>Кога</th>
          {withPerson ? <th className={th}>Кой</th> : null}
          <th className={th}>Какво</th>
          <th className={th}>Устройство</th>
          <th className={th}>IP адрес</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="border-b border-line align-top">
            <td className="px-2 py-1 tabular-nums">{auditTime(r.at)}</td>
            {withPerson ? <td className="px-2 py-1 break-words">{r.full_name}</td> : null}
            <td className={`px-2 py-1 ${BAD.includes(r.kind) ? 'text-negative' : ''}`}>
              {signInEventLabel(r.kind)}{' '}
              <span className="text-fg-muted">{signInMethodLabel(r.kind, r.method)}</span>
            </td>
            <td className="px-2 py-1">{r.device ?? '—'}</td>
            <td className="px-2 py-1 break-all tabular-nums">{r.ip ?? '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
