/**
 * The SAF-T demo company (phase 8 step 11): a small trading company with VAT, a bank account,
 * a cash desk, fixed assets and a stock of goods, loaded into the demo office of `pnpm db:seed`
 * through the same functions and RLS as the app. Then its four files are written to
 * docs/saft-demo/ (monthly for November and December 2026, annual 2026, on request for
 * November-December), each checked in the program (XSD and rules) and the monthly ones
 * reconciled with the books (ADR-0062). The owner uploads them to the NRA check (decision 3).
 *
 *   pnpm db:seed:saft
 *
 * Idempotent: an existing company of that name is not loaded again; only its files are
 * written anew. Every name and number is invented. The EIK is fictitious ('9999…') unless
 * SAFT_DEMO_EIK is set (for example if the NRA check accepts only a real EIK).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Decimal from 'decimal.js';
import pg from 'pg';
import {
  parseXml,
  saftFigures,
  saftReconcileMonthly,
  type SaftFileKind,
  type SaftIssue,
} from '@kantora/domain';
import { expect, it } from 'vitest';
import { createAssetGroup, saveAssetSettings } from './assets';
import { createBankAccount } from './bank-accounts';
import { createCashDesk, postCashOrder, type CashOrderInput } from './cash';
import { postDepreciation } from './depreciation';
import { parseFieldKeys } from './field-crypto';
import { createFixedAsset } from './fixed-assets';
import { writeSaftAnnual } from './saft-annual';
import { saftMonthlyBooks } from './saft-books';
import { checkSaftXml } from './saft-check';
import { logSaftFile, type SaftLogKind } from './saft-history';
import { setAccountSaft } from './saft-mapping';
import {
  saveSaftCompanyProfile,
  setCounterpartySaft,
  writeSaftMonthly,
  type SaftSoftware,
} from './saft-monthly';
import { writeSaftOnDemand } from './saft-ondemand';
import {
  postStockMovement,
  saveStockItem,
  saveWarehouse,
  setStockMethod,
  type StockMovementInput,
} from './stock';
import { withTenant, type TenantContext } from './tenant';
import { postVatDocument, saveCompanyVatNumber, saveVatSettings } from './vat';

const NAME = 'Демо Търговия ООД';
const YEAR = 2026;
const EIK = process.env.SAFT_DEMO_EIK ?? '999900100';
const OUT = join(process.cwd(), 'docs/saft-demo');
const SOFTWARE: SaftSoftware = {
  company: 'Кантора',
  id: 'Кантора — счетоводство за кантори',
  version: '1.0',
};
const TAG = (process.env.DEMO_TAG ?? '').replace(/[^a-z0-9]/gi, '').toLowerCase();
const mail = (local: string) => `${local}${TAG ? `-${TAG}` : ''}@kantora.test`;
const OFFICE = `Демо кантора${TAG ? ` ${TAG}` : ''}`;

type Ctx = TenantContext & { companyId: string };
const day = (m: number, d: number) =>
  `${YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};
const none = (): never => {
  throw new Error('row expected');
};
const must = <T extends { ok: boolean }>(what: string, r: T): T => {
  if (!r.ok) throw new Error(`${what}: ${JSON.stringify(r)}`);
  return r;
};

// [code, name, NRA code, type, kept by counterparty]
const ACCOUNTS = [
  ['101', 'Основен капитал', '101', 'Passive', false],
  ['205', 'Машини и оборудване', '205', 'Active', false],
  ['241', 'Амортизация на ДМА', '241', 'Passive', false],
  ['304', 'Стоки', '304', 'Active', false],
  ['401', 'Доставчици', '401', 'Bifunctional', true],
  ['411', 'Клиенти', '411', 'Bifunctional', true],
  ['4531', 'ДДС за покупките', '4531', 'Bifunctional', false],
  ['4532', 'ДДС за продажбите', '4532', 'Bifunctional', false],
  ['501', 'Каса', '501', 'Active', false],
  ['503', 'Разплащателна сметка', '503', 'Active', false],
  ['601', 'Канцеларски материали', '60104', 'Active', false],
  ['602', 'Наем', '60202', 'Active', false],
  ['603', 'Разходи за амортизации', '603', 'Active', false],
  ['702', 'Приходи от продажби на стоки', '702', 'Passive', false],
  ['703', 'Приходи от продажби на услуги', '703', 'Passive', false],
] as const;
type Code = (typeof ACCOUNTS)[number][0];

// [key, name, EIK, VAT number, country, city]
const PARTIES = [
  ['office', 'Офис Снабдяване ЕООД', '999900101', 'BG999900101', 'BG', 'Пловдив'],
  ['landlord', 'Имоти Наем ООД', '999900102', 'BG999900102', 'BG', 'София'],
  ['retail', 'Книжарница Буква ЕООД', '999900103', 'BG999900103', 'BG', 'Варна'],
  ['eu', 'Papier Handel GmbH', null, 'DE999999997', 'DE', 'Berlin'],
  ['shop', 'Магазин Квартал ЕТ', '999900104', null, 'BG', 'София'],
] as const;
type Party = (typeof PARTIES)[number][0];

it('loads the SAF-T demo company and writes its files', async () => {
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
  const keys = parseFieldKeys(
    process.env.FIELD_ENCRYPTION_KEYS ?? '',
    process.env.FIELD_ENCRYPTION_CURRENT ?? '',
    process.env.FIELD_INDEX_KEY ?? '',
  );
  try {
    const users = await admin.query<{ email: string; id: string }>(
      `SELECT email, id FROM auth."user" WHERE email = ANY($1)`,
      [[mail('demo-owner'), mail('demo-chief'), mail('demo-accountant')]],
    );
    const id = (local: string) => users.rows.find((u) => u.email === mail(local))?.id;
    const ownerId = id('demo-owner');
    const officeId = (
      await admin.query<{ id: string }>(
        `SELECT o.id FROM app.office o JOIN app.office_membership m ON m.office_id = o.id
          WHERE o.name = $1 AND m.user_id = $2`,
        [OFFICE, ownerId],
      )
    ).rows[0]?.id;
    if (!ownerId || !officeId)
      throw new Error('Първо пуснете pnpm db:seed (демо кантората липсва).');
    const existing = (
      await admin.query<{ id: string }>(
        `SELECT id FROM app.company WHERE office_id = $1 AND name = $2`,
        [officeId, NAME],
      )
    ).rows[0]?.id;
    const owner: Ctx = {
      userId: ownerId,
      officeId,
      companyId: existing ?? (await load(app, { userId: ownerId, officeId }, keys, id)),
    };
    if (existing) console.log(`${NAME} вече е заредена в ${OFFICE}; пиша файловете наново.`);
    await writeFiles(app, owner, keys);
  } finally {
    await Promise.all([admin.end(), app.end()]);
  }
}, 300_000);

/** The business of the year; returns the new company's id. */
async function load(
  app: pg.Pool,
  base: TenantContext,
  keys: ReturnType<typeof parseFieldKeys>,
  userOf: (local: string) => string | undefined,
): Promise<string> {
  const acc = {} as Record<Code, string>;
  const cp = {} as Record<Party, string>;
  const companyId = await withTenant(app, base, async (c) => {
    const co = (await c.query<{ id: string }>('SELECT app.create_company($1) AS id', [NAME]))
      .rows[0];
    if (!co) throw new Error('create_company');
    for (const who of ['demo-chief', 'demo-accountant']) {
      const u = userOf(who);
      if (u) {
        await c.query('INSERT INTO app.company_access VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [
          base.officeId,
          u,
          co.id,
        ]);
      }
    }
    return co.id;
  });
  const owner: Ctx = { ...base, companyId };

  await withTenant(app, owner, async (c) => {
    await c.query('UPDATE app.company SET eik = $2 WHERE id = $1', [companyId, EIK]);
    for (const [code, name, saft, type, byParty] of ACCOUNTS) {
      acc[code] =
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty, needs_document)
           VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
            [owner.officeId, companyId, code, name, byParty],
          )
        ).rows[0]?.id ?? none();
      await setAccountSaft(c, acc[code], saft, type);
    }
    for (const [k, name, eik, vat, country, city] of PARTIES) {
      cp[k] =
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.counterparty (office_id, company_id, name, eik, vat_number, country, address)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
            [
              owner.officeId,
              companyId,
              name,
              eik,
              vat,
              country,
              `ул. Примерна ${PARTIES.findIndex((p) => p[0] === k) + 1}`,
            ],
          )
        ).rows[0]?.id ?? none();
      await setCounterpartySaft(c, cp[k], city, false);
    }
    await saveSaftCompanyProfile(c, {
      street: 'ул. Демо',
      number: '11',
      city: 'София',
      postalCode: '1000',
      region: 'BG-22',
      contactFirstName: 'Демо',
      contactLastName: 'Управител',
      contactPhone: '0888000000',
      contactEmail: 'demo-owner@kantora.test',
      groupStatus: '5',
      parentNameBg: null,
      parentEikBg: null,
      parentNameForeign: null,
      parentNameForeignLatin: null,
      parentCountry: null,
    });
  });
  await saveCompanyVatNumber(app, owner, `BG${EIK}`);
  await saveVatSettings(app, owner, {
    inputVatAccountId: acc['4531'],
    outputVatAccountId: acc['4532'],
    supplierAccountId: acc['401'],
    customerAccountId: acc['411'],
  });
  must(
    'банкова сметка',
    await createBankAccount(app, owner, keys, {
      name: 'Основна',
      bankName: 'Демо банка',
      iban: iban('DEMO00000000000011'),
      currency: 'EUR',
      accountId: acc['503'],
    }),
  );
  const desk = must(
    'каса',
    await createCashDesk(app, owner, { name: 'Основна каса', accountId: acc['501'] }),
  );
  if (!desk.ok) throw new Error('каса');

  // --- Helpers ----------------------------------------------------------------------------
  type L = { code: Code; side: 'D' | 'C'; amount: string; cp?: Party; doc?: string };
  const entry = (date: string, description: string, lines: L[]) =>
    withTenant(app, owner, async (c) => {
      const p =
        (
          await c.query<{ id: string }>(
            'SELECT id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
            [date],
          )
        ).rows[0]?.id ?? none();
      const e =
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [owner.officeId, companyId, p, date, description, owner.userId],
          )
        ).rows[0]?.id ?? none();
      let n = 0;
      for (const l of lines) {
        await c.query(
          `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount,
                                         counterparty_id, document_number, document_date)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            owner.officeId,
            companyId,
            e,
            ++n,
            acc[l.code],
            l.side,
            l.amount,
            l.cp ? cp[l.cp] : null,
            l.doc ?? null,
            l.doc ? date : null,
          ],
        );
      }
      await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [e]);
    });
  type Line = {
    code: Code;
    text: string;
    net: string;
    vat: string;
    how: 'domestic_20' | 'zero_icd' | 'full_credit';
  };
  const doc = async (d: {
    direction: 'sale' | 'purchase';
    kind?: 'invoice' | 'credit_note';
    number: string;
    party: Party;
    date: string;
    related?: string;
    lines: Line[];
  }) => {
    const r = await postVatDocument(app, owner, {
      direction: d.direction,
      kind: d.kind ?? 'invoice',
      number: d.number,
      counterpartyId: cp[d.party],
      issueDate: d.date,
      taxEventDate: d.date,
      relatedId: d.related ?? null,
      lines: d.lines.map((l) => ({
        accountId: acc[l.code],
        description: l.text,
        net: l.net,
        treatment: l.how,
        rateKey: l.how === 'zero_icd' ? 'vat_rate_zero' : 'vat_rate_standard',
        vat: l.vat,
      })),
    });
    if (!r.ok) throw new Error(`${d.number}: ${r.problems.join(' ')}`);
    return r.documentId;
  };
  const cash = async (o: Omit<CashOrderInput, 'deskId' | 'confirmLimit' | 'documentDate'>) =>
    must(
      'касов ордер',
      await postCashOrder(app, owner, {
        ...o,
        deskId: desk.id,
        documentDate: o.documentNumber ? o.orderDate : null,
        confirmLimit: false,
      }),
    );

  // --- January–October: capital, the fixed assets, rent; the year before the first file ---
  await entry(day(1, 5), 'Внасяне на капитала', [
    { code: '503', side: 'D', amount: '20000.00' },
    { code: '101', side: 'C', amount: '20000.00' },
  ]);
  await entry(day(1, 6), 'Изтегляне на пари в касата', [
    { code: '501', side: 'D', amount: '1500.00' },
    { code: '503', side: 'C', amount: '1500.00' },
  ]);
  const group = must(
    'група ДМА',
    await createAssetGroup(app, owner, {
      name: 'Компютри и техника',
      kind: 'tangible',
      assetAccountId: acc['205'],
      depreciationAccountId: acc['241'],
      expenseAccountId: acc['603'],
      taxCategory: 4,
      usefulLifeMonths: 36,
    }),
  );
  if (!group.ok) throw new Error('група ДМА');
  must(
    'настройки ДМА',
    await saveAssetSettings(app, owner, {
      materialityThreshold: null,
      taxStart: 'next_month',
      disposalAccountId: null,
    }),
  );
  const assetBase = {
    groupId: group.id,
    residualValue: '0',
    taxCategory: 4 as const,
    taxBasis: 'standard' as const,
    taxRate: null,
    counterpartyId: cp.office,
  };
  await doc({
    direction: 'purchase',
    number: '0000002001',
    party: 'office',
    date: day(2, 10),
    lines: [{ code: '205', text: 'Компютър', net: '2400.00', vat: '480.00', how: 'full_credit' }],
  });
  must(
    'компютър',
    await createFixedAsset(app, owner, {
      ...assetBase,
      inventoryNo: '1',
      name: 'Компютър',
      acquisitionDate: day(2, 10),
      putInUseDate: day(2, 15),
      cost: '2400.00',
      usefulLifeMonths: 36,
      document: '0000002001',
    }),
  );
  await entry(day(2, 20), 'Плащане на компютъра', [
    { code: '401', side: 'D', amount: '2880.00', cp: 'office', doc: '0000002001' },
    { code: '503', side: 'C', amount: '2880.00' },
  ]);
  await doc({
    direction: 'purchase',
    number: '0000002002',
    party: 'office',
    date: day(6, 3),
    lines: [
      { code: '205', text: 'Касов апарат', net: '900.00', vat: '180.00', how: 'full_credit' },
    ],
  });
  must(
    'касов апарат',
    await createFixedAsset(app, owner, {
      ...assetBase,
      inventoryNo: '2',
      name: 'Касов апарат',
      acquisitionDate: day(6, 3),
      putInUseDate: day(6, 5),
      cost: '900.00',
      usefulLifeMonths: 60,
      document: '0000002002',
    }),
  );
  await entry(day(6, 10), 'Плащане на касовия апарат', [
    { code: '401', side: 'D', amount: '1080.00', cp: 'office', doc: '0000002002' },
    { code: '503', side: 'C', amount: '1080.00' },
  ]);

  // --- The stock: two warehouses, two goods, weighted average ------------------------------
  must('метод', await setStockMethod(app, owner, 'weighted_average'));
  const w1 = must(
    'склад',
    await saveWarehouse(app, owner, null, { code: 'С1', name: 'Основен склад' }),
  );
  const w2 = must(
    'магазин',
    await saveWarehouse(app, owner, null, { code: 'С2', name: 'Магазин' }),
  );
  if (!w1.ok || !w2.ok) throw new Error('склад');
  const item = async (code: string, name: string) => {
    const r = must(
      name,
      await saveStockItem(app, owner, null, {
        code,
        name,
        inventoryType: '30',
        uomCode: 'H87',
        commodityCode: '0',
        productGroup: 'Канцеларски стоки',
        accountId: acc['304'],
      }),
    );
    if (!r.ok) throw new Error(name);
    return r.id;
  };
  const paper = await item('Т-001', 'Хартия А4, пакет');
  const toner = await item('Т-002', 'Тонер за принтер');
  const move = async (
    m: Partial<StockMovementInput> & Pick<StockMovementInput, 'date' | 'type' | 'lines'>,
  ) =>
    must(
      'складово движение',
      await postStockMovement(app, owner, {
        warehouseId: w1.id,
        toWarehouseId: null,
        counterpartyId: null,
        documentType: null,
        documentNumber: null,
        documentDate: null,
        description: '',
        contraAccountId: null,
        ...m,
      }),
    );

  // --- November ----------------------------------------------------------------------------
  // Goods bought (the invoice posts 304; the receipt only records the stock).
  await doc({
    direction: 'purchase',
    number: '0000002101',
    party: 'office',
    date: day(11, 3),
    lines: [{ code: '304', text: 'Стоки', net: '1000.00', vat: '200.00', how: 'full_credit' }],
  });
  await move({
    date: day(11, 3),
    type: '10',
    counterpartyId: cp.office,
    documentType: 'Фактура',
    documentNumber: '0000002101',
    documentDate: day(11, 3),
    description: 'Покупка на стоки',
    lines: [
      { itemId: paper, quantity: '200', value: '600.00' },
      { itemId: toner, quantity: '20', value: '400.00' },
    ],
  });
  // Sold to a bookshop; the cost of the goods goes to 702 with the issue.
  await doc({
    direction: 'sale',
    number: '0000000001',
    party: 'retail',
    date: day(11, 10),
    lines: [{ code: '702', text: 'Стоки', net: '900.00', vat: '180.00', how: 'domestic_20' }],
  });
  await move({
    date: day(11, 10),
    type: '30',
    contraAccountId: acc['702'],
    counterpartyId: cp.retail,
    documentType: 'Фактура',
    documentNumber: '0000000001',
    documentDate: day(11, 10),
    description: 'Продажба',
    lines: [
      { itemId: paper, quantity: '100', value: null },
      { itemId: toner, quantity: '10', value: null },
    ],
  });
  // An intra-Community supply at 0 % to Germany.
  await doc({
    direction: 'sale',
    number: '0000000002',
    party: 'eu',
    date: day(11, 12),
    lines: [{ code: '702', text: 'Хартия А4', net: '300.00', vat: '0.00', how: 'zero_icd' }],
  });
  await move({
    date: day(11, 12),
    type: '30',
    contraAccountId: acc['702'],
    counterpartyId: cp.eu,
    documentType: 'Фактура',
    documentNumber: '0000000002',
    documentDate: day(11, 12),
    description: 'ВОД',
    lines: [{ itemId: paper, quantity: '40', value: null }],
  });
  await move({
    date: day(11, 15),
    type: '80',
    toWarehouseId: w2.id,
    description: 'Към магазина',
    lines: [{ itemId: paper, quantity: '30', value: null }],
  });
  await cash({
    kind: 'receipt',
    orderDate: day(11, 20),
    personName: 'Петър Купувачев',
    counterpartyId: cp.retail,
    basis: 'Плащане по фактура 0000000001',
    amount: '500.00',
    contraAccountId: acc['411'],
    documentNumber: '0000000001',
  });
  await doc({
    direction: 'purchase',
    number: '0000003011',
    party: 'landlord',
    date: day(11, 25),
    lines: [
      { code: '602', text: 'Наем за ноември', net: '500.00', vat: '100.00', how: 'full_credit' },
    ],
  });
  await entry(day(11, 28), 'Плащане на наема', [
    { code: '401', side: 'D', amount: '600.00', cp: 'landlord', doc: '0000003011' },
    { code: '503', side: 'C', amount: '600.00' },
  ]);
  await entry(day(11, 30), 'Получено от клиент по банка', [
    { code: '503', side: 'D', amount: '580.00' },
    { code: '411', side: 'C', amount: '580.00', cp: 'retail', doc: '0000000001' },
  ]);

  // --- December ----------------------------------------------------------------------------
  await doc({
    direction: 'purchase',
    number: '0000002102',
    party: 'office',
    date: day(12, 2),
    lines: [{ code: '304', text: 'Тонер', net: '500.00', vat: '100.00', how: 'full_credit' }],
  });
  await move({
    date: day(12, 2),
    type: '10',
    counterpartyId: cp.office,
    documentType: 'Фактура',
    documentNumber: '0000002102',
    documentDate: day(12, 2),
    description: 'Покупка на стоки',
    lines: [{ itemId: toner, quantity: '25', value: '500.00' }],
  });
  await entry(day(12, 5), 'Плащане на доставчик', [
    { code: '401', side: 'D', amount: '1200.00', cp: 'office', doc: '0000002101' },
    { code: '503', side: 'C', amount: '1200.00' },
  ]);
  const dec = await doc({
    direction: 'sale',
    number: '0000000003',
    party: 'retail',
    date: day(12, 8),
    lines: [{ code: '702', text: 'Стоки', net: '1200.00', vat: '240.00', how: 'domestic_20' }],
  });
  await move({
    date: day(12, 8),
    type: '30',
    contraAccountId: acc['702'],
    counterpartyId: cp.retail,
    documentType: 'Фактура',
    documentNumber: '0000000003',
    documentDate: day(12, 8),
    description: 'Продажба',
    lines: [
      { itemId: paper, quantity: '20', value: null },
      { itemId: toner, quantity: '25', value: null },
    ],
  });
  await doc({
    direction: 'sale',
    kind: 'credit_note',
    number: '0000000004',
    party: 'retail',
    date: day(12, 10),
    related: dec,
    lines: [{ code: '702', text: 'Отстъпка', net: '100.00', vat: '20.00', how: 'domestic_20' }],
  });
  // The shop: goods sold for cash, and office supplies bought for cash.
  await doc({
    direction: 'sale',
    number: '0000000005',
    party: 'shop',
    date: day(12, 12),
    lines: [{ code: '702', text: 'Хартия А4', net: '150.00', vat: '30.00', how: 'domestic_20' }],
  });
  await move({
    date: day(12, 12),
    type: '30',
    warehouseId: w2.id,
    contraAccountId: acc['702'],
    counterpartyId: cp.shop,
    documentType: 'Фактура',
    documentNumber: '0000000005',
    documentDate: day(12, 12),
    description: 'Продажба от магазина',
    lines: [{ itemId: paper, quantity: '25', value: null }],
  });
  await cash({
    kind: 'receipt',
    orderDate: day(12, 12),
    personName: 'Мария Магазинова',
    counterpartyId: cp.shop,
    basis: 'Плащане по фактура 0000000005',
    amount: '180.00',
    contraAccountId: acc['411'],
    documentNumber: '0000000005',
  });
  await doc({
    direction: 'purchase',
    number: '0000002103',
    party: 'office',
    date: day(12, 15),
    lines: [
      {
        code: '601',
        text: 'Канцеларски материали',
        net: '50.00',
        vat: '10.00',
        how: 'full_credit',
      },
    ],
  });
  await cash({
    kind: 'payment',
    orderDate: day(12, 15),
    personName: 'Офис Снабдяване ЕООД',
    counterpartyId: cp.office,
    basis: 'Плащане по фактура 0000002103',
    amount: '60.00',
    contraAccountId: acc['401'],
    documentNumber: '0000002103',
  });
  await entry(day(12, 18), 'Получено от клиент в ЕС', [
    { code: '503', side: 'D', amount: '300.00' },
    { code: '411', side: 'C', amount: '300.00', cp: 'eu', doc: '0000000002' },
  ]);
  await doc({
    direction: 'purchase',
    number: '0000003012',
    party: 'landlord',
    date: day(12, 20),
    lines: [
      { code: '602', text: 'Наем за декември', net: '500.00', vat: '100.00', how: 'full_credit' },
    ],
  });
  await entry(day(12, 28), 'Плащане на наема', [
    { code: '401', side: 'D', amount: '600.00', cp: 'landlord', doc: '0000003012' },
    { code: '503', side: 'C', amount: '600.00' },
  ]);
  await doc({
    direction: 'sale',
    number: '0000000006',
    party: 'retail',
    date: day(12, 29),
    lines: [
      { code: '703', text: 'Доставка и монтаж', net: '400.00', vat: '80.00', how: 'domestic_20' },
    ],
  });

  // --- Depreciation, every month from the first asset on -----------------------------------
  const periods = await withTenant(
    app,
    owner,
    async (c) =>
      (
        await c.query<{ id: string; month: number }>(
          `SELECT p.id, p.month FROM app.period p JOIN app.fiscal_year y ON y.id = p.fiscal_year_id
         WHERE y.year = $1 ORDER BY p.month`,
          [YEAR],
        )
      ).rows,
  );
  for (const p of periods.filter((x) => x.month >= 3)) {
    must(`амортизации ${p.month}`, await postDepreciation(app, owner, p.id));
  }
  console.log(`${NAME}: заредена в ${OFFICE} (ЕИК ${EIK}).`);
  return companyId;
}

/** The four files: written, checked in the program, the monthly ones reconciled. */
async function writeFiles(app: pg.Pool, owner: Ctx, keys: ReturnType<typeof parseFieldKeys>) {
  mkdirSync(OUT, { recursive: true });
  const common = { keys, companyId: owner.companyId, software: SOFTWARE };
  const files: {
    kind: SaftLogKind;
    code: SaftFileKind;
    from: string;
    to: string;
    month?: number;
    gen: (
      write: (s: string) => void,
    ) => Promise<
      | { ok: true; summary: { fileName: string; version: string } }
      | { ok: false; issues: SaftIssue[] }
    >;
  }[] = [
    ...[11, 12].map((month) => ({
      kind: 'monthly' as const,
      code: 'M' as const,
      from: day(month, 1),
      to: day(month, month === 11 ? 30 : 31),
      month,
      gen: (write: (s: string) => void) =>
        withTenant(
          app,
          owner,
          (c) => writeSaftMonthly(c, { ...common, year: YEAR, month, write }),
          {
            snapshot: true,
          },
        ),
    })),
    {
      kind: 'annual',
      code: 'A',
      from: day(1, 1),
      to: day(12, 31),
      gen: (write) =>
        withTenant(app, owner, (c) => writeSaftAnnual(c, { ...common, year: YEAR, write }), {
          snapshot: true,
        }),
    },
    {
      kind: 'ondemand',
      code: 'D',
      from: day(11, 1),
      to: day(12, 31),
      gen: (write) =>
        withTenant(
          app,
          owner,
          (c) => writeSaftOnDemand(c, { ...common, from: day(11, 1), to: day(12, 31), write }),
          { snapshot: true },
        ),
    },
  ];
  const report: string[] = [];
  for (const f of files) {
    let xml = '';
    const r = await f.gen((s) => {
      xml += s;
    });
    if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
    const { fileName, version } = r.summary;
    const sha256 = createHash('sha256').update(xml, 'utf8').digest('hex');
    const found = await withTenant(app, owner, (c) =>
      checkSaftXml(c, { xml, version, kind: f.code }),
    );
    expect(found.issues, fileName).toEqual([]);
    if (f.month) {
      const parsed = parseXml(xml);
      if (!parsed.ok) throw new Error(parsed.error);
      const periodId = await withTenant(
        app,
        owner,
        async (c) =>
          (
            await c.query<{ id: string }>(
              'SELECT id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
              [f.from],
            )
          ).rows[0]?.id ?? none(),
      );
      const books = await saftMonthlyBooks(app, owner, periodId, f.month);
      expect(saftReconcileMonthly(saftFigures(parsed.root), books), fileName).toEqual([]);
    }
    writeFileSync(join(OUT, fileName), xml, 'utf8');
    await withTenant(app, owner, (c) =>
      logSaftFile(c, {
        action: 'check',
        kind: f.kind,
        from: f.from,
        to: f.to,
        version,
        fileName,
        bytes: Buffer.byteLength(xml, 'utf8'),
        sha256,
        findings: 0,
      }),
    );
    report.push(
      `${fileName}  ${new Decimal(Buffer.byteLength(xml, 'utf8')).div(1024).toFixed(1)} KB  SHA-256 ${sha256}`,
    );
  }
  console.log(`Файловете (проверени в програмата, без несъответствия) са в ${OUT}:`);
  for (const line of report) console.log(`  ${line}`);
}
