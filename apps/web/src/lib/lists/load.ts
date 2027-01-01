import 'server-only';
import * as db from '@kantora/db';
import { compareNames, readListQuery, type ListDef, type Permission } from '@kantora/domain';
import { z } from 'zod';
import { pickDesk } from '../cash';
import type { AppContext, PeriodRef } from '../context';
import { appPool } from '../db';
import type { ReportTable } from '../export/table';
import { fieldKeys } from '../field-keys';
import { loadAccounts, loadCounterparties } from '../ledger-data';
import { periodLabel } from '../period';
import * as defs from './defs';
import { listFile, type ListSheet } from './table';

/**
 * The rows of every list, loaded once for the screen and once for its file (ADR-0080), by the same
 * function and the same address, so they cannot differ.
 */
export type ListParams = Readonly<Record<string, string | string[] | undefined>>;
export type Tenant = { userId: string; officeId: string; companyId: string };

export type LoadedList<T> = {
  def: ListDef<T>;
  rows: T[];
  sheet: ListSheet;
  /** Parameters of the page itself, kept by every link of the list. */
  keep: Record<string, string>;
  /** A list of a month that may also be searched for its whole year. */
  scope: { year: boolean; month: string; wholeYear: string; label: string } | null;
};

const pad = (n: number) => String(n).padStart(2, '0');

function scoped(period: PeriodRef, sp: ListParams) {
  const year = sp.scope === 'year';
  const label = year ? `${period.year} г.` : periodLabel(period);
  return {
    year,
    keep: year ? { scope: 'year' } : ({} as Record<string, string>),
    label,
    file: year ? String(period.year) : `${period.year}-${pad(period.month)}`,
    scope: { year, month: periodLabel(period), wholeYear: `цялата ${period.year} г.`, label },
  };
}

export async function loadVat(
  tenant: Tenant,
  company: string,
  period: PeriodRef,
  sp: ListParams,
): Promise<LoadedList<db.VatDocumentRow>> {
  const s = scoped(period, sp);
  return {
    def: defs.vatList,
    rows: await db.vatDocuments(appPool, tenant, period.id, s.year),
    sheet: {
      title: `Документи по ДДС — ${company}`,
      subtitle: `${s.label} · в ${period.ledgerCurrency}`,
      fileName: `dds-dokumenti-${s.file}`,
      sheetName: 'Документи по ДДС',
    },
    keep: s.keep,
    scope: s.scope,
  };
}

export async function loadJournal(
  tenant: Tenant,
  company: string,
  period: PeriodRef,
  sp: ListParams,
): Promise<LoadedList<db.JournalRow>> {
  const s = scoped(period, sp);
  return {
    def: defs.journalListDef,
    rows: await db.journalList(appPool, tenant, period.id, s.year),
    sheet: {
      title: `Статии — ${company}`,
      subtitle: `${s.label} · в ${period.ledgerCurrency}`,
      fileName: `statii-${s.file}`,
      sheetName: 'Статии',
    },
    keep: s.keep,
    scope: s.scope,
  };
}

export async function loadCash(
  tenant: Tenant,
  company: string,
  period: PeriodRef,
  sp: ListParams,
): Promise<(LoadedList<db.CashOrderRow> & { desks: db.CashDesk[]; desk: db.CashDesk }) | null> {
  const { desks, desk } = await pickDesk(tenant, typeof sp.desk === 'string' ? sp.desk : undefined);
  if (!desk) return null;
  const s = scoped(period, sp);
  return {
    desks,
    desk,
    def: defs.cashList,
    rows: await db.cashOrders(appPool, tenant, desk.id, period.id, s.year),
    sheet: {
      title: `Каса „${desk.name}“ — ${company}`,
      subtitle: `Касови ордери · ${s.label}`,
      fileName: `kasovi-orderi-${s.file}`,
      sheetName: 'Касови ордери',
    },
    keep: { desk: desk.id, ...s.keep },
    scope: s.scope,
  };
}

