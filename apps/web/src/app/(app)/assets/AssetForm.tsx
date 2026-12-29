'use client';
import {
  bookCurrencyOn,
  formatUsefulLife,
  TAX_BASIS_CATEGORY,
  TAX_BASIS_LABEL,
  TAX_CATEGORIES,
  TAX_CATEGORY_LABEL,
  taxCategoryRoman,
  type TaxBasis,
  type TaxCategory,
} from '@kantora/domain';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { Button, ErrorText, inputClass } from '@/components/ui';
import { addFixedAsset, editFixedAsset, type FixedAssetForm } from '../asset-actions';

export type GroupOption = {
  id: string;
  label: string;
  taxCategory: TaxCategory | null;
  usefulLifeMonths: number | null;
};

type Values = {
  inventoryNo: string;
  name: string;
  groupId: string;
  acquisitionDate: string;
  putInUseDate: string;
  cost: string;
  residualValue: string;
  usefulLifeMonths: string;
  taxCategory: string;
  taxBasis: TaxBasis;
  taxRate: string;
  document: string;
  counterpartyId: string;
};

/**
 * Registering or correcting an asset (ADR-0031). Choosing a group fills its default tax
 * category and useful life; Ctrl+Enter or Enter saves.
 */
export function AssetForm({
  groups,
  counterparties,
  initial,
  assetId,
}: {
  groups: GroupOption[];
  counterparties: { id: string; label: string }[];
  initial: Values;
  assetId?: string | undefined;
}) {
  const router = useRouter();
  const [v, setV] = useState<Values>(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Values) => (value: string) => setV((s) => ({ ...s, [k]: value }));

  function pickGroup(id: string) {
    const g = groups.find((x) => x.id === id);
    setV((s) => ({
      ...s,
      groupId: id,
      taxCategory: g ? (g.taxCategory ? String(g.taxCategory) : '') : s.taxCategory,
      taxBasis: g ? 'standard' : s.taxBasis,
      usefulLifeMonths: g?.usefulLifeMonths ? String(g.usefulLifeMonths) : s.usefulLifeMonths,
    }));
  }

  async function submit() {
    if (busy) return;
    setBusy(true);
    const input: FixedAssetForm = { ...v };
    const r = assetId ? await editFixedAsset(assetId, input) : await addFixedAsset(input);
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setError('');
    router.push('/assets');
    router.refresh();
  }

  const life = Number(v.usefulLifeMonths);
  const currency = /^\d{4}-\d{2}-\d{2}$/.test(v.acquisitionDate)
    ? bookCurrencyOn(v.acquisitionDate)
    : null;

  function field(id: string, label: string, control: ReactNode, hint?: string) {
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-xs text-fg-muted">
          {label}
        </label>
        {control}
        {hint ? (
          <p id={`${id}-hint`} className="text-xs text-fg-muted">
            {hint}
          </p>
        ) : null}
      </div>
    );
  }
  const text = (id: string, k: keyof Values, extra: Record<string, unknown> = {}) => (
    <input
      id={id}
      className={inputClass}
      value={v[k]}
      onChange={(e) => set(k)(e.target.value)}
      autoComplete="off"
      {...extra}
    />
  );

  return (
    <form
      method="post"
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
      noValidate
    >
      <ErrorText>{error}</ErrorText>
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        {field(
          'fa-group',
          'Група',
          <select
            id="fa-group"
            className={inputClass}
            value={v.groupId}
            onChange={(e) => pickGroup(e.target.value)}
            autoFocus
          >
            <option value="">— изберете —</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label}
              </option>
            ))}
          </select>,
        )}
        {field('fa-inventory', 'Инвентарен номер', text('fa-inventory', 'inventoryNo'))}
        <div className="sm:col-span-2">
          {field('fa-name', 'Наименование', text('fa-name', 'name'))}
        </div>
        {field(
          'fa-acquired',
          'Дата на придобиване',
          text('fa-acquired', 'acquisitionDate', { type: 'date' }),
        )}
        {field(
          'fa-in-use',
          'Въведен в употреба на',
          text('fa-in-use', 'putInUseDate', {
            type: 'date',
            'aria-describedby': 'fa-in-use-hint',
          }),
          'Празно: още не е в употреба и не се амортизира.',
        )}
        {field(
          'fa-cost',
          `Отчетна стойност${currency ? `, ${currency}` : ''}`,
          text('fa-cost', 'cost', { inputMode: 'decimal', 'aria-describedby': 'fa-cost-hint' }),
          'В лева за придобитите до 2025 г., в евро от 2026 г.',
        )}
        {field(
          'fa-residual',
          'Остатъчна стойност',
          text('fa-residual', 'residualValue', {
            inputMode: 'decimal',
            'aria-describedby': 'fa-residual-hint',
          }),
          'Празно: нула (СС 4, т. 4.2).',
        )}
        {field(
          'fa-life',
          'Полезен живот, месеци',
          text('fa-life', 'usefulLifeMonths', {
            inputMode: 'numeric',
            'aria-describedby': 'fa-life-hint',
          }),
          Number.isInteger(life) && life > 0 ? `= ${formatUsefulLife(life)}` : 'Например 36 = 3 г.',
        )}
        {field(
          'fa-category',
          'Данъчна категория (ЗКПО, чл. 55)',
          <select
            id="fa-category"
            className={inputClass}
            value={v.taxCategory}
            onChange={(e) => {
              const c = e.target.value;
              setV((s) => ({
                ...s,
                taxCategory: c,
                taxBasis: 'standard',
                taxRate: c ? s.taxRate : '',
              }));
            }}
          >
            <option value="">— без категория —</option>
            {TAX_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {taxCategoryRoman(c)} — {TAX_CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>,
        )}
        {v.taxCategory ? (
          <>
            {field(
              'fa-basis',
              'Максимална норма по',
              <select
                id="fa-basis"
                className={inputClass}
                value={v.taxBasis}
                onChange={(e) => set('taxBasis')(e.target.value)}
              >
                {(Object.keys(TAX_BASIS_LABEL) as TaxBasis[])
                  .filter((b) => {
                    const c = TAX_BASIS_CATEGORY[b];
                    return c === null || String(c) === v.taxCategory;
                  })
                  .map((b) => (
                    <option key={b} value={b}>
                      {TAX_BASIS_LABEL[b]}
                    </option>
                  ))}
              </select>,
            )}
            {field(
              'fa-rate',
              'Данъчна норма, %',
              text('fa-rate', 'taxRate', {
                inputMode: 'decimal',
                'aria-describedby': 'fa-rate-hint',
              }),
              v.taxCategory === '6'
                ? 'Задължително: 100 / години на правното ограничение, напр. 14,2857.'
                : 'Празно: максималната по ЗКПО, чл. 55.',
            )}
          </>
        ) : null}
        {field(
          'fa-document',
          'Документ за придобиване',
          text('fa-document', 'document', { placeholder: 'Фактура № … от …' }),
        )}
        {field(
          'fa-supplier',
          'Доставчик',
          <select
            id="fa-supplier"
            className={inputClass}
            value={v.counterpartyId}
            onChange={(e) => set('counterpartyId')(e.target.value)}
          >
            <option value="">— няма —</option>
            {counterparties.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>,
        )}
      </div>
      <Button type="submit" disabled={busy}>
        {busy ? 'Запис…' : assetId ? 'Запиши промените (Ctrl+Enter)' : 'Въведи актива (Ctrl+Enter)'}
      </Button>
    </form>
  );
}
