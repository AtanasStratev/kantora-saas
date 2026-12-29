'use client';
import { STOCK_METHOD_LABEL, STOCK_METHODS, type StockMethod } from '@kantora/domain';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, inputClass } from '@/components/ui';
import {
  annulStockMovementAction,
  saveStockItemAction,
  saveStockMethod,
  saveWarehouseAction,
} from '../stock-actions';

/** СС 2, т. 9.2: chosen once; fixed after the first movement. */
export function MethodForm({ current, fixed }: { current: StockMethod | null; fixed: boolean }) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    const r = await saveStockMethod(String(new FormData(e.currentTarget).get('method')));
    setBusy(false);
    if (r.error !== undefined) setError(r.error);
    else {
      setError('');
      router.refresh();
    }
  }
  if (fixed && current) {
    return (
      <div className="text-sm">
        <h2 className="mb-1 font-semibold">Метод за оценка при изписване</h2>
        <p>{STOCK_METHOD_LABEL[current]}</p>
        <p className="mt-1 text-xs text-fg-muted">
          По СС 2, т. 9.2. Има движения: методът вече не се сменя.
        </p>
      </div>
    );
  }
  return (
    <form method="post" onSubmit={onSubmit} noValidate>
      <fieldset disabled={fixed} className="mb-3 text-sm">
        <legend className="mb-2 font-semibold">Метод за оценка при изписване</legend>
        {STOCK_METHODS.map((m) => (
          <label key={m} className="mb-1 flex items-center gap-2">
            <input type="radio" name="method" value={m} defaultChecked={current === m} />
            {STOCK_METHOD_LABEL[m]}
          </label>
        ))}
        <p className="mt-1 text-xs text-fg-muted">
          По СС 2, т. 9.2.{' '}
          {fixed ? 'Има движения: методът вече не се сменя.' : 'След първото движение не се сменя.'}
        </p>
      </fieldset>
      <ErrorText>{error}</ErrorText>
      {!fixed ? (
        <Button type="submit" disabled={busy}>
          {busy ? 'Запис…' : 'Запиши метода'}
        </Button>
      ) : null}
    </form>
  );
}

