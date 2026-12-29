'use client';
import { formatAmount } from '@kantora/domain';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, Field, Kbd, inputClass } from '@/components/ui';
import {
  addAdjustment,
  addLoss,
  postTax,
  removeAdjustment,
  removeLoss,
  revokeTax,
  type OpeningLossForm,
  type TaxAdjustmentForm,
} from '../../tax-actions';

type Option = { id: string; label: string };

function Select({
  id,
  label,
  value,
  onChange,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-fg-muted">
        {label}
      </label>
      <select
        id={id}
        className={inputClass}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {children}
      </select>
    </div>
  );
}

const EMPTY_ADJ: TaxAdjustmentForm = {
  direction: 'increase',
  difference: 'permanent',
  amount: '',
  legalBasis: '',
  description: '',
};

export function AdjustmentForm() {
  const router = useRouter();
  const [v, setV] = useState<TaxAdjustmentForm>(EMPTY_ADJ);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit() {
    setBusy(true);
    const r = await addAdjustment(v);
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setError('');
    setV(EMPTY_ADJ);
    router.refresh();
  }
  return (
    <form
      method="post"
      className="rounded border border-line bg-surface-raised p-4"
      aria-label="Нова корекция"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-x-4 sm:grid-cols-2">
        <Select
          id="adj-direction"
          label="Вид"
          value={v.direction}
          onChange={(x) => setV({ ...v, direction: x as TaxAdjustmentForm['direction'] })}
        >
          <option value="increase">Увеличение</option>
          <option value="decrease">Намаление</option>
        </Select>
        <Select
          id="adj-difference"
          label="Разлика"
          value={v.difference}
          onChange={(x) => setV({ ...v, difference: x as TaxAdjustmentForm['difference'] })}
        >
          <option value="permanent">Постоянна (ЗКПО, чл. 23)</option>
          <option value="temporary">Временна (ЗКПО, чл. 24)</option>
          <option value="other">Друго (ЗКПО, чл. 22, т. 3)</option>
        </Select>
        <Field
          id="adj-basis"
          label="Основание"
          value={v.legalBasis}
          onChange={(e) => setV({ ...v, legalBasis: e.target.value })}
          hint="Например „ЗКПО, чл. 26, т. 1“."
        />
        <Field
          id="adj-amount"
          label="Сума"
          inputMode="decimal"
          value={v.amount}
          onChange={(e) => setV({ ...v, amount: e.target.value })}
        />
        <div className="sm:col-span-2">
          <Field
            id="adj-description"
            label="Описание"
            value={v.description}
            onChange={(e) => setV({ ...v, description: e.target.value })}
          />
        </div>
      </div>
      <ErrorText>{error}</ErrorText>
      <Button inline type="submit" disabled={busy}>
        Добави корекцията <Kbd>Enter</Kbd>
      </Button>
    </form>
  );
}

const EMPTY_LOSS: OpeningLossForm = { year: '', amount: '', usedBefore: '', note: '' };

export function LossForm() {
  const router = useRouter();
  const [v, setV] = useState<OpeningLossForm>(EMPTY_LOSS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit() {
    setBusy(true);
    const r = await addLoss(v);
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setError('');
    setV(EMPTY_LOSS);
    router.refresh();
  }
  return (
    <form
      method="post"
      className="rounded border border-line bg-surface-raised p-4"
      aria-label="Загуба от минала година"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-x-4 sm:grid-cols-3">
        <Field
          id="loss-year"
          label="Година на загубата"
          inputMode="numeric"
          value={v.year}
          onChange={(e) => setV({ ...v, year: e.target.value })}
        />
        <Field
          id="loss-amount"
          label="Данъчна загуба"
          inputMode="decimal"
          value={v.amount}
          onChange={(e) => setV({ ...v, amount: e.target.value })}
          hint="В лева за годините до 2025 г."
        />
        <Field
          id="loss-used"
          label="Приспаднато досега"
          inputMode="decimal"
          value={v.usedBefore}
          onChange={(e) => setV({ ...v, usedBefore: e.target.value })}
        />
        <div className="sm:col-span-3">
          <Field
            id="loss-note"
            label="Бележка"
            value={v.note}
            onChange={(e) => setV({ ...v, note: e.target.value })}
            hint="Например в кои декларации е приспадана."
          />
        </div>
      </div>
      <ErrorText>{error}</ErrorText>
      <Button inline type="submit" disabled={busy}>
        Добави загубата <Kbd>Enter</Kbd>
      </Button>
    </form>
  );
}

export function RemoveButton({
  kind,
  id,
  label,
}: {
  kind: 'adjustment' | 'loss';
  id: string;
  label: string;
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span>
      <Button
        inline
        variant="secondary"
        type="button"
        aria-label={`Премахни ${label}`}
        onClick={async () => {
          const r = await (kind === 'adjustment' ? removeAdjustment(id) : removeLoss(id));
          setError(r.error ?? '');
          router.refresh();
        }}
      >
        Премахни
      </Button>
      <ErrorText>{error}</ErrorText>
    </span>
  );
}

export function PostTaxForm({
  accounts,
  tax,
  currency,
  expenseAccountId,
  payableAccountId,
  locked,
}: {
  accounts: Option[];
  tax: string;
  currency: string;
  expenseAccountId: string | null;
  payableAccountId: string | null;
  locked: boolean;
}) {
  const router = useRouter();
  const [e, setE] = useState(expenseAccountId ?? '');
  const [p, setP] = useState(payableAccountId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const taxed = tax !== '0.00';
  async function submit() {
    setBusy(true);
    const r = await postTax(e, p);
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setError('');
    router.refresh();
  }
  return (
    <form
      method="post"
      className="mb-6 rounded border border-line bg-surface-raised p-4"
      aria-label="Запис на данъчния резултат"
      onSubmit={(ev) => {
        ev.preventDefault();
        void submit();
      }}
      onKeyDown={(ev) => {
        if (ev.ctrlKey && ev.key === 'Enter') {
          ev.preventDefault();
          void submit();
        }
      }}
    >
      {taxed ? (
        <div className="grid gap-x-4 sm:grid-cols-2">
          <Select
            id="tax-expense"
            label="Сметка за разхода за данък (Дт)"
            value={e}
            onChange={setE}
          >
            <option value="">— изберете —</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
          <Select id="tax-payable" label="Сметка за задължението (Кт)" value={p} onChange={setP}>
            <option value="">— изберете —</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
      <p className="mb-3 text-sm text-fg-muted">
        {taxed
          ? `Статия за ${formatAmount(tax)} ${currency} към 31.12. Запишете данъка преди годишното приключване, за да влезе в резултата.`
          : 'Данъкът е нула: записва се само резултатът, без статия. Така загубата се пренася в следващите години.'}
        {locked ? ' Декември е заключен.' : ''}
      </p>
      <ErrorText>{error}</ErrorText>
      <Button inline type="submit" disabled={busy || locked}>
        {busy ? 'Записване…' : 'Запиши данъчния резултат'} <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd>
      </Button>
    </form>
  );
}

export function RevokeTax({ locked }: { locked: boolean }) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <div className="mt-3">
      <ConfirmDialog
        trigger={
          <Button inline variant="secondary" disabled={locked}>
            Отмени записа…
          </Button>
        }
        title="Отмяна на данъчния резултат"
        description="Статията за данъка (ако има) се сторнира към същата дата. Корекциите и загубите отново могат да се променят."
        confirmLabel="Отмени записа"
        onConfirm={() =>
          void revokeTax().then((r) => {
            setError(r.error ?? '');
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
