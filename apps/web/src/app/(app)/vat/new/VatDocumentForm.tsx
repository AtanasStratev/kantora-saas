'use client';
import {
  formatAmount,
  formatDate,
  lineVat,
  parseAmount,
  parseQuantity,
  parseQuickDate,
  defaultTreatment,
  isSettledKind,
  nextReportNumber,
  splitGross,
  TREATMENT_LABEL,
  treatmentRate,
  treatmentsFor,
  VAT_ENTRY_KINDS,
  VAT_KIND_LABEL,
  VAT_NUMBER_MAX,
  vatTotals,
  type PeriodContext,
  type VatEntryKind,
  type VatSettledKind,
  type VatTreatment,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import Link from '@/components/Link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { Button, ErrorText, Kbd, inputClass } from '@/components/ui';
import { monthLabel, monthsFrom } from '@/lib/months';
import { saveVatDocument } from '../../vat-actions';

type Option = { id: string; label: string };
type AccountOption = Option & { unit: string | null };
type Rate = { key: string; percent: string; from: string; to: string | null; source: string };
type Row = {
  accountId: string;
  description: string;
  /** Only for accounts that keep quantities (ADR-0066). */
  quantity: string;
  /** Report of sales: the turnover with VAT, from which base and tax are taken out. */
  gross: string;
  net: string;
  treatment: VatTreatment;
  rateKey: string;
  vat: string;
  vatEdited: boolean;
};
const STANDARD = 'vat_rate_standard';
const emptyRow = (direction: 'purchase' | 'sale', rateKey = STANDARD): Row => ({
  accountId: '',
  description: '',
  quantity: '',
  gross: '',
  net: '',
  treatment: defaultTreatment(direction, rateKey),
  rateKey,
  vat: '',
  vatEdited: false,
});

/** The tax event month and the 12 after it (ЗДДС чл. 72, ал. 1). */
const ledgerMonths = (taxDate: string) => monthsFrom(taxDate, 13);

const money = (t: string) => {
  const r = parseAmount(t);
  return r.ok ? r.value : null;
};

const quantityValue = (text: string, unit: string | null) => {
  const q = parseQuantity(text);
  return unit && q.ok ? (q.value ?? '') : '';
};

/**
 * A VAT document, keyboard first: every field is reachable with Tab, the selects take
 * type-ahead (account by code, counterparty by name), Ctrl+Enter posts. The VAT of a line
 * is computed from the rate; on a purchase it may be overwritten with the supplier's
 * amount (at most one cent off, checked on the server). A customs document and a report of
 * sales are settled on an account chosen here (ADR-0079).
 */
export function VatDocumentForm({
  accounts,
  counterparties,
  rates,
  invoices,
  settlementAccounts,
  settledDefaults,
  initialKind,
  period,
  defaultDate,
}: {
  accounts: AccountOption[];
  counterparties: (Option & { foreign: boolean })[];
  rates: Rate[];
  invoices: { id: string; direction: string; counterpartyId: string; number: string }[];
  /** Accounts that are not kept by counterparty. */
  settlementAccounts: Option[];
  settledDefaults: { accounts: Partial<Record<VatSettledKind, string>>; reportNumber: string };
  initialKind: 'invoice' | VatSettledKind;
  period: PeriodContext;
  defaultDate: string;
}) {
  const router = useRouter();
  const [direction, setDirection] = useState<'purchase' | 'sale'>(
    initialKind === 'sales_report' ? 'sale' : 'purchase',
  );
  const [kind, setKind] = useState<VatEntryKind>(initialKind);
  const [settlementId, setSettlementId] = useState(
    isSettledKind(initialKind) ? (settledDefaults.accounts[initialKind] ?? '') : '',
  );
  const [counterpartyId, setCounterpartyId] = useState('');
  const [relatedId, setRelatedId] = useState('');
  const [number, setNumber] = useState(
    initialKind === 'sales_report' ? settledDefaults.reportNumber : '',
  );
  const [issueText, setIssueText] = useState(formatDate(defaultDate));
  const [taxText, setTaxText] = useState('');
  const [rows, setRows] = useState<Row[]>([emptyRow(direction)]);
  const [ledgerMonth, setLedgerMonth] = useState('');
  const [goods, setGoods] = useState('');
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);

  const issue = parseQuickDate(issueText, period);
  const tax = taxText.trim() ? parseQuickDate(taxText, period) : issue;
  const taxDate = tax.ok ? tax.value : null;
  const valid = useMemo(
    () => (taxDate ? rates.filter((r) => r.from <= taxDate && (!r.to || taxDate <= r.to)) : []),
    [rates, taxDate],
  );
  const isCustoms = kind === 'customs';
  const isReport = kind === 'sales_report';
  /** Starts the document again with what the direction and the kind allow. */
  const choose = (d: 'purchase' | 'sale', wanted: VatEntryKind) => {
    const k = VAT_ENTRY_KINDS[d].includes(wanted) ? wanted : 'invoice';
    const allowed = treatmentsFor(d, k);
    setDirection(d);
    setKind(k);
    setRelatedId('');
    if (d !== direction) setLedgerMonth('');
    if (isSettledKind(k)) setSettlementId(settledDefaults.accounts[k] ?? '');
    if (k === 'sales_report') {
      setNumber(settledDefaults.reportNumber);
      setTaxText('');
    } else if (isReport) setNumber('');
    setRows((rs) =>
      rs.map((r) => ({
        ...r,
        gross: '',
        treatment: allowed.includes(r.treatment)
          ? r.treatment
          : defaultTreatment(d, r.rateKey || STANDARD),
        rateKey: r.rateKey || STANDARD,
      })),
    );
  };
  const percentOf = (key: string) => valid.find((r) => r.key === key)?.percent;

  const update = (i: number, patch: Partial<Row>) =>
    setRows((rs) =>
      rs.map((r, k) => {
        if (k !== i) return r;
        const next = { ...r, ...patch };
        // The treatment decides the rate (a fixed one, none, or the supplier's for a purchase).
        const needed = treatmentRate(next.treatment);
        const gross = money(next.gross);
        if (patch.net !== undefined) next.gross = '';
        else if (gross && patch.vat !== undefined) {
          // The tax as on the cash register: the turnover stays, the base is the rest.
          const vat = money(patch.vat);
          if (vat) next.net = formatAmount(new Decimal(gross).minus(vat).toFixed(2));
          return next;
        } else if (gross) {
          next.rateKey = needed === null ? '' : needed === 'any' ? next.rateKey : needed;
          const sameTax = next.rateKey === r.rateKey && patch.gross === undefined;
          if (sameTax) return next;
          const split = splitGross(gross, percentOf(next.rateKey) ?? '0');
          next.net = formatAmount(split.net);
          next.vat = formatAmount(split.vat);
          next.vatEdited = false;
          return next;
        }
        if (needed === null) {
          next.rateKey = '';
          next.vat = '0,00';
          next.vatEdited = false;
          return next;
        }
        if (needed !== 'any') next.rateKey = needed;
        const net = money(next.net);
        const pct = percentOf(next.rateKey);
        if (!next.vatEdited && net && pct !== undefined) next.vat = formatAmount(lineVat(net, pct));
        return next;
      }),
    );

  const normalized = rows
    .filter((r) => r.accountId || r.net)
    .map((r) => ({ ...r, netV: money(r.net), vatV: money(r.vat) }));
  // The base adds up even before a rate is chosen; a missing VAT counts as 0 here.
  const unitOf = (r: Row) => accounts.find((a) => a.id === r.accountId)?.unit ?? null;
  const showQuantity = !isCustoms && rows.some((r) => unitOf(r));
  const leading = 3 + (showQuantity ? 1 : 0) + (isReport ? 1 : 0);
  const totals = vatTotals(
    normalized.filter((r) => r.netV).map((r) => ({ net: r.netV as string, vat: r.vatV ?? '0.00' })),
  );
  const related = invoices.filter(
    (i) => i.direction === direction && i.counterpartyId === counterpartyId,
  );

  async function submit() {
    setError('');
    setProblems([]);
    setDone('');
    if (!issue.ok) return setError(`Дата на издаване: ${issue.error}`);
    if (!tax.ok) return setError(`Дата на данъчното събитие: ${tax.error}`);
    if (valid.length === 0) {
      return setError(
        `Няма въведени ставки на ДДС от официален източник за ${formatDate(tax.value)}.`,
      );
    }
    const bad = normalized.findIndex((r) => !r.netV || !r.vatV);
    if (bad >= 0) return setError(`Ред ${bad + 1}: невалидна сума.`);
    const badQty = normalized.findIndex((r) => unitOf(r) && !parseQuantity(r.quantity).ok);
    if (badQty >= 0) {
      return setError(`Ред ${badQty + 1}: невалидно количество (до 4 знака след запетаята).`);
    }
    setBusy(true);
    const r = await saveVatDocument({
      direction,
      kind,
      number,
      issueDate: issue.value,
      taxEventDate: tax.value,
      counterpartyId,
      relatedId,
      settlementAccountId: isSettledKind(kind) ? settlementId : '',
      ledgerMonth: direction === 'purchase' && ledgerMonth ? ledgerMonth : '',
      goodsDescription: goods,
      lines: normalized.map((x) => ({
        accountId: x.accountId,
        description: x.description,
        net: x.netV as string,
        treatment: x.treatment,
        rateKey: treatmentRate(x.treatment) === null ? null : x.rateKey,
        vat: x.vatV as string,
        quantity: quantityValue(x.quantity, unitOf(x)),
      })),
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      setProblems('problems' in r && r.problems ? r.problems : []);
      return;
    }
    setDone(`${VAT_KIND_LABEL[kind]} № ${number} е осчетоводен(а): статия № ${r.entryNumber}.`);
    setNumber(isReport ? nextReportNumber(number) : '');
    setGoods('');
    setRows([emptyRow(direction, rows[0]?.rateKey || STANDARD)]);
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
        <div className={field}>
          <label htmlFor="vatdoc-1">Покупка или продажба</label>
          <select
            id="vatdoc-1"
            className={inputClass}
            value={direction}
            onChange={(e) => choose(e.target.value as 'purchase' | 'sale', kind)}
            autoFocus
          >
            <option value="purchase">Покупка</option>
            <option value="sale">Продажба</option>
          </select>
        </div>
        <div className={field}>
          <label htmlFor="vatdoc-2">Вид документ</label>
          <select
            id="vatdoc-2"
            className={inputClass}
            value={kind}
            onChange={(e) => choose(direction, e.target.value as VatEntryKind)}
          >
            {VAT_ENTRY_KINDS[direction].map((k) => (
              <option key={k} value={k}>
                {VAT_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        {isReport ? null : (
          <div className={field}>
            <label htmlFor="vatdoc-3">{isCustoms ? 'Доставчик на стоките' : 'Контрагент'}</label>
            <select
              id="vatdoc-3"
              className={inputClass}
              value={counterpartyId}
              onChange={(e) => {
                setCounterpartyId(e.target.value);
                setRelatedId('');
              }}
            >
              <option value="">— изберете —</option>
              {counterparties.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            {direction === 'purchase' &&
            !isCustoms &&
            counterparties.find((c) => c.id === counterpartyId)?.foreign ? (
              <span className="text-warning">
                Доставчикът е извън България. Ако ДДС се начислява от фирмата, въведете{' '}
                <Link className="text-accent underline" href="/vat/protocol/new">
                  протокол по чл. 117
                </Link>{' '}
                вместо фактура. При внос изберете вид „Митнически документ“.
              </span>
            ) : null}
          </div>
        )}
        {isSettledKind(kind) ? (
          <div className={field}>
            <label htmlFor="vatdoc-6">
              {isCustoms ? 'ДДС се дължи на митниците по сметка' : 'Оборотът е постъпил по сметка'}
            </label>
            <select
              id="vatdoc-6"
              className={inputClass}
              value={settlementId}
              onChange={(e) => setSettlementId(e.target.value)}
            >
              <option value="">— изберете —</option>
              {settlementAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <label className={field}>
          {isReport ? 'Номер на отчета' : 'Номер на документа'}
          <input
            className={inputClass}
            value={number}
            maxLength={isSettledKind(kind) ? VAT_NUMBER_MAX : 50}
            onChange={(e) => setNumber(e.target.value)}
          />
        </label>
        <label className={field}>
          {isReport ? 'Дата на отчета (до последния ден на месеца)' : 'Дата на издаване'}
          <input
            className={`${inputClass} tabular-nums`}
            value={issueText}
            aria-invalid={issue.ok ? undefined : true}
            onChange={(e) => setIssueText(e.target.value)}
            onBlur={() => issue.ok && setIssueText(formatDate(issue.value))}
          />
        </label>
        {isReport ? null : (
          <label className={field}>
            {isCustoms
              ? 'Дата на митническото задължение (ако е различна)'
              : 'Дата на данъчното събитие (ако е различна)'}
            <input
              className={`${inputClass} tabular-nums`}
              value={taxText}
              placeholder={issue.ok ? formatDate(issue.value) : ''}
              aria-invalid={tax.ok ? undefined : true}
              onChange={(e) => setTaxText(e.target.value)}
              onBlur={() => taxText.trim() && tax.ok && setTaxText(formatDate(tax.value))}
            />
          </label>
        )}
        <label className={field}>
          Вид на стоката/услугата в дневника (ако е различен от първия ред)
          <input
            className={inputClass}
            value={goods}
            maxLength={200}
            onChange={(e) => setGoods(e.target.value)}
          />
        </label>
        {direction === 'purchase' && taxDate ? (
          <div className={field}>
            <label htmlFor="vatdoc-5">В дневника за месец (чл. 72 ЗДДС)</label>
            <select
              id="vatdoc-5"
              className={inputClass}
              value={ledgerMonth || ledgerMonths(taxDate)[0]}
              onChange={(e) => setLedgerMonth(e.target.value)}
            >
              {ledgerMonths(taxDate).map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {kind === 'debit_note' || kind === 'credit_note' ? (
          <div className={field}>
            <label htmlFor="vatdoc-4">Към фактура</label>
            <select
              id="vatdoc-4"
              className={inputClass}
              value={relatedId}
              onChange={(e) => setRelatedId(e.target.value)}
            >
              <option value="">— изберете —</option>
              {related.map((i) => (
                <option key={i.id} value={i.id}>
                  № {i.number}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>

      {taxDate && valid.length === 0 ? (
        <p role="alert" className="mb-3 text-sm text-warning">
          Няма въведени ставки на ДДС от официален източник за {formatDate(taxDate)}. Ставките се
          добавят, когато текстът на ЗДДС е в програмата; дотогава документ не може да се
          осчетоводи.
        </p>
      ) : null}

      {isCustoms ? (
        <p className="mb-3 text-sm text-fg-muted">
          Осчетоводява се само данъкът. Основата е митническата стойност с митата и разходите по чл.
          55 от ЗДДС. Фактурата на чуждия доставчик и митата се въвеждат отделно с „Нова статия“
          (F2). Кредитът се ползва, когато данъкът е платен на митниците (чл. 71, т. 3).
        </p>
      ) : null}
      {isReport ? (
        <p className="mb-3 text-sm text-fg-muted">
          Обобщава продажбите, за които няма издадена фактура (чл. 119 от ЗДДС): за целия месец, за
          ден или за обект. Въведете оборота с ДДС от касовия апарат по ставки; основата и данъкът
          се изчисляват. Продажбите с фактура не се включват.
        </p>
      ) : null}

      <table className="w-full border-collapse text-sm" aria-label="Редове на документа">
        <thead>
          <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
            <th className="w-8 px-1 py-1 text-right font-normal">№</th>
            <th className="px-1 py-1 font-normal">
              {isCustoms
                ? 'Сметка за ДДС без кредит'
                : direction === 'purchase'
                  ? 'Разход или актив'
                  : 'Приход'}
            </th>
            <th className="px-1 py-1 font-normal">Описание</th>
            {showQuantity ? (
              <th className="w-32 px-1 py-1 text-right font-normal">Количество</th>
            ) : null}
            {isReport ? (
              <th className="w-32 px-1 py-1 text-right font-normal">Оборот с ДДС</th>
            ) : null}
            <th className="w-32 px-1 py-1 text-right font-normal">Данъчна основа</th>
            <th className="w-64 px-1 py-1 font-normal">Вид облагане</th>
            <th className="w-28 px-1 py-1 font-normal">Ставка</th>
            <th className="w-28 px-1 py-1 text-right font-normal">ДДС</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-line">
              <td className="px-1 py-1 text-right text-xs text-fg-muted tabular-nums">{i + 1}</td>
              <td className="px-1 py-1">
                <select
                  aria-label={`Ред ${i + 1}, сметка`}
                  className={`${inputClass} w-full`}
                  value={isCustoms && r.treatment !== 'no_credit' ? '' : r.accountId}
                  disabled={isCustoms && r.treatment !== 'no_credit'}
                  onChange={(e) => update(i, { accountId: e.target.value })}
                >
                  <option value="">
                    {isCustoms && r.treatment !== 'no_credit'
                      ? 'сметката за ДДС за покупките'
                      : '—'}
                  </option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </td>
              <td className="px-1 py-1">
                <input
                  aria-label={`Ред ${i + 1}, описание`}
                  className={`${inputClass} w-full`}
                  value={r.description}
                  onChange={(e) => update(i, { description: e.target.value })}
                />
              </td>
              {showQuantity ? (
                <td className="px-1 py-1">
                  {unitOf(r) ? (
                    <span className="flex items-center gap-1">
                      <input
                        aria-label={`Ред ${i + 1}, количество в ${unitOf(r)}`}
                        inputMode="decimal"
                        className={`${inputClass} w-full text-right tabular-nums`}
                        value={r.quantity}
                        aria-invalid={parseQuantity(r.quantity).ok ? undefined : true}
                        onChange={(e) => update(i, { quantity: e.target.value })}
                      />
                      <span className="w-8 shrink-0 truncate text-xs text-fg-muted">
                        {unitOf(r)}
                      </span>
                    </span>
                  ) : null}
                </td>
              ) : null}
              {isReport ? (
                <td className="px-1 py-1">
                  <input
                    aria-label={`Ред ${i + 1}, оборот с ДДС`}
                    inputMode="decimal"
                    className={`${inputClass} w-full text-right tabular-nums`}
                    value={r.gross}
                    aria-invalid={r.gross && !money(r.gross) ? true : undefined}
                    onChange={(e) => update(i, { gross: e.target.value })}
                    onBlur={() => {
                      const v = money(r.gross);
                      if (v && formatAmount(v) !== r.gross) update(i, { gross: formatAmount(v) });
                    }}
                  />
                </td>
              ) : null}
              <td className="px-1 py-1">
                <input
                  aria-label={`Ред ${i + 1}, данъчна основа`}
                  inputMode="decimal"
                  className={`${inputClass} w-full text-right tabular-nums`}
                  value={r.net}
                  aria-invalid={r.net && !money(r.net) ? true : undefined}
                  onChange={(e) => update(i, { net: e.target.value })}
                  onBlur={() => {
                    const v = money(r.net);
                    if (v && formatAmount(v) !== r.net) update(i, { net: formatAmount(v) });
                  }}
                />
              </td>
              <td className="px-1 py-1">
                <select
                  aria-label={`Ред ${i + 1}, вид облагане`}
                  className={`${inputClass} w-full`}
                  value={r.treatment}
                  onChange={(e) => update(i, { treatment: e.target.value as VatTreatment })}
                >
                  {treatmentsFor(direction, kind).map((t) => (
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
                  disabled={treatmentRate(r.treatment) !== 'any'}
                  onChange={(e) => update(i, { rateKey: e.target.value })}
                >
                  <option value="">—</option>
                  {valid.map((v) => (
                    <option key={v.key} value={v.key} title={v.source}>
                      {v.percent.replace('.', ',')} %
                    </option>
                  ))}
                </select>
              </td>
              <td className="px-1 py-1">
                <input
                  aria-label={`Ред ${i + 1}, ДДС`}
                  inputMode="decimal"
                  className={`${inputClass} w-full text-right tabular-nums`}
                  value={r.vat}
                  readOnly={direction === 'sale' && !isReport}
                  aria-invalid={r.vat && !money(r.vat) ? true : undefined}
                  onChange={(e) => update(i, { vat: e.target.value, vatEdited: true })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && i === rows.length - 1) {
                      e.preventDefault();
                      setRows((rs) => [...rs, emptyRow(direction, r.rateKey || STANDARD)]);
                    }
                  }}
                />
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <td colSpan={leading} className="px-1 py-2 text-right">
              Общо
            </td>
            <td className="px-2 py-2 text-right tabular-nums" data-testid="vat-net">
              {formatAmount(totals.net)}
            </td>
            <td />
            <td />
            <td className="px-2 py-2 text-right tabular-nums" data-testid="vat-vat">
              {formatAmount(totals.vat)}
            </td>
          </tr>
          <tr className="font-semibold">
            <td colSpan={leading + 3} className="px-1 py-1 text-right">
              {isCustoms
                ? 'ДДС, дължим на митниците'
                : isReport
                  ? 'Оборот с ДДС'
                  : 'Сума за плащане'}
            </td>
            <td className="px-2 py-1 text-right tabular-nums" data-testid="vat-gross">
              {formatAmount(isCustoms ? totals.vat : totals.gross)}
            </td>
          </tr>
        </tfoot>
      </table>

      {showQuantity && rows.some((r) => unitOf(r) && r.net && !r.quantity.trim()) ? (
        <p role="note" className="mt-2 text-xs text-warning">
          Ред без количество променя само стойността по сметката, която води и количества.
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center gap-4">
        <Button inline disabled={busy || valid.length === 0} onClick={() => void submit()}>
          {busy ? 'Осчетоводяване…' : 'Осчетоводи'} <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd>
        </Button>
        <span className="text-xs text-fg-muted">
          <Kbd>Tab</Kbd> следващо поле · <Kbd>Enter</Kbd> в последното ДДС добавя ред
        </span>
      </div>
      <div className="mt-3">
        {done ? (
          <p role="status" className="text-sm text-positive">
            {done}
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