export async function loadStock(
  tenant: Tenant,
  company: string,
  period: PeriodRef,
  sp: ListParams,
): Promise<LoadedList<db.StockMovementRow>> {
  const s = scoped(period, sp);
  const last = new Date(Date.UTC(period.year, period.month, 0)).getUTCDate();
  const [from, to] = s.year
    ? [`${period.year}-01-01`, `${period.year}-12-31`]
    : [`${period.year}-${pad(period.month)}-01`, `${period.year}-${pad(period.month)}-${last}`];
  return {
    def: defs.stockMovementList,
    rows: await db.withTenant(appPool, tenant, (c) => db.stockMovements(c, from, to)),
    sheet: {
      title: `Складови движения — ${company}`,
      subtitle: `${s.label} · в ${period.ledgerCurrency}`,
      fileName: `skladovi-dvizheniya-${s.file}`,
      sheetName: 'Складови движения',
    },
    keep: s.keep,
    scope: s.scope,
  };
}

export async function loadCounterpartyList(
  tenant: Tenant,
  company: string,
): Promise<LoadedList<Awaited<ReturnType<typeof loadCounterparties>>[number]>> {
  return {
    def: defs.counterpartyList,
    rows: await loadCounterparties(tenant),
    sheet: {
      title: `Контрагенти — ${company}`,
      subtitle: 'Контрагенти на фирмата',
      fileName: 'kontragenti',
      sheetName: 'Контрагенти',
    },
    keep: {},
    scope: null,
  };
}

export async function loadAccountList(
  tenant: Tenant,
  company: string,
): Promise<LoadedList<Awaited<ReturnType<typeof loadAccounts>>[number]>> {
  return {
    def: defs.accountList,
    rows: await loadAccounts(tenant),
    sheet: {
      title: `Сметкоплан — ${company}`,
      subtitle: 'Сметки на фирмата',
      fileName: 'smetkoplan',
      sheetName: 'Сметкоплан',
    },
    keep: {},
    scope: null,
  };
}

/** The nomenclature SAF-T uses today, or the latest one. */
export async function stockNomenclature(
  tenant: Tenant,
): Promise<{ version: string | null; types: { code: string; name: string }[] }> {
  return db.withTenant(appPool, tenant, async (c) => {
    const today = new Date().toISOString().slice(0, 10);
    const latest = await c.query<{ version: string }>(
      'SELECT version FROM app.saft_nomenclature_set ORDER BY valid_from DESC LIMIT 1',
    );
    const version = (await db.saftVersionOn(c, today)) ?? latest.rows[0]?.version ?? null;
    const types = version
      ? (
          await c.query<{ code: string; name: string }>(
            `SELECT code, name FROM app.saft_nomenclature
             WHERE version = $1 AND kind = 'inventory_type' ORDER BY code COLLATE "C"`,
            [version],
          )
        ).rows
      : [];
    return { version, types };
  });
}

export async function loadStockItems(
  tenant: Tenant,
  company: string,
): Promise<LoadedList<defs.StockItemRow>> {
  const [items, { types }] = await Promise.all([
    db.withTenant(appPool, tenant, db.stockItems),
    stockNomenclature(tenant),
  ]);
  const name = new Map(types.map((t) => [t.code, t.name]));
  return {
    def: defs.stockItemList,
    rows: items.map((i) => ({ ...i, type_name: name.get(i.inventory_type) ?? i.inventory_type })),
    sheet: {
      title: `Артикули — ${company}`,
      subtitle: 'Артикули на фирмата',
      fileName: 'artikuli',
      sheetName: 'Артикули',
    },
    keep: {},
    scope: null,
  };
}

