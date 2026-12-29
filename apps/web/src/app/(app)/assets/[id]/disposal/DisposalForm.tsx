'use client';
import { DISPOSAL_KIND_LABEL, formatAmount, type DisposalKind } from '@kantora/domain';
import type { DisposalValues } from '@kantora/db';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button, ErrorText, Field, Kbd, inputClass } from '@/components/ui';
import {
  disposeOfAsset,
  previewDisposal,
  undoAssetDisposal,
  type AssetDisposalForm,
} from '../../../asset-actions';

type Option = { id: string; label: string };

const mm = (year: number, month: number) => `${String(month).padStart(2, '0')}.${year}`;

/** The entry and the tax side of a disposal (before it is posted, and after). */
export function DisposalValuesView({
  values: v,
  month,
  accountLabel,
  assetAccount,
  depreciationAccount,
}: {
  values: DisposalValues;
  /** The month of the disposal, MM.YYYY. */
  month: string;
  accountLabel: string;
  assetAccount: string;
  depreciationAccount: string;
}) {
  const e = v.end;
  return (
    <div className="text-sm">
      <dl className="mb-3 grid max-w-xl grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        <dt>Отчетна стойност</dt>
        <dd className="text-right tabular-nums">
          {formatAmount(e.cost)} {e.currency}
        </dd>
        <dt>Натрупана амортизация до {month} включително</dt>
        <dd className="text-right tabular-nums">{formatAmount(e.accumulated)}</dd>
        <dt className="font-semibold">Балансова стойност</dt>
        <dd className="text-right font-semibold tabular-nums">{formatAmount(e.bookValue)}</dd>
      </dl>
      <table className="mb-3 w-full max-w-xl border-collapse" aria-label="Статия за отписването">
        <thead>
          <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
            <th className="px-2 py-1 font-normal">Сметка</th>
            <th className="px-2 py-1 text-right font-normal">Дебит</th>
            <th className="px-2 py-1 text-right font-normal">Кредит</th>
          </tr>
        </thead>
        <tbody>
          {e.accumulated !== '0.00' ? (
            <tr className="border-b border-line">
              <td className="px-2 py-1">{depreciationAccount}</td>
              <td className="px-2 py-1 text-right tabular-nums">{formatAmount(e.accumulated)}</td>
              <td />
            </tr>
          ) : null}
          {e.bookValue !== '0.00' ? (
            <tr className="border-b border-line">
              <td className="px-2 py-1">{accountLabel}</td>
              <td className="px-2 py-1 text-right tabular-nums">{formatAmount(e.bookValue)}</td>
              <td />
            </tr>
          ) : null}
          <tr className="border-b border-line">
            <td className="px-2 py-1">{assetAccount}</td>
            <td />
            <td className="px-2 py-1 text-right tabular-nums">{formatAmount(e.cost)}</td>
          </tr>
        </tbody>
      </table>
      <p className="mb-1 text-xs text-fg-muted">
        Амортизацията за месеца на отписването се начислява с месечното начисляване (СС 4, т. 6.2).
        Приходът от продажбата се осчетоводява с фактурата.
      </p>
      {v.tax ? (
        <p className="mt-2" role="note">
          Данъчно:{' '}
          {v.tax.writeOff.month !== null
            ? `излиза от данъчния план от началото на ${mm(v.tax.writeOff.year, v.tax.writeOff.month)} (ЗКПО, чл. 60, ал. 2), данъчна стойност ${formatAmount(v.tax.writeOff.taxValue)} ${v.tax.writeOff.currency}.`
            : `счетоводно е напълно амортизиран, затова остава в данъчния план до пълната данъчна амортизация (чл. 60, ал. 3, т. 1), през ${v.tax.writeOff.year} г.`}{' '}
          {v.tax.shortageException
            ? 'Липса с данъчна стойност над балансовата: ако разходът от липсата е непризнат, чл. 66, ал. 1 и 2 не се прилагат (ал. 3, т. 1).'
            : `За ГДД (чл. 66): увеличение с балансовата стойност ${formatAmount(v.tax.increase)} ${e.currency} и намаление с данъчната ${formatAmount(v.tax.decrease)} ${v.tax.writeOff.currency}.`}
        </p>
      ) : v.taxNote ? (
        <p className="mt-2 text-fg-muted">Данъчно: {v.taxNote}</p>
      ) : null}
    </div>
  );
}

