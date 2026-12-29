'use client';
import {
  CHARGE_BASIS_GROUND,
  CHARGE_BASIS_LABEL,
  formatAmount,
  formatDate,
  isAcquisition,
  lineVat,
  parseAmount,
  parseQuickDate,
  protocolDates,
  PROTOCOL_TREATMENTS,
  TREATMENT_LABEL,
  VAT_CHARGE_BASES,
  vatTotals,
  type PeriodContext,
  type ProtocolTreatment,
  type VatChargeBasis,
} from '@kantora/domain';
import Link from '@/components/Link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { Button, ErrorText, Kbd, inputClass } from '@/components/ui';
import { monthLabel, monthsFrom } from '@/lib/months';
import { saveVatProtocol } from '../../../vat-actions';

type Option = { id: string; label: string };
type Param = { key: string; value: string; from: string; to: string | null; source: string };
type Original = {
  id: string;
  number: string;
  issueDate: string;
  counterpartyId: string;
  basis: VatChargeBasis;
  supplierDocNumber: string | null;
  supplierDocDate: string | null;
};
type Mode = 'new' | 'increase' | 'decrease';
type Row = {
  accountId: string;
  description: string;
  quantity: string;
  unit: string;
  net: string;
  treatment: ProtocolTreatment;
  rateKey: string;
};
const STANDARD = 'vat_rate_standard';
const ZERO = 'vat_rate_zero';
const emptyRow = (exempt: boolean, from?: Row): Row => ({
  accountId: '',
  description: '',
  quantity: '',
  unit: from?.unit ?? '',
  net: '',
  treatment: exempt ? 'no_credit' : (from?.treatment ?? 'full_credit'),
  rateKey: exempt ? ZERO : (from?.rateKey ?? STANDARD),
});
const money = (t: string) => {
  const r = parseAmount(t);
  return r.ok ? r.value : null;
};
const quantityOf = (t: string) => t.trim().replace(/\s/g, '').replace(',', '.');

/**
 * A protocol by чл. 117, keyboard first like VatDocumentForm: Tab, type-ahead selects,
 * Ctrl+Enter posts. The company computes the tax, so the VAT is not typed. The form shows when
 * the tax is chargeable and for which month; the database computes it again on posting.
 */
