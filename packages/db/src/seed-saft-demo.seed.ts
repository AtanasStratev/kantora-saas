/**
 * The SAF-T demo companies (phase 8 steps 11 and 12, ADR-0063), loaded into the demo office of
 * `pnpm db:seed` through the same functions and RLS as the app:
 * - „Демо Търговия ООД“: trade in goods with VAT at 20 % and an ICD, a bank account and a cash
 *   desk, two fixed assets, two warehouses of goods at weighted average;
 * - „Демо Хотел ЕООД“: a hotel with a restaurant: accommodation at 9 %, partial and no credit,
 *   an invoice in the ledger of a later month, debit and credit notes, a USD account and a
 *   customer outside the EU, a fixed asset sold and another bought, materials at FIFO used up
 *   in two warehouses.
 * For each, its four files are written to docs/saft-demo/ (November, December, annual 2026, on
 * request for November–December), checked in the program and the monthly ones reconciled
 * with the books (ADR-0062). The owner uploads them to the NRA check (decision 3).
 *
 *   pnpm db:seed:saft
 *
 * Idempotent: a company that exists is not loaded again; only its files are written anew.
 * Every name and number is invented. The EIKs are fictitious ('9999…') unless SAFT_DEMO_EIK /
 * SAFT_DEMO_EIK2 are set (for example if the NRA check accepts only real EIKs).
 */
import { join } from 'node:path';
import pg from 'pg';
import { it } from 'vitest';
import { createAssetGroup, saveAssetSettings } from './assets';
import { createBankAccount } from './bank-accounts';
import { createCashDesk } from './cash';
import { postDepreciation } from './depreciation';
import { disposeAsset } from './disposals';
import { parseFieldKeys, type FieldKeys } from './field-crypto';
import { createFixedAsset } from './fixed-assets';
import {
  day,
  DEMO_OFFICE,
  demoOffice,
  existingCompany,
  iban,
  must,
  newDemoCompany,
  writeDemoFiles,
  type DemoCompany,
  type DemoCompanySpec,
  type DemoOffice,
} from './saft-demo-kit';
import { saveStockItem, saveWarehouse, setStockMethod } from './stock';
import { saveVatSettings } from './vat';

const OUT = join(process.cwd(), 'docs/saft-demo');

const TRADE: DemoCompanySpec = {
  name: 'Демо Търговия ООД',
  eik: process.env.SAFT_DEMO_EIK ?? '999900100',
  address: { street: 'ул. Демо', number: '11', city: 'София', postalCode: '1000', region: 'BG-22' },
  accounts: [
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
  ],
  parties: [
    ['office', 'Офис Снабдяване ЕООД', '999900101', 'BG999900101', 'BG', 'Пловдив'],
    ['landlord', 'Имоти Наем ООД', '999900102', 'BG999900102', 'BG', 'София'],
    ['retail', 'Книжарница Буква ЕООД', '999900103', 'BG999900103', 'BG', 'Варна'],
    ['eu', 'Papier Handel GmbH', null, 'DE999999997', 'DE', 'Berlin'],
    ['shop', 'Магазин Квартал ЕТ', '999900104', null, 'BG', 'София'],
  ],
};