export async function loadAssets(
  tenant: Tenant,
  company: string,
  sp: ListParams,
): Promise<LoadedList<db.FixedAsset>> {
  const group = z.uuid().safeParse(sp.group).data;
  return {
    def: defs.assetList,
    rows: await db.fixedAssets(appPool, tenant, { groupId: group }),
    sheet: {
      title: `Регистър на активите — ${company}`,
      subtitle: 'Въведените активи',
      fileName: 'aktivi',
      sheetName: 'Активи',
    },
    keep: group ? { group } : {},
    scope: null,
  };
}

export async function loadEmployees(
  tenant: Tenant,
  company: string,
): Promise<LoadedList<db.EmployeeListItem>> {
  const rows = await db.employees(appPool, tenant, fieldKeys());
  return {
    def: defs.employeeList,
    rows: rows.sort(
      (a, b) => Number(b.isActive) - Number(a.isActive) || compareNames(a.fullName, b.fullName),
    ),
    sheet: {
      title: `Служители — ${company}`,
      subtitle: 'Служители на фирмата',
      fileName: 'sluzhiteli',
      sheetName: 'Служители',
    },
    keep: {},
    scope: null,
  };
}

export async function loadBankLines(
  tenant: Tenant,
  company: string,
  statementId: string,
): Promise<LoadedList<db.BankLine> | null> {
  const rows = await db.statementLines(appPool, tenant, fieldKeys(), statementId);
  if (!rows.length) return null;
  return {
    def: defs.bankLineList,
    rows,
    sheet: {
      title: `Банково извлечение — ${company}`,
      subtitle: 'Редове на извлечението',
      fileName: 'bankovo-izvlechenie',
      sheetName: 'Извлечение',
    },
    keep: {},
    scope: null,
  };
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------
type Source = {
  permission: Permission;
  /** null: there is no such list, or no month is chosen for a list of a month. */
  file: (
    ctx: AppContext,
    tenant: Tenant,
    company: string,
    sp: ListParams,
  ) => Promise<ReportTable | { problem: string } | null>;
};

function source<T>(
  permission: Permission,
  load: (a: {
    tenant: Tenant;
    company: string;
    period: PeriodRef | null;
    sp: ListParams;
  }) => Promise<LoadedList<T> | null>,
): Source {
  return {
    permission,
    file: async (ctx, tenant, company, sp) => {
      const list = await load({ tenant, company, period: ctx.period, sp });
      if (!list) return null;
      const query = readListQuery(list.def, sp);
      if (query.problems.length) return { problem: query.problems.join(' ') };
      const hidden = typeof sp.hide === 'string' ? sp.hide.split(',') : [];
      return listFile(list.def, list.rows, query, hidden, list.sheet);
    },
  };
}

export const LIST_SOURCES: Record<defs.ListId, Source> = {
  vat: source(
    'accounting.view',
    async (a) => a.period && loadVat(a.tenant, a.company, a.period, a.sp),
  ),
  journal: source(
    'accounting.view',
    async (a) => a.period && loadJournal(a.tenant, a.company, a.period, a.sp),
  ),
  cash: source(
    'accounting.view',
    async (a) => a.period && loadCash(a.tenant, a.company, a.period, a.sp),
  ),
  stock: source(
    'accounting.view',
    async (a) => a.period && loadStock(a.tenant, a.company, a.period, a.sp),
  ),
  counterparties: source('accounting.view', (a) => loadCounterpartyList(a.tenant, a.company)),
  accounts: source('accounting.view', (a) => loadAccountList(a.tenant, a.company)),
  'stock-items': source('accounting.view', (a) => loadStockItems(a.tenant, a.company)),
  assets: source('accounting.view', (a) => loadAssets(a.tenant, a.company, a.sp)),
  employees: source('payroll.view', (a) => loadEmployees(a.tenant, a.company)),
  'bank-lines': source('accounting.view', async (a) => {
    const id = z.uuid().safeParse(a.sp.id).data;
    return id ? loadBankLines(a.tenant, a.company, id) : null;
  }),
};
