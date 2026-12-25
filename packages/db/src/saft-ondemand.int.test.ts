/**
 * The SAF-T file on request (phase 8 step 7, ADR-0059): stock per warehouse at the start and
 * the end of the period and the movements of goods. The file is refused while the header
 * data or the SAF-T codes are missing; then every position rolls forward (opening + lines =
 * closing, by quantity and value), the closing values equal the stock of the inventory
 * accounts and their ledger balances, and the parties follow SD.MG.21/22. Names and numbers
 * are fictitious. Set SAFT_OUT to a path to keep the file (XSD check).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import Decimal from 'decimal.js';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBankAccount } from './bank-accounts';
import { parseFieldKeys } from './field-crypto';
import { writeSaftOnDemand } from './saft-ondemand';
import { checkSaftFile } from './saft-check';
import { setAccountSaft } from './saft-mapping';
import { saveSaftCompanyProfile } from './saft-monthly';
import {
  postStockMovement,
  saveStockItem,
  saveWarehouse,
  setStockMethod,
  stockReconciliation,
  type StockMovementInput,
} from './stock';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const key = () => randomBytes(32).toString('base64');
const keys = parseFieldKeys(`v1:${key()}`, 'v1', key());
const YEAR = Math.max(new Date().getFullYear(), 2026);
const day = (m: number, d: number) =>
  `${YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const EIK = `9999${String(Date.now()).slice(-5)}`;
const SOFTWARE = { company: 'Тест', id: 'kantora', version: '1.0' };
const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
let other: Ctx;
const acc: Record<string, string> = {};
let w1: string;
let w2: string;
let item: string;
let item2: string;
let supplier: string;
let customer: string;

async function company(name: string): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Склад') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company($1) AS id`, [name])).rows[0]!.id,
  );
  return { userId, officeId, companyId };
}

const mv = (over: Partial<StockMovementInput>): StockMovementInput => ({
  date: day(11, 2),
  type: '10',
  warehouseId: w1,
  toWarehouseId: null,
  counterpartyId: null,
  documentType: null,
  documentNumber: null,
  documentDate: null,
  description: '',
  contraAccountId: null,
  lines: [],
  ...over,
});
const post = async (m: Partial<StockMovementInput>) => {
  const r = await postStockMovement(app, owner, mv(m));
  if (!r.ok) throw new Error(r.problems.join(' '));
  return r;
};

async function file(from: string, to: string, ctx: Ctx = owner) {
  let xml = '';
  const r = await withTenant(
    app,
    ctx,
    (c) =>
      writeSaftOnDemand(c, {
        from,
        to,
        keys,
        companyId: ctx.companyId,
        software: SOFTWARE,
        write: (s) => {
          xml += s;
        },
      }),
    { snapshot: true },
  );
  return { r, xml };
}

const all = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<nsSAFT:${tag}>([^<]*)</nsSAFT:${tag}>`, 'g'))].map(
    (m) => m[1] ?? '',
  );

beforeAll(async () => {
  owner = await company('SAF-T склад ООД');
  other = await company('Чужда фирма');
  await withTenant(app, owner, async (c) => {
    for (const [code, needs] of [
      ['304', false],
      ['302', false],
      ['401', true],
      ['411', true],
      ['503', false],
      ['702', false],
      ['601', false],
      ['123', false],
    ] as const) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`, needs],
        )
      ).rows[0]!.id;
    }
    const cp = async (name: string, eik: string) =>
      (
        await c.query<{ id: string }>(
          `INSERT INTO app.counterparty (office_id, company_id, name, eik) VALUES ($1, $2, $3, $4) RETURNING id`,
          [owner.officeId, owner.companyId, name, eik],
        )
      ).rows[0]!.id;
    supplier = await cp('Доставчик ООД', '999900011');
    customer = await cp('Клиент ООД', '999900012');
  });
  expect((await setStockMethod(app, owner, 'fifo')).ok).toBe(true);
  const a = await saveWarehouse(app, owner, null, { code: 'С1', name: 'Основен склад' });
  const b = await saveWarehouse(app, owner, null, { code: 'С2', name: 'Магазин' });
  if (!a.ok || !b.ok) throw new Error('warehouse');
  w1 = a.id;
  w2 = b.id;
  const i = await saveStockItem(app, owner, null, {
    code: 'A-1',
    name: 'Стока А',
    inventoryType: '30',
    uomCode: 'H87',
    commodityCode: '0',
    productGroup: null,
    accountId: acc['304']!,
  });
  const j = await saveStockItem(app, owner, null, {
    code: 'M-1',
    name: 'Материал М',
    inventoryType: '10',
    uomCode: 'KGM',
    commodityCode: '0',
    productGroup: 'Суровини',
    accountId: acc['302']!,
  });
  if (!i.ok || !j.ok) throw new Error('items');
  item = i.id;
  item2 = j.id;

  // 01.11: opening stock (with its opening entry); 02.11: a purchase. Both before the period
  // 05.11–30.11 of the first file (version 1.0.3 is in force from 01.11.2026).
  await post({
    date: day(11, 1),
    type: 'opening',
    lines: [
      { itemId: item, quantity: '10', value: '20.00' },
      { itemId: item2, quantity: '2.5', value: '5.00' },
    ],
  });
  await withTenant(app, owner, async (c) => {
    const p = (
      await c.query<{ id: string }>(
        'SELECT id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
        [day(11, 1)],
      )
    ).rows[0]!.id;
    const e = (
      await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, $4, 'Начални салда', $5) RETURNING id`,
        [owner.officeId, owner.companyId, p, day(11, 1), owner.userId],
      )
    ).rows[0]!.id;
    for (const [n, a, side, amount] of [
      [1, '304', 'D', '20.00'],
      [2, '302', 'D', '5.00'],
      [3, '123', 'C', '25.00'],
    ] as const) {
      await c.query(
        `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [owner.officeId, owner.companyId, e, n, acc[a], side, amount],
      );
    }
    await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [e]);
  });
  await post({
    date: day(11, 2),
    contraAccountId: acc['401']!,
    counterpartyId: supplier,
    documentType: 'Фактура',
    documentNumber: '0000000101',
    documentDate: day(11, 2),
    lines: [{ itemId: item, quantity: '10', value: '30.00' }],
  });
  // In the period: a sale to a customer, a transfer, materials to production, a purchase.
  await post({
    date: day(11, 5),
    type: '30',
    contraAccountId: acc['702']!,
    counterpartyId: customer,
    documentType: 'Фактура',
    documentNumber: '0000000201',
    lines: [{ itemId: item, quantity: '15', value: null }],
  });
  await post({
    date: day(11, 10),
    type: '80',
    toWarehouseId: w2,
    description: 'Към магазина',
    lines: [{ itemId: item, quantity: '2', value: null }],
  });
  await post({
    date: day(11, 10),
    type: '70',
    contraAccountId: acc['601']!,
    lines: [{ itemId: item2, quantity: '1', value: null }],
  });
  await post({
    date: day(11, 20),
    contraAccountId: acc['401']!,
    counterpartyId: supplier,
    documentType: 'Фактура',
    documentNumber: '0000000102',
    lines: [{ itemId: item2, quantity: '4', value: '12.00' }],
  });
  // After the period: not in the file.
  await post({
    date: day(12, 2),
    type: '30',
    contraAccountId: acc['702']!,
    lines: [{ itemId: item, quantity: '1', value: null }],
  });
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('the SAF-T file on request (ADR-0059)', () => {
  it('is refused while the header data and the SAF-T codes are missing', async () => {
    const { r, xml } = await file(day(11, 5), day(11, 30));
    expect(xml).toBe('');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.code)).toEqual([
      'company_eik',
      'company_profile',
      'company_bank',
      'stock_account',
      'stock_account',
    ]);
    const before = await file('2025-12-01', day(11, 30));
    expect(!before.r.ok && before.r.issues[0]?.code).toBe('period');
  });

  it('rolls every position forward and reconciles with the ledger', async () => {
    await withTenant(app, owner, async (c) => {
      await c.query('UPDATE app.company SET eik = $2 WHERE id = $1', [owner.companyId, EIK]);
      await saveSaftCompanyProfile(c, {
        street: 'ул. Тестова',
        number: '1',
        city: 'София',
        postalCode: '1000',
        region: 'BG-22',
        contactFirstName: 'Мария',
        contactLastName: 'Тестова',
        contactPhone: '0888000000',
        contactEmail: 'test@test.local',
        groupStatus: '5',
        parentNameBg: null,
        parentEikBg: null,
        parentNameForeign: null,
        parentNameForeignLatin: null,
        parentCountry: null,
      });
      for (const [code, type] of [
        ['304', 'Active'],
        ['302', 'Active'],
        ['503', 'Active'],
      ] as const) {
        await setAccountSaft(c, acc[code]!, code, type);
      }
    });
    const bank = await createBankAccount(app, owner, keys, {
      name: 'Основна',
      bankName: 'Тестова банка',
      iban: iban('TEST00000000000001'),
      currency: 'EUR',
      accountId: acc['503']!,
    });
    if (!bank.ok) throw new Error(bank.error);

    const { r, xml } = await file(day(11, 5), day(11, 30));
    if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
    if (process.env.SAFT_OUT) writeFileSync(process.env.SAFT_OUT, xml, 'utf8');
    expect(r.summary.fileName).toBe(`${EIK}_05_11_${YEAR}_30_11_${YEAR}.xml`);
    expect(xml).toContain('<nsSAFT:HeaderComment>D</nsSAFT:HeaderComment>');
    expect(xml).toContain(`<nsSAFT:SelectionStartDate>${day(11, 5)}</nsSAFT:SelectionStartDate>`);
    // The types of the movements in the file, from the nomenclature.
    expect(all(xml, 'MovementType').slice(0, 4)).toEqual(['10', '30', '70', '80']);

    // Positions: A-1 in С1 and С2, M-1 in С1.
    const entries = xml.split('<nsSAFT:PhysicalStockEntry>').slice(1);
    const pos = entries.map((e) => ({
      wh: all(e, 'WarehouseID')[0],
      product: all(e, 'ProductCode')[0],
      oq: all(e, 'OpeningStockQuantity')[0],
      ov: all(e, 'OpeningStockValue')[0],
      cq: all(e, 'ClosingStockQuantity')[0],
      cv: all(e, 'ClosingStockValue')[0],
      pb: all(e, 'UnitPriceBegin')[0],
      pe: all(e, 'UnitPriceEnd')[0],
      owner: all(e, 'OwnerID')[0],
    }));
    expect(pos.map((p) => [p.product, p.wh, p.oq, p.ov, p.cq, p.cv, p.pb, p.pe])).toEqual([
      // 20 at 01.11 + 02.11 (10 × 2,00 and 10 × 3,00); −15 sold (35,00); −2 to С2 (6,00).
      ['A-1', 'С1', '20', '50.00', '3', '9.00', '2.50', '3.00'],
      ['A-1', 'С2', '0', '0.00', '2', '6.00', '0.00', '3.00'],
      // 2,5 kg (5,00); −1 kg to production (2,00); +4 kg (12,00).
      ['M-1', 'С1', '2.5', '5.00', '5.5', '15.00', '2.00', '2.73'],
    ]);
    expect(pos.every((p) => p.owner === `10${EIK}`)).toBe(true);

    // Every position: opening + its lines = closing (quantity and value).
    const moves = xml.split('<nsSAFT:StockMovementLine>').slice(1);
    const lines = moves.map((l) => ({
      product: all(l, 'ProductCode')[0],
      wh: all(l, 'WarehouseID')[0],
      q: all(l, 'Quantity')[0] ?? '0',
      v: all(l, 'BookValue')[0] ?? '0',
      customer: all(l, 'CustomerID')[0],
      supplier: all(l, 'SupplierID')[0],
      tid: all(l, 'TransactionID')[0],
    }));
    for (const p of pos) {
      const mine = lines.filter((l) => l.product === p.product && l.wh === p.wh);
      const q = mine.reduce((s, l) => s.plus(l.q), new Decimal(p.oq ?? '0'));
      const v = mine.reduce(
        (s, l) => (new Decimal(l.q).isNegative() ? s.minus(l.v) : s.plus(l.v)),
        new Decimal(p.ov ?? '0'),
      );
      expect([p.product, p.wh, q.toString(), v.toFixed(2)]).toEqual([p.product, p.wh, p.cq, p.cv]);
    }
    // Totals: 5 lines (the transfer gives two); received 2 + 4, issued 15 + 2 + 1.
    expect(r.summary).toMatchObject({ movements: 4, lines: 5, received: '6', issued: '18' });
    expect(all(xml, 'NumberOfMovementLines')).toEqual(['5']);

    // Closing values = stock of the inventory accounts = their ledger balances at 30.11.
    const rec = await withTenant(app, owner, (c) => stockReconciliation(c, day(11, 30)));
    const total = rec.reduce((s, x) => s.plus(x.stock), new Decimal(0)).toFixed(2);
    expect(r.summary.closingValue).toBe(total);
    expect(rec.map((x) => x.difference)).toEqual(['0.00', '0.00']);

    // SD.MG.21/22: the sale has the customer and "0"; production and the transfer the
    // company itself twice; the purchase the supplier and "0".
    const sale = lines.find((l) => l.q === '-15');
    expect([sale?.customer, sale?.supplier]).toEqual(['10999900012', '0']);
    expect(sale?.tid).not.toBe('0');
    const prod = lines.find((l) => l.product === 'M-1' && l.q === '-1');
    expect([prod?.customer, prod?.supplier]).toEqual([`10${EIK}`, `10${EIK}`]);
    const buy = lines.find((l) => l.q === '4');
    expect([buy?.customer, buy?.supplier]).toEqual(['0', '10999900011']);
    const transfer = lines.filter((l) => l.q === '-2' || l.q === '2');
    expect(transfer.map((l) => [l.wh, l.tid])).toEqual([
      ['С1', '0'],
      ['С2', '0'],
    ]);
  });

  it('an opening stock dated inside the period counts as opening, not as a movement', async () => {
    const { r, xml } = await file(day(11, 1), day(11, 4));
    if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
    // Only the purchase of 02.11 moved; the opening stock of 01.11 is the opening balance.
    expect(r.summary).toMatchObject({ movements: 1, lines: 1, received: '10', issued: '0' });
    expect(all(xml, 'OpeningStockQuantity')).toEqual(['10', '2.5']);
  });

  it('passes the XSD and the business rules in the program (ADR-0060)', async () => {
    for (const [from, to] of [
      [day(11, 1), day(11, 30)],
      [day(11, 3), day(11, 4)],
    ] as const) {
      const r = await withTenant(
        app,
        owner,
        (c) =>
          checkSaftFile(c, {
            kind: 'ondemand',
            from,
            to,
            keys,
            companyId: owner.companyId,
            software: SOFTWARE,
          }),
        { snapshot: true },
      );
      if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
      expect(r.issues, `${from}–${to}`).toEqual([]);
    }
  });

  it('days without movements: count 0 and the zero record; isolation', async () => {
    const { r, xml } = await file(day(11, 3), day(11, 4));
    if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
    if (process.env.SAFT_OUT) writeFileSync(`${process.env.SAFT_OUT}.empty.xml`, xml, 'utf8');
    expect(all(xml, 'NumberOfMovementLines')).toEqual(['0']);
    expect(xml).toContain('<nsSAFT:MovementReference>0</nsSAFT:MovementReference>');
    // The stock held is still reported.
    expect(r.summary.positions).toBe(2);

    const foreign = await file(day(11, 5), day(11, 30), other);
    expect(foreign.r.ok).toBe(false);
    if (foreign.r.ok) return;
    expect(foreign.r.issues.map((i) => i.code)).not.toContain('stock_account');
    const seen = await withTenant(app, other, (c) =>
      c.query('SELECT 1 FROM app.stock_movement UNION ALL SELECT 1 FROM app.stock_item'),
    );
    expect(seen.rowCount).toBe(0);
  });
});