export function ProtocolForm({
  accounts,
  suppliers,
  params,
  originals,
  period,
  defaultDate,
}: {
  accounts: (Option & { unit: string | null })[];
  suppliers: (Option & { isEu: boolean; isBg: boolean })[];
  params: Param[];
  originals: Original[];
  period: PeriodContext;
  defaultDate: string;
}) {
  const router = useRouter();
  const [basis, setBasis] = useState<VatChargeBasis>('acquisition');
  const [mode, setMode] = useState<Mode>('new');
  const [originalId, setOriginalId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [issueText, setIssueText] = useState(formatDate(defaultDate));
  const [eventText, setEventText] = useState('');
  const [docNumber, setDocNumber] = useState('');
  const [docDateText, setDocDateText] = useState('');
  const [advance, setAdvance] = useState(false);
  const [ground, setGround] = useState('');
  const [creditMonth, setCreditMonth] = useState('');
  const [rows, setRows] = useState<Row[]>([emptyRow(false)]);
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [done, setDone] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const exempt = basis === 'acquisition_exempt';
  const change = mode !== 'new';
  const issue = parseQuickDate(issueText, period);
  const event = eventText.trim() ? parseQuickDate(eventText, period) : issue;
  const docDate = docDateText.trim() ? parseQuickDate(docDateText, period) : null;
  const eventDate = event.ok ? event.value : null;
  const valid = useMemo(
    () =>
      eventDate ? params.filter((r) => r.from <= eventDate && (!r.to || eventDate <= r.to)) : [],
    [params, eventDate],
  );
  const rates = valid.filter((r) => r.key.startsWith('vat_rate_'));
  const param = (key: string) => valid.find((r) => r.key === key)?.value;
  const issueDays = param('vat_protocol_issue_days');
  const chargeableDay = param('vat_acquisition_chargeable_day');
  const dates =
    issue.ok && eventDate && issueDays && chargeableDay && (!docDate || docDate.ok)
      ? protocolDates(
          {
            basis,
            taxEventDate: eventDate,
            issueDate: issue.value,
            supplierDocDate: docDate?.ok ? docDate.value : null,
            supplierDocAdvance: advance,
            isChange: change,
          },
          { issueDays: Number(issueDays), chargeableDay: Number(chargeableDay) },
        )
      : null;
  // чл. 72, ал. 1: the month of the charge or one of the 12 after the tax became chargeable.
  const creditMonths =
    dates && !dates.late && !dates.early
      ? monthsFrom(dates.chargeMonth, 13).filter(
          (m) =>
            m === dates.chargeMonth || m <= (monthsFrom(dates.chargeableDate, 13).at(-1) ?? ''),
        )
      : [];
  const credit = creditMonths.includes(creditMonth) ? creditMonth : '';

  const computed = rows.map((r) => {
    const net = money(r.net);
    const pct = param(r.rateKey);
    return { ...r, netV: net, vatV: net && pct !== undefined ? lineVat(net, pct) : null };
  });
  const filled = computed.filter((r) => r.accountId || r.net);
  const totals = vatTotals(
    filled.filter((r) => r.netV).map((r) => ({ net: r.netV as string, vat: r.vatV ?? '0.00' })),
  );
  const supplier = suppliers.find((s) => s.id === supplierId);
  const supplierHint = !supplier
    ? ''
    : isAcquisition(basis) && !supplier.isEu
      ? 'При ВОП доставчикът трябва да има ДДС номер от друга държава от ЕС.'
      : basis === 'foreign_supplier' && supplier.isBg
        ? 'По картона си доставчикът е от България.'
        : '';
  const update = (i: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));

  async function submit() {
    setError('');
    setProblems([]);
    setDone(null);
    if (!issue.ok) return setError(`Дата на протокола: ${issue.error}`);
    if (!event.ok) return setError(`Дата на данъчното събитие: ${event.error}`);
    if (docDate && !docDate.ok) return setError(`Дата на фактурата: ${docDate.error}`);
    const bad = filled.findIndex((r) => !r.netV || r.vatV === null);
    if (bad >= 0) return setError(`Ред ${bad + 1}: невалидна сума или ставка.`);
    setBusy(true);
    const r = await saveVatProtocol({
      basis,
      mode,
      originalId: change ? originalId : '',
      issueDate: issue.value,
      taxEventDate: event.value,
      counterpartyId: supplierId,
      supplierDocNumber: docNumber,
      supplierDocDate: docDate?.ok ? docDate.value : '',
      supplierDocAdvance: advance,
      ground,
      creditMonth: credit,
      lines: filled.map((x) => ({
        accountId: x.accountId,
        description: x.description,
        quantity: quantityOf(x.quantity),
        unit: x.unit,
        net: x.netV as string,
        treatment: x.treatment,
        rateKey: x.rateKey,
        vat: x.vatV as string,
      })),
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      setProblems('problems' in r && r.problems ? r.problems : []);
      return;
    }
    setDone({
      id: r.documentId,
      text: `Протокол № ${r.number} е осчетоводен: ${
        r.chargeEntryNumber
          ? `статии № ${r.entryNumber} и № ${r.chargeEntryNumber}`
          : `статия № ${r.entryNumber}`
      }, данък за ${monthLabel(r.chargeMonth)}.`,
    });
    setDocNumber('');
    setDocDateText('');
    setRows([emptyRow(exempt)]);
    router.refresh();
  }

  const field = 'flex flex-col gap-1 text-xs text-fg-muted';
  return (
    <div
      onKeyDown={(e) => {
        if (e.ctrlKey && e.key === 'Enter') {
          e.preventDefault();
          void submit();
        }
      }}
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <div className={`${field} sm:col-span-2`}>
          <label htmlFor="prot-basis">Какво е получено</label>
          <select
            id="prot-basis"
            className={inputClass}
            value={basis}
            autoFocus
            onChange={(e) => {
              const b = e.target.value as VatChargeBasis;
              setBasis(b);
              setOriginalId('');
              if ((b === 'acquisition_exempt') !== exempt) {
                setRows((rs) =>
                  rs.map((r) => ({
                    ...r,
                    treatment: exempt ? 'full_credit' : 'no_credit',
                    rateKey: exempt ? STANDARD : ZERO,
                  })),
                );
              }
            }}
          >
            {VAT_CHARGE_BASES.map((b) => (
              <option key={b} value={b}>
                {CHARGE_BASIS_LABEL[b]}
              </option>
            ))}
          </select>
        </div>
        <div className={field}>
          <label htmlFor="prot-mode">Вид на протокола</label>
          <select
            id="prot-mode"
            className={inputClass}
            value={mode}
            onChange={(e) => setMode(e.target.value as Mode)}
          >
            <option value="new">За доставка</option>
            <option value="increase">Увеличение на предишен (чл. 117, ал. 4)</option>
            <option value="decrease">Намаление на предишен (чл. 117, ал. 4)</option>
          </select>
        </div>
        {change ? (
          <div className={field}>
            <label htmlFor="prot-original">Към протокол</label>
            <select
              id="prot-original"
              className={inputClass}
              value={originalId}
              onChange={(e) => {
                const o = originals.find((x) => x.id === e.target.value);
                setOriginalId(e.target.value);
                if (o) {
                  setSupplierId(o.counterpartyId);
                  setDocNumber(o.supplierDocNumber ?? '');
                  setDocDateText(o.supplierDocDate ? formatDate(o.supplierDocDate) : '');
                }
              }}
            >
              <option value="">— изберете —</option>
              {originals
                .filter((o) => o.basis === basis)
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    № {o.number} от {formatDate(o.issueDate)}
                  </option>
                ))}
            </select>
          </div>
        ) : null}
        <div className={field}>
          <label htmlFor="prot-supplier">Доставчик</label>
          <select
            id="prot-supplier"
            className={inputClass}
            value={supplierId}
            disabled={change}
            aria-describedby={supplierHint ? 'prot-supplier-hint' : undefined}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            <option value="">— изберете —</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          {supplierHint ? (
            <span id="prot-supplier-hint" className="text-warning">
              {supplierHint}
            </span>
          ) : null}
        </div>
        <label className={field}>
          Фактура на доставчика, номер
          <input
            className={inputClass}
            value={docNumber}
            maxLength={50}
            onChange={(e) => setDocNumber(e.target.value)}
          />
        </label>
        <label className={field}>
          Фактура на доставчика, дата
          <input
            className={`${inputClass} tabular-nums`}
            value={docDateText}
            aria-invalid={docDate && !docDate.ok ? true : undefined}
            onChange={(e) => setDocDateText(e.target.value)}
            onBlur={() => docDate?.ok && setDocDateText(formatDate(docDate.value))}
          />
        </label>
        <label className={field}>
          {change ? 'Дата на изменението' : 'Дата на данъчното събитие (доставката)'}
          <input
            className={`${inputClass} tabular-nums`}
            value={eventText}
            placeholder={issue.ok ? formatDate(issue.value) : ''}
            aria-invalid={event.ok ? undefined : true}
            onChange={(e) => setEventText(e.target.value)}
            onBlur={() => eventText.trim() && event.ok && setEventText(formatDate(event.value))}
          />
        </label>
        <label className={field}>
          Дата на протокола
          <input
            className={`${inputClass} tabular-nums`}
            value={issueText}
            aria-invalid={issue.ok ? undefined : true}
            onChange={(e) => setIssueText(e.target.value)}
            onBlur={() => issue.ok && setIssueText(formatDate(issue.value))}
          />
        </label>
        {creditMonths.length && !exempt ? (
          <div className={field}>
            <label htmlFor="prot-credit">Данъчен кредит за месец (чл. 72)</label>
            <select
              id="prot-credit"
              className={inputClass}
              value={credit || creditMonths[0]}
              onChange={(e) => setCreditMonth(e.target.value)}
            >
              {creditMonths.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <label className={`${field} sm:col-span-2`}>
          {change ? 'Основание за новия протокол' : 'Основание за начисляване (ако е различно)'}
          <input
            className={inputClass}
            value={ground}
            maxLength={300}
            placeholder={change ? 'напр. търговска отстъпка' : CHARGE_BASIS_GROUND[basis]}
            onChange={(e) => setGround(e.target.value)}
          />
        </label>
        {isAcquisition(basis) && !change ? (
          <label className="flex items-center gap-2 self-end py-1.5 text-sm">
            <input
              type="checkbox"
              checked={advance}
              onChange={(e) => setAdvance(e.target.checked)}
            />
            Фактурата е за авансово плащане
          </label>
        ) : null}
      </div>

      {dates ? (
        <p
          className={`mb-4 rounded border px-3 py-2 text-sm ${dates.late || dates.early ? 'border-warning' : 'border-line'}`}
          data-testid="protocol-dates"
        >
          {dates.early ? (
            <span className="text-warning">
              Данъкът още не е изискуем: става на {formatDate(dates.chargeableDate)}.{' '}
              {isAcquisition(basis) && !change && !docDate
                ? 'Ако доставчикът е издал фактура, въведете датата ѝ. Без фактура протоколът се издава на тази дата или след нея.'
                : 'Протоколът се издава на тази дата или след нея.'}
            </span>
          ) : (
            <>
              Данъкът е изискуем на {formatDate(dates.chargeableDate)}. Срокът за протокола е до{' '}
              {formatDate(dates.dueDate)}. Данъкът се начислява за{' '}
              <strong>{monthLabel(dates.chargeMonth)}</strong>.
            </>
          )}
          {dates.late ? (
            <span className="block text-warning">
              Протоколът е след срока, затова данъкът е за месеца, в който е станал изискуем, а не
              за месеца на издаване.
            </span>
          ) : null}
        </p>
      ) : null}
      {eventDate && rates.length === 0 ? (
        <p role="alert" className="mb-3 text-sm text-warning">
          Няма въведени ставки на ДДС от официален източник за {formatDate(eventDate)}.
        </p>
      ) : null}

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm" aria-label="Редове на протокола">
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className="w-8 px-1 py-1 text-right font-normal">№</th>
              <th className="min-w-44 px-1 py-1 font-normal">Разход или актив</th>
              <th className="min-w-40 px-1 py-1 font-normal">Стока или услуга</th>
              <th className="w-20 px-1 py-1 text-right font-normal">Кол-во</th>
              <th className="w-16 px-1 py-1 font-normal">Мярка</th>
              <th className="w-28 px-1 py-1 text-right font-normal">Данъчна основа</th>
              <th className="w-44 px-1 py-1 font-normal">Данъчен кредит</th>
              <th className="w-24 px-1 py-1 font-normal">Ставка</th>
              <th className="w-24 px-1 py-1 text-right font-normal">ДДС</th>
            </tr>
          </thead>
          <tbody>
            {computed.map((r, i) => (
              <tr key={i} className="border-b border-line">
                <td className="px-1 py-1 text-right text-xs text-fg-muted tabular-nums">{i + 1}</td>
                <td className="px-1 py-1">
                  <select
                    aria-label={`Ред ${i + 1}, сметка`}
                    className={`${inputClass} w-full`}
                    value={r.accountId}
                    onChange={(e) => {
                      // The account's quantities are in one unit (ADR-0066).
                      const unit = accounts.find((a) => a.id === e.target.value)?.unit;
                      update(i, { accountId: e.target.value, ...(unit ? { unit } : {}) });
                    }}
                  >
                    <option value="">—</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-1 py-1">
                  <input
                    aria-label={`Ред ${i + 1}, стока или услуга`}
                    className={`${inputClass} w-full`}
                    value={r.description}
                    maxLength={500}
                    onChange={(e) => update(i, { description: e.target.value })}
                  />
                </td>
                <td className="px-1 py-1">
                  <input
                    aria-label={`Ред ${i + 1}, количество`}
                    inputMode="decimal"
                    className={`${inputClass} w-full text-right tabular-nums`}
                    value={r.quantity}
                    onChange={(e) => update(i, { quantity: e.target.value })}
                  />
                </td>
                <td className="px-1 py-1">
                  <input
                    aria-label={`Ред ${i + 1}, мярка`}
                    className={`${inputClass} w-full`}
                    value={r.unit}
                    maxLength={20}
                    onChange={(e) => update(i, { unit: e.target.value })}
                  />
                </td>
                <td className="px-1 py-1">
                  <input
                    aria-label={`Ред ${i + 1}, данъчна основа`}
                    inputMode="decimal"
                    className={`${inputClass} w-full text-right tabular-nums`}
                    value={r.net}
                    aria-invalid={r.net && !r.netV ? true : undefined}
                    onChange={(e) => update(i, { net: e.target.value })}
                    onBlur={() => r.netV && update(i, { net: formatAmount(r.netV) })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.ctrlKey && i === rows.length - 1) {
                        e.preventDefault();
                        setRows((rs) => [...rs, emptyRow(exempt, r)]);
                      }
                    }}
                  />
                </td>
                <td className="px-1 py-1">
                  <select
                    aria-label={`Ред ${i + 1}, данъчен кредит`}
                    className={`${inputClass} w-full`}
                    value={r.treatment}
                    disabled={exempt}
                    onChange={(e) => update(i, { treatment: e.target.value as ProtocolTreatment })}
                  >
                    {PROTOCOL_TREATMENTS.map((t) => (
                      <option key={t} value={t}>
                        {TREATMENT_LABEL[t]}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-1 py-1">
                  <select
                    aria-label={`Ред ${i + 1}, ставка`}
                    className={`${inputClass} w-full`}
                    value={r.rateKey}
                    disabled={exempt}
                    onChange={(e) => update(i, { rateKey: e.target.value })}
                  >
                    {rates.map((v) => (
                      <option key={v.key} value={v.key} title={v.source}>
                        {v.value.replace('.', ',')} %
                      </option>
                    ))}
                  </select>
                </td>
                <td
                  className="px-2 py-1 text-right tabular-nums"
                  data-testid={`protocol-vat-${i + 1}`}
                >
                  {r.vatV ? formatAmount(r.vatV) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td colSpan={5} className="px-1 py-2 text-right">
                Общо
              </td>
              <td className="px-2 py-2 text-right tabular-nums" data-testid="protocol-net">
                {formatAmount(totals.net)}
              </td>
              <td colSpan={2} />
              <td className="px-2 py-2 text-right tabular-nums" data-testid="protocol-vat">
                {formatAmount(totals.vat)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="mt-1 text-xs text-fg-muted">
        На доставчика се дължи само данъчната основа: {formatAmount(totals.net)}.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-4">
        <Button inline disabled={busy || rates.length === 0} onClick={() => void submit()}>
          {busy ? 'Осчетоводяване…' : 'Осчетоводи'} <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd>
        </Button>
        <span className="text-xs text-fg-muted">
          <Kbd>Tab</Kbd> следващо поле · <Kbd>Enter</Kbd> в последната данъчна основа добавя ред
        </span>
      </div>
      <div className="mt-3">
        {done ? (
          <p role="status" className="text-sm text-positive">
            {done.text}{' '}
            <Link className="text-accent underline" href={`/vat/protocol/${done.id}`}>
              Отвори за печат
            </Link>
          </p>
        ) : null}
        <ErrorText>{error}</ErrorText>
        {problems.length ? (
          <ul className="list-disc pl-5 text-sm text-negative">
            {problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
