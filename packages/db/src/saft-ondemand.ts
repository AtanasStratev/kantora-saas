import {
  AUDIT_FILE_CLOSE,
  AUDIT_FILE_OPEN,
  SAFT_PLACEHOLDER_PRODUCT,
  SAFT_STOCK_PARTY,
  movementTypeTableXml,
  physicalStockXml,
  placeholderPhysicalStockXml,
  placeholderStockMovementXml,
  productXml,
  saftMovementTotals,
  saftOnDemandFileName,
  saftPartyId,
  stockMovementXml,
  tagClose,
  tagOpen,
  tx,
  uomTableXml,
  type SaftIssue,
  type SaftStockMovementLine,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import type { PoolClient } from 'pg';
import type { FieldKeys } from './field-crypto';
import { saftCompanyProfile, saftHeaderXml, type SaftSoftware } from './saft-monthly';
import { saftVersionOn } from './saft-nomenclature';
import { stockSummaryFor } from './stock';

/**
 * The SAF-T file on request (phase 8 step 7, ADR-0059): products, stock per warehouse at the
 * start and the end of the period and the movements of goods, from the warehouse of ADR-0056.
 * One read-only snapshot (withTenant `snapshot`).
 */

/** The warehouse starts in 2026 (ADR-0056): the file covers dates from 01.01.2026. */
export const SAFT_STOCK_FROM = '2026-01-01';

/** What stops the file on request for from..to. */
export async function saftOnDemandReadiness(
  c: PoolClient,
  from: string,
  to: string,
): Promise<{ version: string | null; issues: SaftIssue[] }> {
  const issues: SaftIssue[] = [];
  const error = (code: string, message: string, href?: string) =>
    issues.push({ severity: 'error', code, message, ...(href ? { href } : {}) });
  if (from > to) {
    error('period', 'Началната дата е след крайната.');
    return { version: null, issues };
  }
  if (from < SAFT_STOCK_FROM) {
    error('period', 'Складът се води от 01.01.2026; периодът започва по-рано.');
  }
  const version = await saftVersionOn(c, to);
  if (!version) {
    error('no_version', 'За края на периода няма заредена версия на SAF-T.');
    return { version, issues };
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
  // The inventory accounts of the items moved or held up to the end of the period.
  const accounts = await c.query<{ code: string }>(
    `SELECT DISTINCT a.code FROM app.stock_item i JOIN app.account a ON a.id = i.account_id
     WHERE a.saft_account_code IS NULL AND EXISTS (
       SELECT 1 FROM app.stock_movement_line l JOIN app.stock_movement m ON m.id = l.movement_id
       WHERE l.item_id = i.id AND m.status = 'posted' AND m.movement_date <= $1)
     ORDER BY a.code`,
    [to],
  );
  for (const a of accounts.rows) {
    error('stock_account', `Сметката ${a.code} на артикули няма код по SAF-T.`, '/accounts/saft');
  }
  return { version, issues };
}

export type SaftOnDemandSummary = {
  fileName: string;
  version: string;
  products: number;
  positions: number;
  movements: number;
  lines: number;
  received: string;
  issued: string;
  openingValue: string;
  closingValue: string;
};

export type SaftOnDemandResult =
  { ok: true; summary: SaftOnDemandSummary } | { ok: false; issues: SaftIssue[] };

type MovementRow = {
  id: string;
  year: number;
  number: number;
  date: string;
  posted_on: string;
  movement_type: string;
  warehouse: string;
  to_warehouse: string | null;
  document_type: string | null;
  document_number: string | null;
  description: string;
  entry_number: number | null;
  author: string | null;
  cp_id: string | null;
  cp_eik: string | null;
  cp_vat: string | null;
  cp_country: string | null;
};

type LineRow = {
  movement_id: string;
  line_no: number;
  item_code: string;
  uom_code: string;
  saft_code: string;
  quantity: string;
  value: string;
};

/** Writes the file on request of the current company for from..to through `write`. */
export async function writeSaftOnDemand(
  c: PoolClient,
  o: {
    from: string;
    to: string;
    keys: FieldKeys;
    companyId: string;
    software: SaftSoftware;
    write: (chunk: string) => Promise<void> | void;
  },
): Promise<SaftOnDemandResult> {
  const ready = await saftOnDemandReadiness(c, o.from, o.to);
  if (!ready.version || ready.issues.length) return { ok: false, issues: ready.issues };
  const version = ready.version;
  const company = (
    await c.query<{ eik: string }>(
      'SELECT eik FROM app.company WHERE id = app.current_company_id()',
    )
  ).rows[0];
  if (!company) throw new Error('SAF-T company data missing after readiness');
  const ownId = `10${company.eik}`;

  // Stock per item and warehouse: positions held or moved in the period (ADR-0056 summary:
  // an opening stock dated inside the period counts as opening, it is not a movement).
  const summary = (await stockSummaryFor(c, o.from, o.to)).filter(
    (r) =>
      !new Decimal(r.openingQty).isZero() ||
      !new Decimal(r.closingQty).isZero() ||
      !new Decimal(r.inQty).isZero() ||
      !new Decimal(r.outQty).isZero(),
  );
  const items = await c.query<{
    id: string;
    code: string;
    name: string;
    product_group: string | null;
    commodity_code: string;
    uom_code: string;
    inventory_type: string;
  }>(
    `SELECT id, code, name, product_group, commodity_code, uom_code, inventory_type
     FROM app.stock_item WHERE id = ANY($1) ORDER BY code COLLATE "C"`,
    [[...new Set(summary.map((r) => r.itemId))]],
  );
  const itemById = new Map(items.rows.map((i) => [i.id, i]));
  const method = (await c.query<{ method: string }>('SELECT method FROM app.stock_setting')).rows[0]
    ?.method;
  const units = new Map<string, string>();
  for (const u of (
    await c.query<{ code: string; name: string }>(
      `SELECT code, name FROM app.saft_nomenclature WHERE version = $1 AND kind = 'uom'
       AND code = ANY($2)`,
      [version, [...new Set(items.rows.map((i) => i.uom_code))]],
    )
  ).rows) {
    units.set(u.code, u.name);
  }
  if (units.size === 0) units.set('H87', 'бройка');
  const types = await c.query<{ code: string; name: string }>(
    `SELECT code, name FROM app.saft_nomenclature WHERE version = $1 AND kind = 'stock_movement'
     ORDER BY code::int`,
    [version],
  );
  const typeName = new Map(types.rows.map((t) => [t.code, t.name]));

  // Movements of the period (not the opening stock), in date and number order.
  const movements = await c.query<MovementRow>(
    `SELECT m.id, m.year, m.number, to_char(m.movement_date, 'YYYY-MM-DD') AS date,
            to_char((m.created_at AT TIME ZONE 'Europe/Sofia')::date, 'YYYY-MM-DD') AS posted_on,
            m.movement_type, w.code AS warehouse, tw.code AS to_warehouse,
            m.document_type, m.document_number, m.description, e.number AS entry_number,
            u.full_name AS author, cp.id AS cp_id, cp.eik AS cp_eik, cp.vat_number AS cp_vat,
            cp.country AS cp_country
     FROM app.stock_movement m
     JOIN app.warehouse w ON w.id = m.warehouse_id
     LEFT JOIN app.warehouse tw ON tw.id = m.to_warehouse_id
     LEFT JOIN app.journal_entry e ON e.id = m.entry_id
     LEFT JOIN app.users u ON u.id = m.created_by
     LEFT JOIN app.counterparty cp ON cp.id = m.counterparty_id
     WHERE m.status = 'posted' AND m.movement_type <> 'opening'
       AND m.movement_date BETWEEN $1 AND $2
     ORDER BY m.movement_date, m.year, m.number`,
    [o.from, o.to],
  );
  const lines = await c.query<LineRow>(
    `SELECT l.movement_id, l.line_no, i.code AS item_code, i.uom_code,
            a.saft_account_code AS saft_code, l.quantity::text, l.value::text
     FROM app.stock_movement_line l
     JOIN app.stock_item i ON i.id = l.item_id
     JOIN app.account a ON a.id = i.account_id
     WHERE l.movement_id = ANY($1) ORDER BY l.movement_id, l.line_no`,
    [movements.rows.map((m) => m.id)],
  );
  const linesOf = new Map<string, LineRow[]>();
  for (const l of lines.rows)
    linesOf.set(l.movement_id, [...(linesOf.get(l.movement_id) ?? []), l]);

  const usedTypes = new Set(movements.rows.map((m) => m.movement_type));
  const signed: string[] = [];
  const blocks: string[] = [];
  for (const m of movements.rows) {
    const direction =
      m.movement_type === '80'
        ? 'transfer'
        : ['10', '20', '40', '60', '110'].includes(m.movement_type)
          ? 'in'
          : 'out';
    // SD.MG.21/22: the counterparty on its side and "0" on the other; none: own ID twice.
    const side = SAFT_STOCK_PARTY[m.movement_type];
    const party =
      m.cp_id && side
        ? saftPartyId({
            id: m.cp_id,
            eik: m.cp_eik,
            vatNumber: m.cp_vat,
            country: m.cp_country ?? 'BG',
          }).value
        : null;
    const customerId = party ? (side === 'customer' ? party : '0') : ownId;
    const supplierId = party ? (side === 'supplier' ? party : '0') : ownId;
    const subType = typeName.get(m.movement_type) ?? m.movement_type;
    const out: SaftStockMovementLine[] = [];
    for (const l of linesOf.get(m.id) ?? []) {
      const base = {
        account: l.saft_code,
        transactionId: m.entry_number === null ? '0' : String(m.entry_number),
        customerId,
        supplierId,
        product: l.item_code,
        uom: l.uom_code,
        bookValue: l.value,
        subType,
        comments: m.description,
      };
      if (direction === 'transfer') {
        // One line out of the source warehouse and one into the target (ADR-0059).
        out.push({ ...base, shipFrom: m.warehouse, shipTo: null, quantity: `-${l.quantity}` });
        out.push({ ...base, shipFrom: null, shipTo: m.to_warehouse, quantity: l.quantity });
      } else if (direction === 'in') {
        out.push({ ...base, shipFrom: null, shipTo: m.warehouse, quantity: l.quantity });
      } else {
        out.push({ ...base, shipFrom: m.warehouse, shipTo: null, quantity: `-${l.quantity}` });
      }
    }
    for (const l of out) signed.push(new Decimal(l.quantity).toString());
    const reference = `${m.year}/${m.number}`;
    blocks.push(
      stockMovementXml({
        reference,
        date: m.date,
        postingDate: m.posted_on,
        type: m.movement_type,
        sourceId: m.author ?? '0',
        systemId: reference,
        documentType: m.document_type ?? 'Складов документ',
        documentNumber: m.document_number ?? reference,
        lines: out,
      }),
    );
  }
  const totals = saftMovementTotals(signed);

  await o.write(AUDIT_FILE_OPEN);
  await o.write(
    await saftHeaderXml(c, {
      keys: o.keys,
      companyId: o.companyId,
      software: o.software,
      version,
      from: o.from,
      to: o.to,
      kind: 'D',
    }),
  );
  await o.write(tagOpen('MasterFilesOnDemand'));
  // MF.MT: the types of the movements in the file; all of the nomenclature when none moved.
  await o.write(
    movementTypeTableXml(
      usedTypes.size ? types.rows.filter((t) => usedTypes.has(t.code)) : types.rows,
    ),
  );
  await o.write(uomTableXml([...units.entries()].map(([code, name]) => ({ code, name }))));
  await o.write(tagOpen('Products'));
  for (const i of items.rows) {
    await o.write(
      productXml({
        code: i.code,
        name: i.name,
        group: i.product_group,
        commodityCode: i.commodity_code,
        uom: i.uom_code,
        valuation: method === 'fifo' ? 'FIFO' : method ? 'Average cost' : null,
      }),
    );
  }
  if (items.rows.length === 0) await o.write(productXml(SAFT_PLACEHOLDER_PRODUCT));
  await o.write(tagClose('Products'));
  await o.write(tagOpen('PhysicalStock'));
  let openingValue = new Decimal(0);
  let closingValue = new Decimal(0);
  for (const r of summary) {
    const item = itemById.get(r.itemId);
    if (!item) continue;
    openingValue = openingValue.plus(r.openingValue);
    closingValue = closingValue.plus(r.closingValue);
    await o.write(
      physicalStockXml({
        warehouse: r.warehouse_code,
        product: item.code,
        productType: item.inventory_type,
        commodityCode: item.commodity_code,
        ownerId: ownId,
        uom: item.uom_code,
        openingQty: r.openingQty,
        openingValue: r.openingValue,
        closingQty: r.closingQty,
        closingValue: r.closingValue,
      }),
    );
  }
  if (summary.length === 0) await o.write(placeholderPhysicalStockXml(ownId));
  await o.write(tagClose('PhysicalStock'));
  await o.write(tagClose('MasterFilesOnDemand'));
  await o.write(tagOpen('SourceDocumentsOnDemand'));
  await o.write(tagOpen('MovementOfGoods'));
  await o.write(tx('NumberOfMovementLines', String(totals.lines)));
  await o.write(tx('TotalQuantityReceived', totals.received));
  await o.write(tx('TotalQuantityIssued', totals.issued));
  for (const b of blocks) await o.write(b);
  if (blocks.length === 0) await o.write(placeholderStockMovementXml());
  await o.write(tagClose('MovementOfGoods'));
  await o.write(tagClose('SourceDocumentsOnDemand'));
  await o.write(AUDIT_FILE_CLOSE);

  return {
    ok: true,
    summary: {
      fileName: saftOnDemandFileName(company.eik, o.from, o.to),
      version,
      products: items.rows.length,
      positions: summary.length,
      movements: blocks.length,
      lines: totals.lines,
      received: totals.received,
      issued: totals.issued,
      openingValue: openingValue.toFixed(2),
      closingValue: closingValue.toFixed(2),
    },
  };
}
