import { auditTime } from '@kantora/domain';
import type { AuditCheck } from '@kantora/db';
import Link from '@/components/Link';

/** Two missed nights: the background process is not running. */
const STALE_MS = 49 * 60 * 60 * 1000;

/** The last nightly check of the audit log (ADR-0067). */
export function AuditCheckStatus({ check }: { check: AuditCheck | null }) {
  if (!check) {
    return (
      <p className="mb-4 text-sm text-fg-muted">
        Журналът още не е проверяван. Програмата го проверява всяка нощ.
      </p>
    );
  }
  if (check.result !== 'ok') return <AuditCheckAlert check={check} />;
  const stale = Date.now() - check.checkedAt.getTime() > STALE_MS;
  return (
    <p
      className={`mb-4 text-sm ${stale ? 'text-warning' : 'text-positive'}`}
      data-testid="audit-check"
    >
      Проверен на {auditTime(check.checkedAt)}: {check.rows} {check.rows === 1 ? 'запис' : 'записа'}
      , нищо не е променяно.
      {stale ? ' Оттогава няма нова проверка. Обърнете се към поддръжката.' : ''}
    </p>
  );
}

export function AuditCheckAlert({ check, link }: { check: AuditCheck; link?: boolean }) {
  return (
    <div role="alert" className="mb-4 max-w-3xl rounded border border-negative p-3 text-sm">
      <p className="font-semibold text-negative">Одитният журнал е променян извън програмата</p>
      <p>
        {check.result === 'changed'
          ? `Проверката на ${auditTime(check.checkedAt)} спря на запис № ${check.brokenId ?? ''}: той или записът преди него не е такъв, какъвто е бил записан.`
          : `Проверката на ${auditTime(check.checkedAt)} не намери записи, които е имало при предишна проверка.`}{' '}
        Обърнете се веднага към поддръжката. Не разчитайте на журнала, докато причината не е ясна.
      </p>
      {link ? (
        <Link className="text-accent underline" href="/audit">
          Към журнала
        </Link>
      ) : null}
    </div>
  );
}