const HOTEL: DemoCompanySpec = {
  name: 'Демо Хотел ЕООД',
  eik: process.env.SAFT_DEMO_EIK2 ?? '999900200',
  address: {
    street: 'ул. Крайбрежна',
    number: '7',
    city: 'Варна',
    postalCode: '9000',
    region: 'BG-03',
  },
  accounts: [
    ['101', 'Основен капитал', '101', 'Passive', false],
    ['205', 'Машини и оборудване', '205', 'Active', false],
    ['207', 'Стопански инвентар', '207', 'Active', false],
    ['241', 'Амортизация на ДМА', '241', 'Passive', false],
    ['302', 'Материали', '302', 'Active', false],
    ['401', 'Доставчици', '401', 'Bifunctional', true],
    ['411', 'Клиенти', '411', 'Bifunctional', true],
    ['4531', 'ДДС за покупките', '4531', 'Bifunctional', false],
    ['4532', 'ДДС за продажбите', '4532', 'Bifunctional', false],
    ['501', 'Каса', '501', 'Active', false],
    ['503', 'Разплащателна сметка', '503', 'Active', false],
    ['504', 'Валутна сметка', '504', 'Active', false],
    ['601', 'Разходи за материали', '60105', 'Active', false],
    ['6012', 'Разходи за горива', '60102', 'Active', false],
    ['6022', 'Разходи за реклама', '60210', 'Active', false],
    ['603', 'Разходи за амортизации', '603', 'Active', false],
    ['609', 'Балансова стойност на отписани активи', '60908', 'Active', false],
    ['6092', 'Представителни разходи', '60909', 'Active', false],
    ['703', 'Приходи от услуги', '703', 'Passive', false],
    ['705', 'Приходи от продажба на активи', '705', 'Passive', false],
  ],
  parties: [
    ['equip', 'Хотелско Оборудване ООД', '999900201', 'BG999900201', 'BG', 'Пловдив'],
    ['food', 'Хранителни Доставки ООД', '999900202', 'BG999900202', 'BG', 'Варна'],
    ['fuel', 'Горива Път ЕООД', '999900203', 'BG999900203', 'BG', 'Варна'],
    ['ads', 'Реклама Онлайн ООД', '999900204', 'BG999900204', 'BG', 'София'],
    ['buyer', 'Кухни Втора Ръка ЕООД', '999900205', 'BG999900205', 'BG', 'Шумен'],
    ['event', 'Събития Морско ЕООД', '999900206', 'BG999900206', 'BG', 'Варна'],
    ['agency', 'Reisen Demo GmbH', null, 'DE999999996', 'DE', 'Köln'],
    ['us', 'Demo Travel Inc.', null, null, 'US', 'New York'],
  ],
};

it('loads the SAF-T demo companies and writes their files', async () => {
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
  const keys = parseFieldKeys(
    process.env.FIELD_ENCRYPTION_KEYS ?? '',
    process.env.FIELD_ENCRYPTION_CURRENT ?? '',
    process.env.FIELD_INDEX_KEY ?? '',
  );
  try {
    const office = await demoOffice(admin);
    for (const [spec, load] of [
      [TRADE, loadTrade],
      [HOTEL, loadHotel],
    ] as const) {
      let owner = await existingCompany(admin, office, spec.name);
      if (owner) {
        console.log(`${spec.name} вече е заредена в ${DEMO_OFFICE}; пиша файловете наново.`);
      } else {
        owner = await load(app, office, keys);
        console.log(`${spec.name}: заредена в ${DEMO_OFFICE} (ЕИК ${spec.eik}).`);
      }
      const report = await writeDemoFiles(app, owner, keys, OUT);
      console.log(`${spec.name}: файловете са проверени, без несъответствия:`);
      for (const line of report) console.log(`  ${line}`);
    }
  } finally {
    await Promise.all([admin.end(), app.end()]);
  }
}, 300_000);

/** VAT accounts, the bank and the cash desk the two companies share in shape. */
async function setUp(
  d: DemoCompany,
  keys: FieldKeys,
  banks: { name: string; bban: string; currency: string; code: string }[],
): Promise<string> {
  const { app, owner } = d;
  await saveVatSettings(app, owner, {
    inputVatAccountId: d.acc('4531'),
    outputVatAccountId: d.acc('4532'),
    supplierAccountId: d.acc('401'),
    customerAccountId: d.acc('411'),
  });
  for (const b of banks) {
    must(
      'банкова сметка',
      await createBankAccount(app, owner, keys, {
        name: b.name,
        bankName: 'Демо банка',
        iban: iban(b.bban),
        currency: b.currency,
        accountId: d.acc(b.code),
      }),
    );
  }
  const desk = must(
    'каса',
    await createCashDesk(app, owner, { name: 'Основна каса', accountId: d.acc('501') }),
  );
  if (!desk.ok) throw new Error('каса');
  return desk.id;
}

async function assetGroup(
  d: DemoCompany,
  name: string,
  code: string,
  taxCategory: 2 | 4 | 7,
): Promise<string> {
  const g = must(
    name,
    await createAssetGroup(d.app, d.owner, {
      name,
      kind: 'tangible',
      assetAccountId: d.acc(code),
      depreciationAccountId: d.acc('241'),
      expenseAccountId: d.acc('603'),
      taxCategory,
      usefulLifeMonths: 60,
    }),
  );
  if (!g.ok) throw new Error(name);
  return g.id;
}

