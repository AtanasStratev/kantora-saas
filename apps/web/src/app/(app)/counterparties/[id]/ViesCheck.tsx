'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorText } from '@/components/ui';
import { checkCounterpartyVat } from '../../vat-actions';

type Check = {
  id: string;
  vatNumber: string;
  status: 'valid' | 'invalid' | 'error';
  name: string | null;
  address: string | null;
  requestIdentifier: string | null;
  error: string | null;
  checkedAt: string;
};

const STATUS = { valid: 'валиден', invalid: 'невалиден', error: 'няма отговор' } as const;
const when = (t: string) =>
  `${t.slice(8, 10)}.${t.slice(5, 7)}.${t.slice(0, 4)} ${t.slice(11, 16)}`;

/** The VIES check of the counterparty's VAT number and the kept answers (ADR-0023). */
export function ViesCheck({
  vatNumber,
  counterpartyId,
  checks,
  canCheck,
}: {
  vatNumber: string;
  counterpartyId: string;
  checks: Check[];
  canCheck: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const last = checks[0];
  return (
    <section aria-labelledby="vies-check" className="mb-6 rounded border border-line p-3">
      <h2 id="vies-check" className="mb-1 font-semibold">
        Проверка на ДДС номера във VIES
      </h2>
      <p className="mb-2 text-sm">
        {vatNumber}
        {last ? (
          <span data-testid="vies-last">
            {' '}
            · последна проверка {when(last.checkedAt)}:{' '}
            <strong className={last.status === 'valid' ? 'text-positive' : 'text-negative'}>
              {STATUS[last.status]}
            </strong>
          </span>
        ) : (
          <span className="text-fg-muted"> · не е проверяван</span>
        )}
      </p>
      {canCheck ? (
        <Button
          inline
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setMsg('');
            void checkCounterpartyVat(counterpartyId).then((r) => {
              setBusy(false);
              if (r.error !== undefined) {
                setError(r.error);
                return;
              }
              setError('');
              setMsg(r.message);
              router.refresh();
            });
          }}
        >
          {busy ? 'Проверка…' : 'Провери във VIES'}
        </Button>
      ) : null}
      <div className="mt-2">
        <ErrorText>{error}</ErrorText>
      </div>
      {msg ? (
        <p role="status" className="mb-2 text-sm">
          {msg}
        </p>
      ) : null}
      {checks.length > 0 ? (
        <table className="mt-2 w-full border-collapse text-sm" aria-label="Проверки във VIES">
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className="px-2 py-1 font-normal">Кога</th>
              <th className="px-2 py-1 font-normal">Номер</th>
              <th className="px-2 py-1 font-normal">Резултат</th>
              <th className="px-2 py-1 font-normal">Име и адрес по VIES</th>
              <th className="px-2 py-1 font-normal">Номер на консултацията</th>
            </tr>
          </thead>
          <tbody>
            {checks.slice(0, 10).map((c) => (
              <tr key={c.id} className="border-b border-line">
                <td className="px-2 py-1 tabular-nums">{when(c.checkedAt)}</td>
                <td className="px-2 py-1 tabular-nums">{c.vatNumber}</td>
                <td className="px-2 py-1">{c.status === 'error' ? c.error : STATUS[c.status]}</td>
                <td className="px-2 py-1">
                  {[c.name, c.address].filter(Boolean).join(', ') || '—'}
                </td>
                <td className="px-2 py-1 tabular-nums">{c.requestIdentifier ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
