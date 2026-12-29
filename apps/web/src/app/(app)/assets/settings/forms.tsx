'use client';
import {
  ASSET_KIND_LABEL,
  TAX_CATEGORIES,
  TAX_CATEGORY_LABEL,
  TAX_START_LABEL,
  taxCategoryRoman,
  type AssetKind,
  type TaxCategory,
  type TaxStart,
} from '@kantora/domain';
import Link from '@/components/Link';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';
import { addAssetGroup, editAssetGroup, saveAssetPolicy } from '../../asset-actions';

type Option = { id: string; label: string };

export type GroupValues = {
  id: string;
  name: string;
  kind: AssetKind;
  assetAccountId: string;
  depreciationAccountId: string;
  expenseAccountId: string;
  taxCategory: TaxCategory | null;
  usefulLifeMonths: number | null;
  isActive: boolean;
};

function Select({
  id,
  label,
  hint,
  defaultValue,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  defaultValue: string;
  children: ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-fg-muted">
        {label}
      </label>
      <select
        id={id}
        name={id}
        className={inputClass}
        defaultValue={defaultValue}
        aria-describedby={hint ? `${id}-hint` : undefined}
      >
        {children}
      </select>
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-fg-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function AccountSelect({
  id,
  label,
  accounts,
  value,
}: {
  id: string;
  label: string;
  accounts: Option[];
  value: string;
}) {
  return (
    <Select id={id} label={label} defaultValue={value}>
      <option value="">— изберете —</option>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.label}
        </option>
      ))}
    </Select>
  );
}

/** New group, or a change of an existing one (`group` given). */
export function AssetGroupForm({
  accounts,
  group,
}: {
  accounts: Option[];
  group?: GroupValues | undefined;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const p = group ? `edit-` : 'group-';
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    const d = new FormData(e.currentTarget);
    const v = (k: string) => String(d.get(p + k) ?? '');
    const input = {
      name: v('name'),
      kind: v('kind') as AssetKind,
      assetAccountId: v('asset'),
      depreciationAccountId: v('depreciation'),
      expenseAccountId: v('expense'),
      taxCategory: v('category'),
      usefulLifeYears: v('life'),
    };
    const r = group
      ? await editAssetGroup(group.id, { ...input, isActive: d.get(p + 'active') === 'on' })
      : await addAssetGroup(input);
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setError('');
    if (group) router.push('/assets/settings');
    else form.current?.reset();
    router.refresh();
  }
  return (
    <form method="post" ref={form} onSubmit={onSubmit} noValidate>
      <ErrorText>{error}</ErrorText>
      <Field
        label="Наименование на групата"
        id={`${p}name`}
        required
        autoComplete="off"
        defaultValue={group?.name}
        autoFocus={group !== undefined}
      />
      <Select id={`${p}kind`} label="Вид" defaultValue={group?.kind ?? 'tangible'}>
        {(Object.keys(ASSET_KIND_LABEL) as AssetKind[]).map((k) => (
          <option key={k} value={k}>
            {ASSET_KIND_LABEL[k]}
          </option>
        ))}
      </Select>
      <AccountSelect
        id={`${p}asset`}
        label="Сметка на актива"
        accounts={accounts}
        value={group?.assetAccountId ?? ''}
      />
      <AccountSelect
        id={`${p}depreciation`}
        label="Сметка на натрупаната амортизация"
        accounts={accounts}
        value={group?.depreciationAccountId ?? ''}
      />
      <AccountSelect
        id={`${p}expense`}
        label="Сметка на разхода за амортизация"
        accounts={accounts}
        value={group?.expenseAccountId ?? ''}
      />
      <Select
        id={`${p}category`}
        label="Данъчна категория (ЗКПО, чл. 55)"
        hint="„Без“: активът не е данъчен амортизируем. Подразбира се за новите активи в групата; всеки актив може да има своя."
        defaultValue={group?.taxCategory ? String(group.taxCategory) : ''}
      >
        <option value="">— без категория —</option>
        {TAX_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {taxCategoryRoman(c)} — {TAX_CATEGORY_LABEL[c]}
          </option>
        ))}
      </Select>
      <Field
        label="Полезен живот, години (по подразбиране)"
        id={`${p}life`}
        inputMode="numeric"
        autoComplete="off"
        defaultValue={group?.usefulLifeMonths ? String(group.usefulLifeMonths / 12) : ''}
      />
      {group ? (
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" name={`${p}active`} defaultChecked={group.isActive} />
          Активна (неактивната група не се предлага за нови активи)
        </label>
      ) : null}
      <span className="flex items-center gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? 'Запис…' : group ? 'Запиши промените' : 'Добави група'}
        </Button>
        {group ? (
          <Link href="/assets/settings" className="text-sm text-accent underline">
            Отказ
          </Link>
        ) : null}
      </span>
    </form>
  );
}

export function AssetPolicyForm({
  accounts,
  value,
}: {
  accounts: Option[];
  value: {
    materialityThreshold: string | null;
    taxStart: TaxStart | null;
    disposalAccountId: string | null;
  };
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setSaved(false);
    const d = new FormData(e.currentTarget);
    const r = await saveAssetPolicy({
      materialityThreshold: String(d.get('policy-threshold') ?? ''),
      taxStart: String(d.get('policy-tax-start') ?? '') as TaxStart | '',
      disposalAccountId: String(d.get('policy-disposal') ?? ''),
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setError('');
    setSaved(true);
    router.refresh();
  }
  return (
    <form method="post" onSubmit={onSubmit} noValidate>
      <ErrorText>{error}</ErrorText>
      <Field
        label="Праг на същественост по счетоводната политика"
        id="policy-threshold"
        inputMode="decimal"
        autoComplete="off"
        hint="Данъчен актив е този над по-ниската от тази сума и прага по ЗКПО (чл. 50–51)."
        defaultValue={value.materialityThreshold?.replace('.', ',') ?? ''}
      />
      <Select
        id="policy-tax-start"
        label="Начало на данъчната амортизация (ЗКПО, чл. 58, ал. 1)"
        hint="Счетоводната винаги започва от месеца след въвеждането (СС 4, т. 6.1)."
        defaultValue={value.taxStart ?? ''}
      >
        <option value="">— изберете —</option>
        {(Object.keys(TAX_START_LABEL) as TaxStart[]).map((k) => (
          <option key={k} value={k}>
            {TAX_START_LABEL[k]}
          </option>
        ))}
      </Select>
      <AccountSelect
        id="policy-disposal"
        label="Сметка за балансовата стойност на отписаните активи"
        accounts={accounts}
        value={value.disposalAccountId ?? ''}
      />
      <span className="flex items-center gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? 'Запис…' : 'Запиши политиката'}
        </Button>
        {saved ? (
          <span role="status" className="text-sm text-positive">
            Записано.
          </span>
        ) : null}
      </span>
    </form>
  );
}