/**
 * The disposal of an asset (ADR-0035): kind, date, account for the book value, document.
 * The entry is shown as soon as the date is entered; Ctrl+Enter posts it.
 */
export function DisposalForm({
  assetId,
  accounts,
  defaultAccountId,
  assetAccount,
  depreciationAccount,
}: {
  assetId: string;
  accounts: Option[];
  defaultAccountId: string | null;
  assetAccount: string;
  depreciationAccount: string;
}) {
  const router = useRouter();
  const [v, setV] = useState<AssetDisposalForm>({
    kind: 'sale',
    date: '',
    accountId: defaultAccountId ?? '',
    document: '',
  });
  const [preview, setPreview] = useState<DisposalValues | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date)) {
      setPreview(null);
      return;
    }
    let live = true;
    void previewDisposal(assetId, v.kind, v.date).then((r) => {
      if (!live) return;
      setPreview(r.ok ? r.values : null);
      setPreviewError(r.ok ? '' : r.error);
    });
    return () => {
      live = false;
    };
  }, [assetId, v.kind, v.date]);

  async function submit() {
    setError('');
    setBusy(true);
    const r = await disposeOfAsset(assetId, v);
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    router.refresh();
  }

  const accountLabel =
    accounts.find((a) => a.id === (v.accountId || defaultAccountId))?.label ??
    'Сметка за балансовата стойност';

  return (
    <form
      method="post"
      className="rounded border border-line bg-surface-raised p-4"
      aria-label="Отписване на актива"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey && e.key === 'Enter') {
          e.preventDefault();
          void submit();
        }
      }}
    >
      <div className="grid gap-x-4 sm:grid-cols-2">
        <div className="mb-3 flex flex-col gap-1">
          <label htmlFor="disposal-kind" className="text-xs text-fg-muted">
            Вид на отписването
          </label>
          <select
            id="disposal-kind"
            className={inputClass}
            value={v.kind}
            onChange={(e) => setV({ ...v, kind: e.target.value as DisposalKind })}
          >
            {(Object.keys(DISPOSAL_KIND_LABEL) as DisposalKind[]).map((k) => (
              <option key={k} value={k}>
                {DISPOSAL_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        <Field
          id="disposal-date"
          label="Дата на отписване"
          type="date"
          value={v.date}
          onChange={(e) => setV({ ...v, date: e.target.value })}
        />
        <div className="mb-3 flex flex-col gap-1">
          <label htmlFor="disposal-account" className="text-xs text-fg-muted">
            Сметка за балансовата стойност
          </label>
          <select
            id="disposal-account"
            className={inputClass}
            value={v.accountId}
            onChange={(e) => setV({ ...v, accountId: e.target.value })}
          >
            <option value="">— от настройките —</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
        <Field
          id="disposal-document"
          label="Документ"
          value={v.document}
          onChange={(e) => setV({ ...v, document: e.target.value })}
          hint="Фактура, протокол за брак или за липса."
        />
      </div>
      <section aria-live="polite" aria-label="Какво ще се осчетоводи" className="mb-3">
        {preview ? (
          <DisposalValuesView
            values={preview}
            month={`${v.date.slice(5, 7)}.${v.date.slice(0, 4)}`}
            accountLabel={accountLabel}
            assetAccount={assetAccount}
            depreciationAccount={depreciationAccount}
          />
        ) : previewError ? (
          <p className="text-sm text-negative">{previewError}</p>
        ) : (
          <p className="text-sm text-fg-muted">Въведете дата, за да видите статията.</p>
        )}
      </section>
      <ErrorText>{error}</ErrorText>
      <Button inline type="submit" disabled={busy}>
        {busy ? 'Отписване…' : 'Отпиши актива'} <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd>
      </Button>
    </form>
  );
}

/** Undoes the disposal (reverses its entry). */
export function UndoDisposal({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="mt-3">
      <ErrorText>{error}</ErrorText>
      <Button
        inline
        variant="secondary"
        type="button"
        disabled={busy}
        onClick={async () => {
          setError('');
          setBusy(true);
          const r = await undoAssetDisposal(id);
          setBusy(false);
          if (r.error !== undefined) setError(r.error);
          else router.refresh();
        }}
      >
        {busy ? 'Отмяна…' : 'Отмени отписването'}
      </Button>
    </div>
  );
}