async function depreciate(d: DemoCompany, from: number) {
  const periods = await d.periods();
  for (let m = from; m <= 12; m++) {
    must(`амортизации ${m}`, await postDepreciation(d.app, d.owner, periods.get(m) ?? ''));
  }
}

async function warehouse(d: DemoCompany, code: string, name: string): Promise<string> {
  const w = must(name, await saveWarehouse(d.app, d.owner, null, { code, name }));
  if (!w.ok) throw new Error(name);
  return w.id;
}

async function stockItem(
  d: DemoCompany,
  o: { code: string; name: string; type: string; uom: string; group: string; account: string },
): Promise<string> {
  const r = must(
    o.name,
    await saveStockItem(d.app, d.owner, null, {
      code: o.code,
      name: o.name,
      inventoryType: o.type,
      uomCode: o.uom,
      commodityCode: '0',
      productGroup: o.group,
      accountId: d.acc(o.account),
    }),
  );
  if (!r.ok) throw new Error(o.name);
  return r.id;
}

// ---------------------------------------------------------------------------------------------
// „Демо Търговия ООД“ (step 11)
// ---------------------------------------------------------------------------------------------
async function loadTrade(app: pg.Pool, office: DemoOffice, keys: FieldKeys) {
  const d = await newDemoCompany(app, office, TRADE);
  const { owner } = d;
  const desk = await setUp(d, keys, [
    { name: 'Основна', bban: 'DEMO00000000000011', currency: 'EUR', code: '503' },
  ]);

  // --- January–October: capital, the fixed assets; the year before the first file ---------
  await d.entry(day(1, 5), 'Внасяне на капитала', [
    { code: '503', side: 'D', amount: '20000.00' },
    { code: '101', side: 'C', amount: '20000.00' },
  ]);
  await d.entry(day(1, 6), 'Изтегляне на пари в касата', [
    { code: '501', side: 'D', amount: '1500.00' },
    { code: '503', side: 'C', amount: '1500.00' },
  ]);
  const group = must(
    'група ДМА',
    await createAssetGroup(app, owner, {
      name: 'Компютри и техника',
      kind: 'tangible',
      assetAccountId: d.acc('205'),
      depreciationAccountId: d.acc('241'),
      expenseAccountId: d.acc('603'),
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
    counterpartyId: d.cp('office'),
  };
  await d.doc({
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
  await d.entry(day(2, 20), 'Плащане на компютъра', [
    { code: '401', side: 'D', amount: '2880.00', cp: 'office', doc: '0000002001' },
    { code: '503', side: 'C', amount: '2880.00' },
  ]);
  await d.doc({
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
  await d.entry(day(6, 10), 'Плащане на касовия апарат', [
    { code: '401', side: 'D', amount: '1080.00', cp: 'office', doc: '0000002002' },
    { code: '503', side: 'C', amount: '1080.00' },
  ]);

  // --- The stock: two warehouses, two goods, weighted average ------------------------------
  must('метод', await setStockMethod(app, owner, 'weighted_average'));
  const w1 = await warehouse(d, 'С1', 'Основен склад');
  const w2 = await warehouse(d, 'С2', 'Магазин');
  const goods = { type: '30', uom: 'H87', group: 'Канцеларски стоки', account: '304' };
  const paper = await stockItem(d, { ...goods, code: 'Т-001', name: 'Хартия А4, пакет' });
  const toner = await stockItem(d, { ...goods, code: 'Т-002', name: 'Тонер за принтер' });

  // --- November ----------------------------------------------------------------------------
  // Goods bought (the invoice posts 304; the receipt only records the stock).
  await d.doc({
    direction: 'purchase',
    number: '0000002101',
    party: 'office',
    date: day(11, 3),
    lines: [{ code: '304', text: 'Стоки', net: '1000.00', vat: '200.00', how: 'full_credit' }],
  });
  await d.move({
    date: day(11, 3),
    type: '10',
    warehouseId: w1,
    counterpartyId: d.cp('office'),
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
  await d.doc({
    direction: 'sale',
    number: '0000000001',
    party: 'retail',
    date: day(11, 10),
    lines: [{ code: '702', text: 'Стоки', net: '900.00', vat: '180.00', how: 'domestic_20' }],
  });
  await d.move({
    date: day(11, 10),
    type: '30',
    warehouseId: w1,
    contraAccountId: d.acc('702'),
    counterpartyId: d.cp('retail'),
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
  await d.doc({
    direction: 'sale',
    number: '0000000002',
    party: 'eu',
    date: day(11, 12),
    lines: [{ code: '702', text: 'Хартия А4', net: '300.00', vat: '0.00', how: 'zero_icd' }],
  });
  await d.move({
    date: day(11, 12),
    type: '30',
    warehouseId: w1,
    contraAccountId: d.acc('702'),
    counterpartyId: d.cp('eu'),
    documentType: 'Фактура',
    documentNumber: '0000000002',
    documentDate: day(11, 12),
    description: 'ВОД',
    lines: [{ itemId: paper, quantity: '40', value: null }],
  });
  await d.move({
    date: day(11, 15),
    type: '80',
    warehouseId: w1,
    toWarehouseId: w2,
    description: 'Към магазина',
    lines: [{ itemId: paper, quantity: '30', value: null }],
  });
  await d.cash(desk, {
    kind: 'receipt',
    orderDate: day(11, 20),
    personName: 'Петър Купувачев',
    party: 'retail',
    basis: 'Плащане по фактура 0000000001',
    amount: '500.00',
    contraAccountId: d.acc('411'),
    documentNumber: '0000000001',
  });
  await d.doc({
    direction: 'purchase',
    number: '0000003011',
    party: 'landlord',
    date: day(11, 25),
    lines: [
      { code: '602', text: 'Наем за ноември', net: '500.00', vat: '100.00', how: 'full_credit' },
    ],
  });
  await d.entry(day(11, 28), 'Плащане на наема', [
    { code: '401', side: 'D', amount: '600.00', cp: 'landlord', doc: '0000003011' },
    { code: '503', side: 'C', amount: '600.00' },
  ]);
  await d.entry(day(11, 30), 'Получено от клиент по банка', [
    { code: '503', side: 'D', amount: '580.00' },
    { code: '411', side: 'C', amount: '580.00', cp: 'retail', doc: '0000000001' },
  ]);

  // --- December ----------------------------------------------------------------------------
  await d.doc({
    direction: 'purchase',
    number: '0000002102',
    party: 'office',
    date: day(12, 2),
    lines: [{ code: '304', text: 'Тонер', net: '500.00', vat: '100.00', how: 'full_credit' }],
  });
  await d.move({
    date: day(12, 2),
    type: '10',
    warehouseId: w1,
    counterpartyId: d.cp('office'),
    documentType: 'Фактура',
    documentNumber: '0000002102',
    documentDate: day(12, 2),
    description: 'Покупка на стоки',
    lines: [{ itemId: toner, quantity: '25', value: '500.00' }],
  });
  await d.entry(day(12, 5), 'Плащане на доставчик', [
    { code: '401', side: 'D', amount: '1200.00', cp: 'office', doc: '0000002101' },
    { code: '503', side: 'C', amount: '1200.00' },
  ]);
  const dec = await d.doc({
    direction: 'sale',
    number: '0000000003',
    party: 'retail',
    date: day(12, 8),
    lines: [{ code: '702', text: 'Стоки', net: '1200.00', vat: '240.00', how: 'domestic_20' }],
  });
  await d.move({
    date: day(12, 8),
    type: '30',
    warehouseId: w1,
    contraAccountId: d.acc('702'),
    counterpartyId: d.cp('retail'),
    documentType: 'Фактура',
    documentNumber: '0000000003',
    documentDate: day(12, 8),
    description: 'Продажба',
    lines: [
      { itemId: paper, quantity: '20', value: null },
      { itemId: toner, quantity: '25', value: null },
    ],
  });
  await d.doc({
    direction: 'sale',
    kind: 'credit_note',
    number: '0000000004',
    party: 'retail',
    date: day(12, 10),
    related: dec,
    lines: [{ code: '702', text: 'Отстъпка', net: '100.00', vat: '20.00', how: 'domestic_20' }],
  });
  // The shop: goods sold for cash, and office supplies bought for cash.
  await d.doc({
    direction: 'sale',
    number: '0000000005',
    party: 'shop',
    date: day(12, 12),
    lines: [{ code: '702', text: 'Хартия А4', net: '150.00', vat: '30.00', how: 'domestic_20' }],
  });
  await d.move({
    date: day(12, 12),
    type: '30',
    warehouseId: w2,
    contraAccountId: d.acc('702'),
    counterpartyId: d.cp('shop'),
    documentType: 'Фактура',
    documentNumber: '0000000005',
    documentDate: day(12, 12),
    description: 'Продажба от магазина',
    lines: [{ itemId: paper, quantity: '25', value: null }],
  });
  await d.cash(desk, {
    kind: 'receipt',
    orderDate: day(12, 12),
    personName: 'Мария Магазинова',
    party: 'shop',
    basis: 'Плащане по фактура 0000000005',
    amount: '180.00',
    contraAccountId: d.acc('411'),
    documentNumber: '0000000005',
  });
  await d.doc({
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
  await d.cash(desk, {
    kind: 'payment',
    orderDate: day(12, 15),
    personName: 'Офис Снабдяване ЕООД',
    party: 'office',
    basis: 'Плащане по фактура 0000002103',
    amount: '60.00',
    contraAccountId: d.acc('401'),
    documentNumber: '0000002103',
  });
  await d.entry(day(12, 18), 'Получено от клиент в ЕС', [
    { code: '503', side: 'D', amount: '300.00' },
    { code: '411', side: 'C', amount: '300.00', cp: 'eu', doc: '0000000002' },
  ]);
  await d.doc({
    direction: 'purchase',
    number: '0000003012',
    party: 'landlord',
    date: day(12, 20),
    lines: [
      { code: '602', text: 'Наем за декември', net: '500.00', vat: '100.00', how: 'full_credit' },
    ],
  });
  await d.entry(day(12, 28), 'Плащане на наема', [
    { code: '401', side: 'D', amount: '600.00', cp: 'landlord', doc: '0000003012' },
    { code: '503', side: 'C', amount: '600.00' },
  ]);
  await d.doc({
    direction: 'sale',
    number: '0000000006',
    party: 'retail',
    date: day(12, 29),
    lines: [
      { code: '703', text: 'Доставка и монтаж', net: '400.00', vat: '80.00', how: 'domestic_20' },
    ],
  });

  await depreciate(d, 3);
  return owner;
}

// ---------------------------------------------------------------------------------------------
// „Демо Хотел ЕООД“ (step 12)
// ---------------------------------------------------------------------------------------------
async function loadHotel(app: pg.Pool, office: DemoOffice, keys: FieldKeys) {
  const d = await newDemoCompany(app, office, HOTEL);
  const { owner } = d;
  const desk = await setUp(d, keys, [
    { name: 'Основна', bban: 'DEMO00000000000021', currency: 'EUR', code: '503' },
    { name: 'Валутна', bban: 'DEMO00000000000022', currency: 'USD', code: '504' },
  ]);

  // --- January–October: capital, the furniture and the kitchen ------------------------------
  await d.entry(day(1, 4), 'Внасяне на капитала', [
    { code: '503', side: 'D', amount: '30000.00' },
    { code: '101', side: 'C', amount: '30000.00' },
  ]);
  await d.entry(day(1, 5), 'Изтегляне на пари в касата', [
    { code: '501', side: 'D', amount: '2000.00' },
    { code: '503', side: 'C', amount: '2000.00' },
  ]);
  const machines = await assetGroup(d, 'Кухненско оборудване', '205', 2);
  const furniture = await assetGroup(d, 'Обзавеждане', '207', 7);
  must(
    'настройки ДМА',
    await saveAssetSettings(app, owner, {
      materialityThreshold: null,
      taxStart: 'next_month',
      disposalAccountId: d.acc('609'),
    }),
  );
  const asset = async (o: {
    no: string;
    name: string;
    group: string;
    cat: 2 | 7;
    date: string;
    inUse: string;
    cost: string;
    doc: string;
  }) => {
    const r = must(
      o.name,
      await createFixedAsset(app, owner, {
        groupId: o.group,
        inventoryNo: o.no,
        name: o.name,
        acquisitionDate: o.date,
        putInUseDate: o.inUse,
        cost: o.cost,
        residualValue: '0',
        usefulLifeMonths: 60,
        taxCategory: o.cat,
        taxBasis: 'standard',
        taxRate: null,
        document: o.doc,
        counterpartyId: d.cp('equip'),
      }),
    );
    if (!r.ok) throw new Error(o.name);
    return r.id;
  };
  await d.doc({
    direction: 'purchase',
    number: '0000005001',
    party: 'equip',
    date: day(2, 1),
    lines: [
      {
        code: '207',
        text: 'Обзавеждане на стаи',
        net: '8000.00',
        vat: '1600.00',
        how: 'full_credit',
      },
      { code: '205', text: 'Кухненска печка', net: '3000.00', vat: '600.00', how: 'full_credit' },
    ],
  });
  await asset({
    no: '1',
    name: 'Обзавеждане на стаи',
    group: furniture,
    cat: 7,
    date: day(2, 1),
    inUse: day(2, 5),
    cost: '8000.00',
    doc: '0000005001',
  });
  const stove = await asset({
    no: '2',
    name: 'Кухненска печка',
    group: machines,
    cat: 2,
    date: day(2, 1),
    inUse: day(2, 5),
    cost: '3000.00',
    doc: '0000005001',
  });
  await d.entry(day(2, 10), 'Плащане на оборудването', [
    { code: '401', side: 'D', amount: '13200.00', cp: 'equip', doc: '0000005001' },
    { code: '503', side: 'C', amount: '13200.00' },
  ]);
  // Depreciation up to October, before the stove is sold.
  const periods = await d.periods();
  for (let m = 3; m <= 10; m++) {
    must(`амортизации ${m}`, await postDepreciation(app, owner, periods.get(m) ?? ''));
  }

  // --- Materials at FIFO: the kitchen and the bar ------------------------------------------
  must('метод', await setStockMethod(app, owner, 'fifo'));
  const kitchen = await warehouse(d, 'К1', 'Кухня');
  const bar = await warehouse(d, 'Б1', 'Бар');
  const mat = { type: '10', group: 'Храни и напитки', account: '302' };
  const flour = await stockItem(d, { ...mat, code: 'Х-001', name: 'Брашно', uom: 'KGM' });
  const water = await stockItem(d, { ...mat, code: 'Н-001', name: 'Минерална вода', uom: 'LTR' });

  // --- November ----------------------------------------------------------------------------
  await d.doc({
    direction: 'purchase',
    number: '0000006001',
    party: 'food',
    date: day(11, 2),
    lines: [
      { code: '302', text: 'Храни и напитки', net: '800.00', vat: '160.00', how: 'full_credit' },
    ],
  });
  await d.move({
    date: day(11, 2),
    type: '10',
    warehouseId: kitchen,
    counterpartyId: d.cp('food'),
    documentType: 'Фактура',
    documentNumber: '0000006001',
    documentDate: day(11, 2),
    description: 'Покупка на материали',
    lines: [
      { itemId: flour, quantity: '200', value: '300.00' },
      { itemId: water, quantity: '500', value: '500.00' },
    ],
  });
  // Accommodation at 9 % for a German tour operator and a US company; the restaurant at 20 %.
  const stay = await d.doc({
    direction: 'sale',
    number: '0000000001',
    party: 'agency',
    date: day(11, 3),
    lines: [{ code: '703', text: 'Нощувки', net: '4000.00', vat: '360.00', how: 'domestic_9' }],
  });
  await d.doc({
    direction: 'sale',
    number: '0000000002',
    party: 'us',
    date: day(11, 5),
    lines: [
      { code: '703', text: 'Нощувки', net: '2000.00', vat: '180.00', how: 'domestic_9' },
      { code: '703', text: 'Ресторант', net: '500.00', vat: '100.00', how: 'domestic_20' },
    ],
  });
  await d.move({
    date: day(11, 9),
    type: '80',
    warehouseId: kitchen,
    toWarehouseId: bar,
    description: 'Към бара',
    lines: [{ itemId: water, quantity: '200', value: null }],
  });
  // Fuel with partial credit, representation without credit (paid in cash).
  const fuelInvoice = await d.doc({
    direction: 'purchase',
    number: '0000007001',
    party: 'fuel',
    date: day(11, 15),
    lines: [{ code: '6012', text: 'Гориво', net: '200.00', vat: '40.00', how: 'partial_credit' }],
  });
  await d.doc({
    direction: 'purchase',
    number: '0000006002',
    party: 'food',
    date: day(11, 18),
    lines: [
      { code: '6092', text: 'Представителни', net: '100.00', vat: '20.00', how: 'no_credit' },
    ],
  });
  await d.entry(day(11, 20), 'Получено от клиент в САЩ (USD)', [
    { code: '504', side: 'D', amount: '2780.00', cur: ['USD', '3030.20'] },
    { code: '411', side: 'C', amount: '2780.00', cp: 'us', doc: '0000000002' },
  ]);
  // The old stove sold and written off.
  await d.doc({
    direction: 'sale',
    number: '0000000003',
    party: 'buyer',
    date: day(11, 20),
    lines: [
      { code: '705', text: 'Кухненска печка', net: '1500.00', vat: '300.00', how: 'domestic_20' },
    ],
  });
  must(
    'продажба на печката',
    await disposeAsset(app, owner, stove, {
      kind: 'sale',
      date: day(11, 20),
      accountId: null,
      document: '0000000003',
    }),
  );
  // Advertising invoiced in November, received late: in the December ledger.
  await d.doc({
    direction: 'purchase',
    number: '0000008001',
    party: 'ads',
    date: day(11, 25),
    ledgerMonth: day(12, 1),
    lines: [{ code: '6022', text: 'Реклама', net: '300.00', vat: '60.00', how: 'full_credit' }],
  });
  await d.entry(day(11, 28), 'Получено от туроператора', [
    { code: '503', side: 'D', amount: '4360.00' },
    { code: '411', side: 'C', amount: '4360.00', cp: 'agency', doc: '0000000001' },
  ]);
  await d.cash(desk, {
    kind: 'payment',
    orderDate: day(11, 29),
    personName: 'Горива Път ЕООД',
    party: 'fuel',
    basis: 'Плащане по фактура 0000007001',
    amount: '240.00',
    contraAccountId: d.acc('401'),
    documentNumber: '0000007001',
  });
  await d.cash(desk, {
    kind: 'payment',
    orderDate: day(11, 29),
    personName: 'Хранителни Доставки ООД',
    party: 'food',
    basis: 'Плащане по фактура 0000006002',
    amount: '120.00',
    contraAccountId: d.acc('401'),
    documentNumber: '0000006002',
  });
  await d.entry(day(11, 30), 'Плащане на доставчик', [
    { code: '401', side: 'D', amount: '960.00', cp: 'food', doc: '0000006001' },
    { code: '503', side: 'C', amount: '960.00' },
  ]);
  await d.entry(day(11, 30), 'Получено от купувача на печката', [
    { code: '503', side: 'D', amount: '1800.00' },
    { code: '411', side: 'C', amount: '1800.00', cp: 'buyer', doc: '0000000003' },
  ]);
  await d.move({
    date: day(11, 30),
    type: '70',
    warehouseId: kitchen,
    contraAccountId: d.acc('601'),
    description: 'Вложени в кухнята',
    lines: [
      { itemId: flour, quantity: '120', value: null },
      { itemId: water, quantity: '150', value: null },
    ],
  });
  await d.move({
    date: day(11, 30),
    type: '70',
    warehouseId: bar,
    contraAccountId: d.acc('601'),
    description: 'Вложени в бара',
    lines: [{ itemId: water, quantity: '100', value: null }],
  });
  must('амортизации 11', await postDepreciation(app, owner, periods.get(11) ?? ''));

  // --- December ----------------------------------------------------------------------------
  await d.doc({
    direction: 'purchase',
    number: '0000006003',
    party: 'food',
    date: day(12, 1),
    lines: [
      { code: '302', text: 'Храни и напитки', net: '430.00', vat: '86.00', how: 'full_credit' },
    ],
  });
  await d.move({
    date: day(12, 1),
    type: '10',
    warehouseId: kitchen,
    counterpartyId: d.cp('food'),
    documentType: 'Фактура',
    documentNumber: '0000006003',
    documentDate: day(12, 1),
    description: 'Покупка на материали',
    lines: [
      { itemId: flour, quantity: '100', value: '160.00' },
      { itemId: water, quantity: '300', value: '270.00' },
    ],
  });
  await d.doc({
    direction: 'sale',
    kind: 'debit_note',
    number: '0000000004',
    party: 'agency',
    date: day(12, 2),
    related: stay,
    lines: [
      { code: '703', text: 'Допълнителни нощувки', net: '500.00', vat: '45.00', how: 'domestic_9' },
    ],
  });
  await d.doc({
    direction: 'purchase',
    number: '0000005002',
    party: 'equip',
    date: day(12, 3),
    lines: [
      {
        code: '205',
        text: 'Нова кухненска печка',
        net: '3500.00',
        vat: '700.00',
        how: 'full_credit',
      },
    ],
  });
  await asset({
    no: '3',
    name: 'Нова кухненска печка',
    group: machines,
    cat: 2,
    date: day(12, 3),
    inUse: day(12, 5),
    cost: '3500.00',
    doc: '0000005002',
  });
  await d.doc({
    direction: 'purchase',
    kind: 'credit_note',
    number: '0000007002',
    party: 'fuel',
    date: day(12, 4),
    related: fuelInvoice,
    lines: [{ code: '6012', text: 'Отстъпка', net: '40.00', vat: '8.00', how: 'partial_credit' }],
  });
  await d.entry(day(12, 5), 'Изтегляне на пари в касата', [
    { code: '501', side: 'D', amount: '1000.00' },
    { code: '503', side: 'C', amount: '1000.00' },
  ]);
  await d.doc({
    direction: 'sale',
    number: '0000000005',
    party: 'event',
    date: day(12, 10),
    lines: [
      { code: '703', text: 'Коледно парти', net: '800.00', vat: '160.00', how: 'domestic_20' },
    ],
  });
  await d.cash(desk, {
    kind: 'receipt',
    orderDate: day(12, 10),
    personName: 'Събития Морско ЕООД',
    party: 'event',
    basis: 'Плащане по фактура 0000000005',
    amount: '960.00',
    contraAccountId: d.acc('411'),
    documentNumber: '0000000005',
  });
  await d.entry(day(12, 15), 'Плащане на новата печка', [
    { code: '401', side: 'D', amount: '4200.00', cp: 'equip', doc: '0000005002' },
    { code: '503', side: 'C', amount: '4200.00' },
  ]);
  await d.entry(day(12, 20), 'Получено от туроператора', [
    { code: '503', side: 'D', amount: '545.00' },
    { code: '411', side: 'C', amount: '545.00', cp: 'agency', doc: '0000000004' },
  ]);
  await d.entry(day(12, 22), 'Плащания на доставчици', [
    { code: '401', side: 'D', amount: '360.00', cp: 'ads', doc: '0000008001' },
    { code: '401', side: 'D', amount: '516.00', cp: 'food', doc: '0000006003' },
    { code: '503', side: 'C', amount: '876.00' },
  ]);
  await d.entry(day(12, 28), 'Възстановено от доставчика на гориво', [
    { code: '503', side: 'D', amount: '48.00' },
    { code: '401', side: 'C', amount: '48.00', cp: 'fuel', doc: '0000007002' },
  ]);
  // FIFO: the flour of December comes from both lots, the water of the kitchen too.
  await d.move({
    date: day(12, 31),
    type: '70',
    warehouseId: kitchen,
    contraAccountId: d.acc('601'),
    description: 'Вложени в кухнята',
    lines: [
      { itemId: flour, quantity: '150', value: null },
      { itemId: water, quantity: '200', value: null },
    ],
  });
  await d.move({
    date: day(12, 31),
    type: '70',
    warehouseId: bar,
    contraAccountId: d.acc('601'),
    description: 'Вложени в бара',
    lines: [{ itemId: water, quantity: '80', value: null }],
  });
  must('амортизации 12', await postDepreciation(app, owner, periods.get(12) ?? ''));
  return owner;
}
