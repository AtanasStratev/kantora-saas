'use client';
import { SAFT_GROUP_STATUS_LABEL } from '@kantora/domain';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';
import { saveSaftProfile, type SaftProfileInput } from '../saft-actions';

type Option = { code: string; name: string };

function Select({
  id,
  label,
  value,
  onChange,
  options,
  empty,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Option[];
  empty?: string;
  hint?: string;
}) {
  return (
    <div className="mb-3 flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-fg-muted">
        {label}
      </label>
      <select
        id={id}
        name={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={inputClass}
        aria-describedby={hint ? `${id}-hint` : undefined}
      >
        {empty !== undefined ? <option value="">{empty}</option> : null}
        {options.map((o) => (
          <option key={o.code} value={o.code}>
            {o.name}
          </option>
        ))}
      </select>
      {hint ? (
        <span id={`${id}-hint`} className="text-xs text-fg-muted">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The company's data for the Header of the file (ADR-0057): address, contact person and
 * group. The EIK, name, VAT number and bank accounts come from the company itself.
 */
export function SaftProfileForm({
  initial,
  regions,
  countries,
  canEdit,
}: {
  initial: SaftProfileInput;
  regions: Option[];
  countries: Option[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof SaftProfileInput) => (value: string) => setV({ ...v, [k]: value });
  const bind = (k: keyof SaftProfileInput) => ({
    value: String(v[k] ?? ''),
    onChange: (e: { target: { value: string } }) => set(k)(e.target.value),
    disabled: !canEdit,
  });
  const inGroup = v.groupStatus === '3' || v.groupStatus === '4';

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setSaved(false);
    const r = await saveSaftProfile(v);
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setSaved(true);
    router.refresh();
  }

  return (
    <form method="post" onSubmit={onSubmit} noValidate>
      <ErrorText>{error}</ErrorText>
      <fieldset className="mb-2 grid gap-x-4 sm:grid-cols-2" disabled={!canEdit}>
        <legend className="mb-2 text-sm font-semibold">Адрес на управление</legend>
        <Field label="Населено място" id="saft-city" required maxLength={35} {...bind('city')} />
        <Field label="Пощенски код" id="saft-postal" maxLength={18} {...bind('postalCode')} />
        <Field label="Улица" id="saft-street" maxLength={70} {...bind('street')} />
        <Field label="Номер" id="saft-number" maxLength={18} {...bind('number')} />
        <Select
          id="saft-region"
          label="Област"
          value={v.region}
          onChange={set('region')}
          options={regions}
          empty="не е посочена"
        />
      </fieldset>
      <fieldset className="mb-2 grid gap-x-4 sm:grid-cols-2" disabled={!canEdit}>
        <legend className="mb-2 text-sm font-semibold">Лице за контакт</legend>
        <Field
          label="Име"
          id="saft-first"
          required
          maxLength={35}
          autoComplete="off"
          {...bind('contactFirstName')}
        />
        <Field
          label="Фамилия"
          id="saft-last"
          required
          maxLength={70}
          autoComplete="off"
          {...bind('contactLastName')}
        />
        <Field
          label="Телефон"
          id="saft-phone"
          type="tel"
          required
          maxLength={18}
          autoComplete="off"
          {...bind('contactPhone')}
        />
        <Field
          label="Имейл"
          id="saft-email"
          type="email"
          required
          maxLength={70}
          autoComplete="off"
          {...bind('contactEmail')}
        />
      </fieldset>
      <fieldset className="mb-2 grid gap-x-4 sm:grid-cols-2" disabled={!canEdit}>
        <legend className="mb-2 text-sm font-semibold">Група предприятия</legend>
        <Select
          id="saft-group"
          label="Част от група ли е фирмата"
          value={v.groupStatus}
          onChange={set('groupStatus')}
          options={Object.entries(SAFT_GROUP_STATUS_LABEL).map(([code, name]) => ({
            code,
            name: `${code} — ${name}`,
          }))}
          hint="Крайното предприятие майка се определя по счетоводните стандарти на фирмата."
        />
        {inGroup ? (
          <Select
            id="saft-parent-kind"
            label="Крайното предприятие майка е"
            value={v.parentKind}
            onChange={set('parentKind')}
            options={[
              { code: 'bg', name: 'българско' },
              { code: 'foreign', name: 'чуждестранно' },
            ]}
          />
        ) : null}
        {inGroup && v.parentKind === 'bg' ? (
          <>
            <Field
              label="Наименование на предприятието майка"
              id="saft-parent-bg"
              maxLength={70}
              {...bind('parentNameBg')}
            />
            <Field
              label="ЕИК на предприятието майка"
              id="saft-parent-eik"
              inputMode="numeric"
              maxLength={13}
              {...bind('parentEikBg')}
            />
          </>
        ) : null}
        {inGroup && v.parentKind === 'foreign' ? (
          <>
            <Field
              label="Наименование на кирилица"
              id="saft-parent-foreign"
              maxLength={70}
              {...bind('parentNameForeign')}
            />
            <Field
              label="Наименование на латиница"
              id="saft-parent-latin"
              maxLength={70}
              {...bind('parentNameForeignLatin')}
            />
            <Select
              id="saft-parent-country"
              label="Държава"
              value={v.parentCountry}
              onChange={set('parentCountry')}
              options={countries}
              empty="изберете"
            />
          </>
        ) : null}
      </fieldset>
      {canEdit ? (
        <>
          <Button type="submit" disabled={busy}>
            {busy ? 'Запис…' : 'Запиши данните'}
          </Button>
          {saved ? (
            <span role="status" className="ml-2 text-sm text-positive">
              Записано.
            </span>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-fg-muted">Данните се променят от управител на кантората.</p>
      )}
    </form>
  );
}
