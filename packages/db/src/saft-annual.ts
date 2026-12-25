import {
  AUDIT_FILE_CLOSE,
  AUDIT_FILE_OPEN,
  SAFT_ASSET_CLASS,
  SAFT_ASSET_MOVEMENT,
  assetTransactionXml,
  assetXml,
  convertBgnToEur,
  placeholderAssetTransactionXml,
  postedAccumulated,
  saftAnnualFileName,
  saftMonths,
  saftPartyId,
  saftSapValues,
  tagClose,
  tagOpen,
  tx,
  type DisposalKind,
  type SaftAssetSupplier,
  type SaftAssetTransaction,
  type SaftDapValues,
  type SaftIssue,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import type { PoolClient } from 'pg';
import type { FieldKeys } from './field-crypto';
import { loadAssets, loadChanges, plansOf, type FixedAsset } from './fixed-assets';
import { saftCompanyProfile, saftHeaderXml, type SaftSoftware } from './saft-monthly';
import { saftVersionOn } from './saft-nomenclature';

/**
 * The SAF-T annual file: fixed assets (phase 8 step 6, ADR-0058). One read-only snapshot
 * (withTenant `snapshot`). The values come from the same plans and posted accruals as the
 * asset register (ADR-0037), so the file reconciles with it and with the ledger.
 */

const eur = (amount: Decimal.Value, currency: 'BGN' | 'EUR') =>
  currency === 'BGN' ? convertBgnToEur(new Decimal(amount).toFixed(2)) : new Decimal(amount);
const monthOf = (date: string) => Number(date.slice(5, 7));
const inYear = (date: string | null, year: number) => date !== null && date.startsWith(`${year}-`);

type AssetAccount = { saft_code: string | null; account_id: string; code: string };
type Party = {
  id: string;
  name: string;
  eik: string | null;
  vat_number: string | null;
  country: string;
  address: string;
  city: string | null;
};

async function assetsOfYear(c: PoolClient, year: number): Promise<FixedAsset[]> {
  const first = `${year}-01-01`;
  const last = `${year}-12-31`;
  return (await loadAssets(c)).filter(
    (a) => a.acquisitionDate <= last && (a.disposedOn === null || a.disposedOn >= first),
  );
}

/** What stops the annual file of `year` (the checks of ADR-0055 for this file). */
export async function saftAnnualReadiness(
  c: PoolClient,
  year: number,
): Promise<{ version: string | null; issues: SaftIssue[] }> {
  const issues: SaftIssue[] = [];
  const error = (code: string, message: string, href?: string) =>
    issues.push({ severity: 'error', code, message, ...(href ? { href } : {}) });
  const version = await saftVersionOn(c, `${year}-12-31`);
  if (!version) {
    error('no_version', `За ${year} г. няма заредена версия на SAF-T.`);
    return { version, issues };
  }
  const fy = await c.query<{ currency: string }>(
    'SELECT ledger_currency::text AS currency FROM app.fiscal_year WHERE year = $1',
    [year],
  );
  if (!fy.rows[0]) error('no_year', `Фирмата няма финансова година ${year}.`);
  else if (fy.rows[0].currency !== 'EUR') {
    error('not_eur', `Книгите за ${year} г. не са в евро (DefaultCurrencyCode е само EUR).`);
  }
  const company = await c.query<{ eik: string | null }>(
    'SELECT eik FROM app.company WHERE id = app.current_company_id()',
  );
  if (!company.rows[0]?.eik) {
    error('company_eik', 'Фирмата няма ЕИК (RegistrationNumber в заглавната част).', '/companies');
  }
  if (!(await saftCompanyProfile(c))) {
    error(
      'company_profile',
      'Липсват адресът, лицето за контакт или групата на фирмата (заглавната част на файла).',
      '/saft#company',
    );
  }
  const banks = await c.query('SELECT 1 FROM app.bank_account WHERE is_active LIMIT 1');
  if (!banks.rowCount) {
    error(
      'company_bank',
      'Фирмата няма активна банкова сметка (задължителна в заглавната част).',
      '/bank',
    );
  }
  const assets = await assetsOfYear(c, year);
  const accounts = await assetAccounts(c);
  const parties = await partiesOf(c, assets);
  const changes = await loadChanges(c, null);
  for (const a of assets) {
    const acct = accounts.get(a.id);
    if (!acct?.saft_code) {
      error(
        'asset_account',
        `Актив ${a.inventoryNo}: сметката ${acct?.code ?? ''} няма код по SAF-T.`,
        '/accounts/saft',
      );
    }
    const p = a.counterpartyId ? parties.get(a.counterpartyId) : null;
    if (p && !p.city?.trim()) {
      error(
        'party_no_city',
        `Доставчик ${p.name} на актив ${a.inventoryNo}: няма населено място.`,
        `/counterparties/${p.id}`,
      );
    }
    if (a.taxCategory !== null) {
      const plans = await plansOf(c, a, changes.get(a.id) ?? [], a.disposedOn);
      if (!plans.tax.ok) {
        error('asset_tax_plan', `Актив ${a.inventoryNo}: ${plans.tax.reason}`, `/assets/${a.id}`);
      }
    }
  }
  return { version, issues };
}

async function assetAccounts(c: PoolClient): Promise<Map<string, AssetAccount>> {
  const r = await c.query<AssetAccount & { id: string }>(
    `SELECT f.id, a.id AS account_id, a.code, a.saft_account_code AS saft_code
     FROM app.fixed_asset f JOIN app.account a ON a.id = f.asset_account_id`,
  );
  return new Map(r.rows.map((x) => [x.id, x]));
}

async function partiesOf(c: PoolClient, assets: FixedAsset[]): Promise<Map<string, Party>> {
  const ids = [...new Set(assets.map((a) => a.counterpartyId).filter((x): x is string => !!x))];
  const r = await c.query<Party>(
    `SELECT id, name, eik, vat_number, country, address, city FROM app.counterparty
     WHERE id = ANY($1)`,
    [ids],
  );
  return new Map(r.rows.map((p) => [p.id, p]));
}

export type SaftAnnualSummary = {
  fileName: string;
  version: string;
  assets: number;
  transactions: number;
  costEnd: string;
  accumulated: string;
  depreciation: string;
  taxDepreciation: string;
};

export type SaftAnnualResult =
  { ok: true; summary: SaftAnnualSummary } | { ok: false; issues: SaftIssue[] };

type DepLine = {
  asset_id: string;
  amount: string;
  currency: 'BGN' | 'EUR';
  end_date: string;
  number: number | null;
};

/** Writes the annual file of the current company for `year` through `write`. */
export async function writeSaftAnnual(
  c: PoolClient,
  o: {
    year: number;
    keys: FieldKeys;
    companyId: string;
    software: SaftSoftware;
    write: (chunk: string) => Promise<void> | void;
  },
): Promise<SaftAnnualResult> {
  const Y = o.year;
  const first = `${Y}-01-01`;
  const last = `${Y}-12-31`;
  const ready = await saftAnnualReadiness(c, Y);
  if (!ready.version || ready.issues.length) return { ok: false, issues: ready.issues };
  const version = ready.version;
  const company = (
    await c.query<{ eik: string; name: string }>(
      'SELECT eik, name FROM app.company WHERE id = app.current_company_id()',
    )
  ).rows[0];
  const profile = await saftCompanyProfile(c);
  if (!company || !profile) throw new Error('SAF-T company data missing after readiness');
  const own: SaftAssetSupplier = {
    name: company.name,
    id: `10${company.eik}`,
    address: {
      street: profile.street,
      number: profile.number,
      city: profile.city,
      postalCode: profile.postalCode,
      region: profile.region,
      country: 'BG',
    },
  };

  const assets = await assetsOfYear(c, Y);
  const accounts = await assetAccounts(c);
  const parties = await partiesOf(c, assets);
  const changes = await loadChanges(c, null);
  const lines = await c.query<DepLine>(
    `SELECT l.asset_id, l.amount::text, l.currency::text AS currency, p.end_date::text, e.number
     FROM app.depreciation_line l
     JOIN app.depreciation_run r ON r.id = l.run_id
     JOIN app.period p ON p.id = r.period_id
     JOIN app.journal_entry e ON e.id = r.entry_id
     WHERE p.end_date <= $1 AND app.depreciation_run_is_live(r.entry_id)
     ORDER BY p.end_date, e.number`,
    [last],
  );
  const disposals = new Map(
    (
      await c.query<{
        asset_id: string;
        kind: DisposalKind;
        disposal_date: string;
        document: string | null;
        number: number | null;
      }>(
        `SELECT d.asset_id, d.kind, d.disposal_date::text, d.document, e.number
         FROM app.fixed_asset_disposal d LEFT JOIN app.journal_entry e ON e.id = d.entry_id
         WHERE app.depreciation_run_is_live(d.entry_id)`,
      )
    ).rows.map((d) => [d.asset_id, d]),
  );
  /**
   * The GL entry of a movement (SD.AT.9): the posted debit of the asset's account in the year
   * with the document's number, else on the movement's date for its amount; "0" if none.
   */
  const entryOf = async (
    accountId: string,
    document: string | null,
    date: string,
    amount: Decimal,
  ) => {
    const r = await c.query<{ number: number }>(
      `SELECT e.number FROM app.journal_line l
       JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
       WHERE l.account_id = $1 AND l.side = 'D' AND e.entry_date BETWEEN $3 AND $4
         AND (l.document_number = $2 OR (e.entry_date = $5 AND l.amount = $6))
       ORDER BY (l.document_number = $2) DESC NULLS LAST, e.entry_date, e.number LIMIT 1`,
      [accountId, document, first, last, date, amount.toFixed(2)],
    );
    return r.rows[0] ? String(r.rows[0].number) : '0';
  };

  const supplierOf = (a: FixedAsset): SaftAssetSupplier => {
    const p = a.counterpartyId ? parties.get(a.counterpartyId) : undefined;
    if (!p) return own; // MF.A.5: no supplier on record → the filer's own data.
    return {
      name: p.name,
      id: saftPartyId({ id: p.id, eik: p.eik, vatNumber: p.vat_number, country: p.country }).value,
      address: { street: p.address, city: p.city ?? '', country: p.country },
    };
  };

  const assetBlocks: string[] = [];
  const transactions: SaftAssetTransaction[] = [];
  let costEnd = new Decimal(0);
  let accumulatedEnd = new Decimal(0);
  let depreciationTotal = new Decimal(0);
  let taxTotal = new Decimal(0);

  for (const a of assets) {
    const acct = accounts.get(a.id);
    if (!acct?.saft_code) continue; // refused by the readiness check
    const ch = changes.get(a.id) ?? [];
    const acquiredInYear = inYear(a.acquisitionDate, Y);
    const disposedInYear = inYear(a.disposedOn, Y);
    const endDate = a.disposedOn !== null && a.disposedOn <= last ? a.disposedOn : last;
    const before = `${Y - 1}-12-31`;
    const planBefore = acquiredInYear ? null : await plansOf(c, a, ch, before);
    const planEnd = await plansOf(c, a, ch, endDate);
    const costBefore = planBefore
      ? eur(planBefore.accounting.end.cost, planBefore.accounting.end.currency)
      : new Decimal(0);
    const costAtEnd = eur(planEnd.accounting.end.cost, planEnd.accounting.end.currency);
    const acquisitionCost = eur(a.cost, a.currency);
    // Accruals in the books; an asset taken over during the year counts its opening value
    // as held at the start (ADR-0058).
    const mine = lines.rows.filter((l) => l.asset_id === a.id);
    const sum = (rows: DepLine[], cur: 'BGN' | 'EUR') =>
      rows.filter((l) => l.currency === cur).reduce((s, l) => s.plus(l.amount), new Decimal(0));
    const prior = mine.filter((l) => l.end_date < first);
    const current = mine.filter((l) => l.end_date >= first);
    const opening = a.opening && a.opening.date <= last ? a.opening : null;
    const accumulatedBefore = postedAccumulated({
      currency: 'EUR',
      opening,
      postedBgn: sum(prior, 'BGN').toFixed(2),
      postedEur: sum(prior, 'EUR').toFixed(2),
    });
    const accumulatedAtEnd = postedAccumulated({
      currency: 'EUR',
      opening,
      postedBgn: sum(mine, 'BGN').toFixed(2),
      postedEur: sum(mine, 'EUR').toFixed(2),
    });
    const depreciation = new Decimal(accumulatedAtEnd).minus(accumulatedBefore);
    const sap = saftSapValues({
      acquiredInYear,
      disposedInYear,
      acquisitionCost,
      costBefore,
      costAtEnd,
      accumulatedBefore,
      accumulatedAtEnd,
      depreciation,
    });

    // The tax plan (ЗКПО), up to the real write-off.
    const improvements = ch.filter((x) => x.kind === 'improvement' && inYear(x.date, Y));
    const suspends = ch.filter(
      (x) => (x.kind === 'suspend' || x.kind === 'resume') && inYear(x.date, Y),
    );
    let dap: SaftDapValues = {
      valuationClass: SAFT_ASSET_CLASS[a.kind],
      category: 0,
      das: '0',
      accruedBefore: '0',
      taxValueBefore: '0',
      ratePercent: '0',
      monthChange: '0',
      monthSuspendResume: '0',
      monthWriteOffAccounting: '0',
      monthWriteOffTax: '0',
      months: 0,
      depreciation: '0',
      accumulated: '0',
      taxValueEnd: '0',
    };
    if (a.taxCategory !== null) {
      const plans = await plansOf(c, a, ch, a.disposedOn);
      if (plans.tax.ok) {
        const plan = plans.tax.plan;
        const row = plan.years.find((y) => y.year === Y);
        const prev = plan.years.filter((y) => y.year < Y).at(-1);
        let das0 = new Decimal(0);
        let acc0 = new Decimal(0);
        if (!acquiredInYear) {
          if (prev && prev.currency === 'BGN' && plan.conversion) {
            das0 = new Decimal(plan.conversion.das);
            acc0 = new Decimal(plan.conversion.accumulated);
          } else if (prev) {
            das0 = eur(prev.das, prev.currency);
            acc0 = eur(prev.accumulated, prev.currency);
          } else {
            das0 = acquisitionCost;
            acc0 = a.opening?.taxAccumulated
              ? eur(a.opening.taxAccumulated, a.opening.currency)
              : new Decimal(0);
          }
        }
        const writtenOff = plan.writeOff?.year === Y;
        let lastMonth = 0;
        if (writtenOff && plan.writeOff?.month == null && row && row.months > 0) {
          // Fully depreciated in the year (чл. 60, ал. 1): the last month with depreciation.
          const firstYear = plan.years[0]?.year === Y && a.putInUseDate !== null;
          const start = firstYear
            ? monthOf(a.putInUseDate ?? first) + (plans.tax.start === 'next_month' ? 1 : 0)
            : 1;
          lastMonth = Math.min(12, start + row.months - 1);
        }
        const taxDep = row ? new Decimal(row.amount) : new Decimal(0);
        taxTotal = taxTotal.plus(taxDep);
        dap = {
          ...dap,
          category: a.taxCategory,
          das: (row ? new Decimal(row.das) : acquiredInYear ? acquisitionCost : das0).toFixed(2),
          accruedBefore: acc0.toFixed(2),
          taxValueBefore: das0.minus(acc0).toFixed(2),
          ratePercent: new Decimal(row?.ratePercent ?? plans.tax.ratePercent).toFixed(),
          monthChange: saftMonths(improvements.map((x) => monthOf(x.date))),
          monthSuspendResume: saftMonths(suspends.map((x) => monthOf(x.date))),
          monthWriteOffAccounting:
            disposedInYear && a.disposedOn ? String(monthOf(a.disposedOn)) : '0',
          monthWriteOffTax: writtenOff ? String(plan.writeOff?.month ?? lastMonth) : '0',
          months: row?.months ?? 0,
          depreciation: taxDep.toFixed(2),
          accumulated: (row ? new Decimal(row.accumulated) : acc0).toFixed(2),
          taxValueEnd: writtenOff
            ? '0.00'
            : (row
                ? new Decimal(row.taxValue)
                : acquiredInYear
                  ? acquisitionCost
                  : das0.minus(acc0)
              ).toFixed(2),
        };
      }
    }

    const supplier = supplierOf(a);
    // The life at the end of the year: the latest change that set one.
    const life =
      ch.filter((x) => x.usefulLifeMonths !== null && x.date <= endDate).at(-1)?.usefulLifeMonths ??
      a.usefulLifeMonths;
    assetBlocks.push(
      assetXml({
        id: a.inventoryNo,
        saftCode: acct.saft_code,
        description: a.name,
        suppliers: [supplier],
        acquisitionDate: a.acquisitionDate,
        startUpDate: a.putInUseDate,
        sapClass: acct.saft_code,
        lifeMonths: life,
        sap,
        dap,
      }),
    );
    costEnd = costEnd.plus(sap.costEnd);
    accumulatedEnd = accumulatedEnd.plus(sap.accumulated);
    depreciationTotal = depreciationTotal.plus(sap.depreciation);

    // The movements of the year, in date order, with the book value after each.
    type Ev = {
      key: string;
      order: number;
      make: (bv: Decimal) => [SaftAssetTransaction, Decimal];
    };
    const events: Ev[] = [];
    if (acquiredInYear) {
      const tid = await entryOf(acct.account_id, a.document, a.acquisitionDate, acquisitionCost);
      events.push({
        key: a.acquisitionDate,
        order: 0,
        make: () => [
          {
            id: `A-${a.inventoryNo}`,
            assetId: a.inventoryNo,
            type: SAFT_ASSET_MOVEMENT.acquisition,
            description: 'Придобиване',
            date: a.acquisitionDate,
            party: supplier,
            transactionId: tid,
            cost: acquisitionCost,
            bookValueAfter: acquisitionCost,
            amount: acquisitionCost,
          },
          acquisitionCost,
        ],
      });
    }
    for (const imp of improvements) {
      const amount = eur(imp.amount ?? '0', imp.currency ?? 'EUR');
      const tid = await entryOf(acct.account_id, imp.document, imp.date, amount);
      events.push({
        key: imp.date,
        order: 1,
        make: (bv) => [
          {
            id: `I-${a.inventoryNo}-${imp.id.slice(0, 8)}`,
            assetId: a.inventoryNo,
            type: SAFT_ASSET_MOVEMENT.other,
            description: 'Подобрение',
            date: imp.date,
            party: null,
            transactionId: tid,
            cost: amount,
            bookValueAfter: bv.plus(amount),
            amount,
          },
          bv.plus(amount),
        ],
      });
    }
    for (const l of current) {
      const amount = eur(l.amount, l.currency);
      events.push({
        key: l.end_date,
        order: 2,
        make: (bv) => [
          {
            id: `D-${l.number ?? 0}-${a.inventoryNo}`,
            assetId: a.inventoryNo,
            type: SAFT_ASSET_MOVEMENT.depreciation,
            description: 'Амортизация',
            date: l.end_date,
            party: null,
            transactionId: String(l.number ?? 0),
            cost: null,
            bookValueAfter: bv.minus(amount),
            amount,
          },
          bv.minus(amount),
        ],
      });
    }
    const d = disposals.get(a.id);
    if (d && disposedInYear) {
      const type =
        d.kind === 'sale'
          ? SAFT_ASSET_MOVEMENT.sale
          : d.kind === 'scrap'
            ? SAFT_ASSET_MOVEMENT.scrap
            : SAFT_ASSET_MOVEMENT.shortage;
      // After the accruals of its month: the run of the write-off month charges the asset up
      // to the write-off (ADR-0035) although it is dated the month's last day.
      events.push({
        key: `${d.disposal_date.slice(0, 7)}-99`,
        order: 3,
        make: (bv) => [
          {
            id: `W-${a.inventoryNo}`,
            assetId: a.inventoryNo,
            type,
            description: d.kind === 'sale' ? 'Продажба' : d.kind === 'scrap' ? 'Брак' : 'Липса',
            date: d.disposal_date,
            party: null,
            transactionId: String(d.number ?? 0),
            cost: costAtEnd,
            bookValueAfter: 0,
            amount: bv,
          },
          new Decimal(0),
        ],
      });
    }
    events.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : x.order - y.order));
    let bv = new Decimal(sap.bookValueBegin);
    if (acquiredInYear) bv = new Decimal(0);
    for (const e of events) {
      const [t, next] = e.make(bv);
      transactions.push(t);
      bv = next;
    }
  }

  await o.write(AUDIT_FILE_OPEN);
  await o.write(
    await saftHeaderXml(c, {
      keys: o.keys,
      companyId: o.companyId,
      software: o.software,
      version,
      from: first,
      to: last,
      kind: 'A',
    }),
  );
  await o.write(tagOpen('MasterFilesAnnual'));
  await o.write(tagOpen('Assets'));
  for (const b of assetBlocks) await o.write(b);
  await o.write(tagClose('Assets'));
  await o.write(tagClose('MasterFilesAnnual'));
  await o.write(tagOpen('SourceDocumentsAnnual'));
  await o.write(tagOpen('AssetTransactions'));
  await o.write(tx('NumberOfAssetTransactions', String(transactions.length)));
  for (const t of transactions) await o.write(assetTransactionXml(t));
  if (transactions.length === 0) await o.write(placeholderAssetTransactionXml());
  await o.write(tagClose('AssetTransactions'));
  await o.write(tagClose('SourceDocumentsAnnual'));
  await o.write(AUDIT_FILE_CLOSE);

  return {
    ok: true,
    summary: {
      fileName: saftAnnualFileName(company.eik, Y),
      version,
      assets: assetBlocks.length,
      transactions: transactions.length,
      costEnd: costEnd.toFixed(2),
      accumulated: accumulatedEnd.toFixed(2),
      depreciation: depreciationTotal.toFixed(2),
      taxDepreciation: taxTotal.toFixed(2),
    },
  };
}
