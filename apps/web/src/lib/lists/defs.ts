import type {
  BankLine,
  CashOrderRow,
  EmployeeListItem,
  FixedAsset,
  JournalRow,
  StockItem,
  StockMovementRow,
  VatDocumentRow,
} from '@kantora/db';
import {
  formatDate,
  formatUsefulLife,
  isProtocol,
  PERSON_ID_LABEL,
  stockMovementType,
  taxCategoryRoman,
  VAT_KIND_LABEL,
  vatKindSign,
  formatIban,
  type ListDef,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import type { AccountRow, CounterpartyRow } from '../ledger-data';

/** What each list shows, finds, sorts and sums (ADR-0080). The screens and the files read it here. */

const code = (n: number | null) => (n === null ? null : String(n));

/** A credit note and a decrease take away, as in the VAT ledgers; they are kept without a sign. */
const signed = (d: VatDocumentRow, amount: string) =>
  new Decimal(amount).times(vatKindSign(d.kind)).toFixed(2);

const vatState = (d: VatDocumentRow) =>
  !d.annulled ? '' : isProtocol(d.kind) ? 'анулиран' : 'извън дневника';

export const vatList: ListDef<VatDocumentRow> = {
  id: 'vat',
  dateKey: 'date',
  columns: [
    {
      key: 'direction',
      header: 'Вид',
      kind: 'text',
      width: 10,
      value: (d) => (d.direction === 'purchase' ? 'Покупка' : 'Продажба'),
    },
    {
      key: 'document',
      header: 'Документ',
      kind: 'code',
      width: 40,
      fixed: true,
      value: (d) => d.number,
      text: (d) =>
        `${VAT_KIND_LABEL[d.kind]} № ${d.number}${d.annulled ? ` (${vatState(d)})` : ''}`,
    },
    { key: 'date', header: 'Дата', kind: 'date', width: 11, value: (d) => d.tax_event_date },
    {
      key: 'counterparty',
      header: 'Контрагент',
      kind: 'text',
      width: 34,
      value: (d) => d.counterparty,
    },
    {
      key: 'net',
      header: 'Основа',
      kind: 'amount',
      width: 14,
      total: true,
      value: (d) => signed(d, d.net),
    },
    {
      key: 'vat',
      header: 'ДДС',
      kind: 'amount',
      width: 13,
      total: true,
      value: (d) => signed(d, d.vat),
    },
    { key: 'entry', header: 'Статия', kind: 'code', width: 9, value: (d) => code(d.entry_number) },
  ],
  choices: [
    {
      key: 'direction',
      label: 'Вид',
      all: 'покупки и продажби',
      value: (d) => (d.direction === 'purchase' ? 'Покупка' : 'Продажба'),
    },
    { key: 'kind', label: 'Документ', all: 'всички', value: (d) => VAT_KIND_LABEL[d.kind] },
  ],
  words: (d) => [formatDate(d.issue_date)],
  totalGroup: (d) => (d.annulled ? null : d.direction === 'purchase' ? 'покупки' : 'продажби'),
};

export const entryState = (r: Pick<JournalRow, 'reverses_entry_id' | 'reversed_by'>) =>
  r.reverses_entry_id ? 'Сторно' : r.reversed_by ? 'Сторниран' : 'Осчетоводен';

/** An entry of opening balances may have thousands: the first few, and how many more. */
const some = (names: readonly string[]) =>
  names.length <= 3
    ? names.join(', ')
    : `${names.slice(0, 2).join(', ')} и още ${names.length - 2}`;

export const journalListDef: ListDef<JournalRow> = {
  id: 'journal',
  dateKey: 'date',
  columns: [
    {
      key: 'number',
      header: '№',
      kind: 'code',
      width: 8,
      fixed: true,
      value: (r) => code(r.number),
    },
    { key: 'date', header: 'Дата', kind: 'date', width: 11, value: (r) => r.entry_date },
    {
      key: 'description',
      header: 'Основание',
      kind: 'text',
      width: 44,
      value: (r) => r.description,
    },
    {
      key: 'counterparty',
      header: 'Контрагент',
      kind: 'text',
      width: 30,
      value: (r) => r.counterparties[0] ?? null,
      text: (r) => some(r.counterparties),
    },
    { key: 'total', header: 'Сума', kind: 'amount', width: 15, total: true, value: (r) => r.total },
    { key: 'state', header: 'Състояние', kind: 'text', width: 13, value: entryState },
  ],
  choices: [{ key: 'state', label: 'Състояние', all: 'всички', value: entryState }],
  words: (r) => [...r.counterparties, ...r.documents],
};

const active = (on: boolean) => (on ? 'активен' : 'неактивен');

export const counterpartyList: ListDef<CounterpartyRow> = {
  id: 'counterparties',
  columns: [
    {
      key: 'name',
      header: 'Наименование',
      kind: 'text',
      width: 44,
      fixed: true,
      value: (c) => c.name,
    },
    { key: 'eik', header: 'ЕИК', kind: 'code', width: 14, value: (c) => c.eik },
    { key: 'vat', header: 'ДДС номер', kind: 'code', width: 16, value: (c) => c.vatNumber },
    { key: 'country', header: 'Държава', kind: 'text', width: 9, value: (c) => c.country.trim() },
    {
      key: 'state',
      header: 'Състояние',
      kind: 'text',
      width: 12,
      value: (c) => active(c.isActive),
    },
  ],
  choices: [
    { key: 'country', label: 'Държава', all: 'всички', value: (c) => c.country.trim() },
    { key: 'state', label: 'Състояние', all: 'всички', value: (c) => active(c.isActive) },
  ],
};

const accountKind = (a: AccountRow) => (a.isPostable ? 'за осчетоводяване' : 'групова');
const accountNeeds = (a: AccountRow) =>
  a.isPostable
    ? [
        a.needs.counterparty && 'контрагент',
        a.needs.document && 'документ',
        a.needs.costObject && 'обект',
        a.isCurrency && 'валутна',
        a.quantityUnit && `количество в ${a.quantityUnit}`,
      ]
        .filter(Boolean)
        .join(', ')
    : '';

export const accountList: ListDef<AccountRow> = {
  id: 'accounts',
  columns: [
    { key: 'code', header: 'Код', kind: 'code', width: 12, fixed: true, value: (a) => a.code },
    { key: 'name', header: 'Наименование', kind: 'text', width: 46, value: (a) => a.name },
    {
      key: 'kind',
      header: 'Вид',
      kind: 'text',
      width: 28,
      value: (a) => `${accountKind(a)}${a.isActive ? '' : ' · неактивна'}`,
    },
    { key: 'needs', header: 'Аналитичност', kind: 'text', width: 40, value: accountNeeds },
  ],
  choices: [{ key: 'kind', label: 'Вид', all: 'всички', value: accountKind }],
};

const orderState = (o: CashOrderRow) => (o.status === 'annulled' ? 'анулиран' : 'осчетоводен');

export const cashList: ListDef<CashOrderRow> = {
  id: 'cash',
  dateKey: 'date',
  columns: [
    {
      key: 'order',
      header: 'Ордер',
      kind: 'code',
      width: 20,
      fixed: true,
      value: (o) => code(o.number),
      text: (o) =>
        `${o.kind === 'receipt' ? 'ПКО' : 'РКО'} № ${o.number}${o.status === 'annulled' ? ' (анулиран)' : ''}`,
    },
    { key: 'date', header: 'Дата', kind: 'date', width: 11, value: (o) => o.orderDate },
    { key: 'person', header: 'Лице', kind: 'text', width: 26, value: (o) => o.personName },
    { key: 'basis', header: 'Основание', kind: 'text', width: 36, value: (o) => o.basis },
    {
      key: 'in',
      header: 'Приход',
      kind: 'amount',
      width: 13,
      total: true,
      value: (o) => (o.kind === 'receipt' ? o.amount : null),
    },
    {
      key: 'out',
      header: 'Разход',
      kind: 'amount',
      width: 13,
      total: true,
      value: (o) => (o.kind === 'payment' ? o.amount : null),
    },
    { key: 'entry', header: 'Статия', kind: 'code', width: 9, value: (o) => code(o.entryNumber) },
  ],
  choices: [
    {
      key: 'kind',
      label: 'Ордер',
      all: 'приходни и разходни',
      value: (o) => (o.kind === 'receipt' ? 'Приходен' : 'Разходен'),
    },
    { key: 'state', label: 'Състояние', all: 'всички', value: orderState },
  ],
  totalGroup: (o) => (o.status === 'annulled' ? null : 'без анулираните'),
};

export const stockTypeLabel = (t: string) =>
  t === 'opening' ? 'Начална наличност' : (stockMovementType(t)?.label ?? t);

export const stockMovementList: ListDef<StockMovementRow> = {
  id: 'stock',
  dateKey: 'date',
  columns: [
    {
      key: 'number',
      header: '№',
      kind: 'code',
      width: 16,
      fixed: true,
      value: (m) => code(m.number),
      text: (m) => `${m.number}${m.status === 'annulled' ? ' (анулирано)' : ''}`,
    },
    { key: 'date', header: 'Дата', kind: 'date', width: 11, value: (m) => m.date },
    {
      key: 'type',
      header: 'Вид',
      kind: 'text',
      width: 30,
      value: (m) => stockTypeLabel(m.movement_type),
      text: (m) =>
        `${m.movement_type === 'opening' ? '' : `${m.movement_type} `}${stockTypeLabel(m.movement_type)}`,
    },
    {
      key: 'warehouse',
      header: 'Склад',
      kind: 'text',
      width: 16,
      value: (m) => `${m.warehouse}${m.to_warehouse ? ` → ${m.to_warehouse}` : ''}`,
    },
    {
      key: 'counterparty',
      header: 'Контрагент',
      kind: 'text',
      width: 28,
      value: (m) => m.counterparty,
    },
    { key: 'document', header: 'Документ', kind: 'code', width: 18, value: (m) => m.document },
    { key: 'lines', header: 'Редове', kind: 'count', width: 8, value: (m) => String(m.lines) },
    // No total: goods received and goods issued are not added together.
    { key: 'value', header: 'Стойност', kind: 'amount', width: 14, value: (m) => m.value },
    { key: 'entry', header: 'Статия', kind: 'code', width: 9, value: (m) => code(m.entry_number) },
  ],
  choices: [
    { key: 'type', label: 'Вид', all: 'всички', value: (m) => stockTypeLabel(m.movement_type) },
    { key: 'warehouse', label: 'Склад', all: 'всички', value: (m) => m.warehouse },
  ],
  words: (m) => [m.description],
};

export type StockItemRow = StockItem & { type_name: string };

export const stockItemList: ListDef<StockItemRow> = {
  id: 'stock-items',
  columns: [
    { key: 'code', header: 'Код', kind: 'code', width: 14, fixed: true, value: (i) => i.code },
    {
      key: 'name',
      header: 'Наименование',
      kind: 'text',
      width: 44,
      value: (i) => i.name,
      text: (i) =>
        `${i.name}${i.product_group ? ` · ${i.product_group}` : ''}${i.is_active ? '' : ' (неактивен)'}`,
    },
    { key: 'type', header: 'Вид', kind: 'text', width: 24, value: (i) => i.type_name },
    { key: 'uom', header: 'Мярка', kind: 'text', width: 8, value: (i) => i.uom_code },
    { key: 'cn', header: 'КН', kind: 'code', width: 12, value: (i) => i.commodity_code },
    { key: 'account', header: 'Сметка', kind: 'code', width: 10, value: (i) => i.account_code },
  ],
  choices: [
    { key: 'type', label: 'Вид', all: 'всички', value: (i) => i.type_name },
    { key: 'state', label: 'Състояние', all: 'всички', value: (i) => active(i.is_active) },
  ],
};

export const assetList: ListDef<FixedAsset> = {
  id: 'assets',
  dateKey: 'acquired',
  columns: [
    {
      key: 'no',
      header: 'Инв. №',
      kind: 'code',
      width: 10,
      fixed: true,
      value: (a) => a.inventoryNo,
    },
    {
      key: 'name',
      header: 'Наименование',
      kind: 'text',
      width: 40,
      value: (a) => a.name,
      text: (a) => `${a.name}${a.disposedOn ? ` (отписан ${formatDate(a.disposedOn)})` : ''}`,
    },
    { key: 'group', header: 'Група', kind: 'text', width: 20, value: (a) => a.groupName },
    {
      key: 'acquired',
      header: 'Придобит',
      kind: 'date',
      width: 11,
      value: (a) => a.acquisitionDate,
    },
    {
      key: 'used',
      header: 'В употреба от',
      kind: 'date',
      width: 14,
      value: (a) => a.putInUseDate,
      text: (a) => (a.putInUseDate ? formatDate(a.putInUseDate) : 'не е в употреба'),
    },
    {
      key: 'cost',
      header: 'Отчетна стойност',
      kind: 'amount',
      width: 16,
      total: true,
      value: (a) => a.cost,
    },
    { key: 'currency', header: 'Валута', kind: 'text', width: 8, value: (a) => a.currency },
    {
      key: 'life',
      header: 'Полезен живот',
      kind: 'count',
      width: 16,
      value: (a) => String(a.usefulLifeMonths),
      text: (a) => formatUsefulLife(a.usefulLifeMonths),
    },
    {
      key: 'tax',
      header: 'Данъчна кат.',
      kind: 'code',
      width: 12,
      value: (a) => (a.taxCategory ? String(a.taxCategory) : null),
      text: (a) => (a.taxCategory ? taxCategoryRoman(a.taxCategory) : 'без'),
    },
  ],
  choices: [
    {
      key: 'state',
      label: 'Състояние',
      all: 'всички',
      value: (a) => (a.disposedOn ? 'отписан' : 'в регистъра'),
    },
  ],
  // Leva (acquired up to 2025) and euro are never added together; a written-off asset is no
  // longer in the books (ADR-0035).
  totalGroup: (a) => (a.disposedOn ? null : `в ${a.currency} (без отписаните)`),
};

export const employeeState = (e: EmployeeListItem) =>
  !e.isActive ? 'неактивен' : e.activeContracts === 0 ? 'без действащ договор' : 'активен';

export const employeeList: ListDef<EmployeeListItem> = {
  id: 'employees',
  columns: [
    { key: 'name', header: 'Име', kind: 'text', width: 36, fixed: true, value: (e) => e.fullName },
    {
      key: 'person',
      header: 'ЕГН / ЛНЧ',
      kind: 'code',
      width: 14,
      noSearch: true,
      value: (e) => `${PERSON_ID_LABEL[e.idKind]} …${e.personIdLast4}`,
    },
    {
      key: 'contracts',
      header: 'Действащи договори',
      kind: 'count',
      width: 18,
      value: (e) => String(e.activeContracts),
    },
    { key: 'state', header: 'Състояние', kind: 'text', width: 22, value: employeeState },
  ],
  choices: [{ key: 'state', label: 'Състояние', all: 'всички', value: employeeState }],
};

export const lineState = (l: BankLine) => (l.status === 'posted' ? 'осчетоводен' : 'за разнасяне');

export const bankLineList: ListDef<BankLine> = {
  id: 'bank-lines',
  dateKey: 'date',
  columns: [
    { key: 'no', header: '№', kind: 'code', width: 7, fixed: true, value: (l) => code(l.lineNo) },
    { key: 'date', header: 'Дата', kind: 'date', width: 11, value: (l) => l.date },
    {
      key: 'counterparty',
      header: 'Контрагент',
      kind: 'text',
      width: 30,
      value: (l) => l.counterparty,
    },
    {
      key: 'iban',
      header: 'IBAN',
      kind: 'text',
      width: 28,
      noSearch: true,
      value: (l) => (l.counterpartyIban ? formatIban(l.counterpartyIban) : null),
    },
    {
      key: 'description',
      header: 'Основание',
      kind: 'text',
      width: 40,
      value: (l) => l.description,
    },
    {
      key: 'in',
      header: 'Постъпление',
      kind: 'amount',
      width: 14,
      total: true,
      value: (l) => (l.amount.startsWith('-') ? null : l.amount),
    },
    {
      key: 'out',
      header: 'Плащане',
      kind: 'amount',
      width: 14,
      total: true,
      value: (l) => (l.amount.startsWith('-') ? l.amount.slice(1) : null),
    },
    { key: 'state', header: 'Състояние', kind: 'text', width: 14, value: lineState },
  ],
  choices: [{ key: 'state', label: 'Състояние', all: 'всички', value: lineState }],
};

export const LIST_IDS = [
  'vat',
  'journal',
  'counterparties',
  'accounts',
  'cash',
  'stock',
  'stock-items',
  'assets',
  'employees',
  'bank-lines',
] as const;
export type ListId = (typeof LIST_IDS)[number];