export function WarehouseForm() {
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    setBusy(true);
    const r = await saveWarehouseAction({
      id: '',
      code: String(d.get('wh-code')),
      name: String(d.get('wh-name')),
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setError('');
    form.reset();
    router.refresh();
  }
  return (
    <form
      method="post"
      onSubmit={onSubmit}
      noValidate
      className="flex flex-wrap items-end gap-2 text-sm"
    >
      <div className="flex flex-col gap-1">
        <label htmlFor="wh-code">Код</label>
        <input
          id="wh-code"
          name="wh-code"
          className={`${inputClass} w-24`}
          maxLength={35}
          autoComplete="off"
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="wh-name">Наименование</label>
        <input
          id="wh-name"
          name="wh-name"
          className={`${inputClass} w-56`}
          maxLength={100}
          autoComplete="off"
        />
      </div>
      <Button inline type="submit" disabled={busy}>
        {busy ? 'Запис…' : 'Добави склад'}
      </Button>
      <div className="basis-full">
        <ErrorText>{error}</ErrorText>
      </div>
    </form>
  );
}

export type ItemFormValues = {
  id: string;
  code: string;
  name: string;
  inventoryType: string;
  uomCode: string;
  commodityCode: string;
  productGroup: string;
  accountId: string;
  isActive: boolean;
};

export function ItemForm({
  initial,
  inventoryTypes,
  accounts,
  uoms,
}: {
  initial: ItemFormValues | null;
  inventoryTypes: { code: string; name: string }[];
  accounts: { id: string; label: string }[];
  uoms: { code: string; name: string }[];
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const v = initial;
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    setBusy(true);
    const r = await saveStockItemAction({
      id: v?.id ?? '',
      code: String(d.get('it-code')),
      name: String(d.get('it-name')),
      inventoryType: String(d.get('it-type')) as '10',
      uomCode: String(d.get('it-uom')),
      commodityCode: String(d.get('it-cn')),
      productGroup: String(d.get('it-group')),
      accountId: String(d.get('it-account')),
      isActive: v ? d.get('it-active') === 'on' : true,
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setError('');
    if (v) router.push('/stock/items');
    else form.reset();
    router.refresh();
  }
  const row = (id: string, label: string, el: React.ReactNode, hint?: React.ReactNode) => (
    <div className="mb-3 flex flex-col gap-1 text-sm">
      <label htmlFor={id}>{label}</label>
      {el}
      {hint ? <span className="text-xs text-fg-muted">{hint}</span> : null}
    </div>
  );
  return (
    <form method="post" onSubmit={onSubmit} noValidate key={v?.id ?? 'new'}>
      {row(
        'it-code',
        'Код на артикула',
        <input
          id="it-code"
          name="it-code"
          className={inputClass}
          defaultValue={v?.code}
          maxLength={70}
          autoComplete="off"
          autoFocus={!!v}
        />,
      )}
      {row(
        'it-name',
        'Наименование',
        <input
          id="it-name"
          name="it-name"
          className={inputClass}
          defaultValue={v?.name}
          maxLength={256}
          autoComplete="off"
        />,
      )}
      {row(
        'it-type',
        'Вид запас (номенклатура на НАП)',
        <select
          id="it-type"
          name="it-type"
          className={inputClass}
          defaultValue={v?.inventoryType ?? '30'}
        >
          {inventoryTypes.map((t) => (
            <option key={t.code} value={t.code}>
              {t.code} {t.name}
            </option>
          ))}
        </select>,
      )}
      {row(
        'it-uom',
        'Мярка (код на НАП)',
        <input
          id="it-uom"
          name="it-uom"
          className={inputClass}
          defaultValue={v?.uomCode}
          list="it-uoms"
          maxLength={9}
          autoComplete="off"
          placeholder="напр. H87 (бройка), KGM (килограм)"
        />,
        <>
          Пълният списък е в{' '}
          <a
            className="text-accent underline"
            href="/parameters/saft?kind=uom"
            target="_blank"
            rel="noreferrer"
          >
            номенклатурите на НАП
          </a>
          .
        </>,
      )}
      <datalist id="it-uoms">
        {uoms.map((u) => (
          <option key={u.code} value={u.code}>
            {u.name}
          </option>
        ))}
      </datalist>
      {row(
        'it-cn',
        'Код по Комбинираната номенклатура',
        <input
          id="it-cn"
          name="it-cn"
          className={inputClass}
          defaultValue={v?.commodityCode ?? '0'}
          inputMode="numeric"
          maxLength={8}
          autoComplete="off"
        />,
        '8 цифри; 0, ако кодът не съществува в номенклатурата (бележка на НАП към MF.P.6).',
      )}
      {row(
        'it-group',
        'Група (по желание)',
        <input
          id="it-group"
          name="it-group"
          className={inputClass}
          defaultValue={v?.productGroup}
          maxLength={70}
          autoComplete="off"
        />,
      )}
      {row(
        'it-account',
        'Сметка на запаса',
        <select
          id="it-account"
          name="it-account"
          className={inputClass}
          defaultValue={v?.accountId ?? ''}
        >
          <option value="">— изберете —</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>,
      )}
      {v ? (
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" name="it-active" defaultChecked={v.isActive} /> Активен
        </label>
      ) : null}
      <ErrorText>{error}</ErrorText>
      <span className="flex items-center gap-3">
        <Button inline type="submit" disabled={busy}>
          {busy ? 'Запис…' : v ? 'Запиши промените' : 'Добави артикул'}
        </Button>
        {v ? (
          <a className="text-sm text-accent underline" href="/stock/items">
            Откажи
          </a>
        ) : null}
      </span>
    </form>
  );
}

/** ЗСч чл. 8: annulment by reversal, after a typed confirmation. */
export function AnnulMovementButton({ id, title }: { id: string; title: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span className="inline-flex items-center gap-2">
      <ConfirmDialog
        trigger={
          <button
            type="button"
            className="rounded border border-negative px-3 py-1.5 text-sm text-negative"
          >
            Анулирай движението
          </button>
        }
        title={`Анулиране: ${title}`}
        description="Статията на движението (ако има) се сторнира на същата дата, а количествата излизат от наличността. Номерът остава зает. Това не може да се върне; вярното движение се въвежда наново."
        confirmLabel="Анулирай"
        typeToConfirm="анулирай"
        onConfirm={() => {
          void annulStockMovementAction(id).then((r) => {
            if (r.error !== undefined) setError(r.error);
            else {
              setError('');
              router.refresh();
            }
          });
        }}
      />
      {error ? (
        <span role="alert" className="text-sm text-negative">
          {error}
        </span>
      ) : null}
    </span>
  );
}
