// Load test data (ADR-0070): one office with many companies and entries, in its OWN database,
// written through the same tables and triggers as the app (balance, numbering, audit chain).
// Everything is invented. One company is much bigger than the others.
//
//   node scripts/load-data.mjs --companies 300 --entries 1000000 --big 40000
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import pg from 'pg';

if (existsSync('.env')) process.loadEnvFile('.env');
const { values: arg } = parseArgs({
  options: {
    db: { type: 'string', default: 'kantora_load' },
    companies: { type: 'string', default: '300' },
    entries: { type: 'string', default: '1000000' },
    big: { type: 'string', default: '40000' },
  },
});
const url = new URL(process.env.DATABASE_URL);
if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !arg.db.startsWith('kantora_load')) {
  throw new Error('Only a local database whose name begins with kantora_load.');
}
url.pathname = `/${arg.db}`;
const db = new pg.Client({ connectionString: url.toString() });
await db.connect();
await db.query('SET synchronous_commit = off');

const COMPANIES = Number(arg.companies);
const BIG = Number(arg.big);
const SMALL = COMPANIES > 1 ? Math.round((Number(arg.entries) - BIG) / (COMPANIES - 1)) : 0;
const ANALYZE = `ANALYZE app.journal_entry, app.journal_line, app.audit_log, app.vat_document,
  app.vat_document_line, app.period, app.account, app.counterparty`;
const ACCOUNTS = [
  ['101', 'Основен капитал', '101', 'Passive'],
  ['304', 'Стоки', '304', 'Active'],
  ['401', 'Доставчици', '401', 'Bifunctional'],
  ['411', 'Клиенти', '411', 'Bifunctional'],
  ['4531', 'ДДС за покупките', '4531', 'Bifunctional'],
  ['4532', 'ДДС за продажбите', '4532', 'Bifunctional'],
  ['503', 'Разплащателна сметка', '503', 'Active'],
  ['602', 'Разходи за външни услуги', '60202', 'Active'],
  ['702', 'Приходи от продажби на стоки', '702', 'Passive'],
];

// The office registered in the browser, or one made here.
let who = (
  await db.query(`SELECT m.office_id, m.user_id FROM app.office_membership m
                   WHERE m.role = 'owner' ORDER BY m.office_id LIMIT 1`)
).rows[0];
if (!who) {
  const user = (
    await db.query(
      `INSERT INTO auth."user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES (gen_random_uuid(), 'Товар Тестов', 'load@kantora.test', true, now(), now()) RETURNING id`,
    )
  ).rows[0].id;
  await db.query(`SELECT set_config('app.user_id', $1, false)`, [user]);
  await db.query(`SELECT app.register_office('Кантора Товар')`);
  who = (await db.query('SELECT office_id, user_id FROM app.office_membership LIMIT 1')).rows[0];
}
const context = (company) =>
  db.query(
    `SELECT set_config('app.user_id', $1, false), set_config('app.office_id', $2, false),
            set_config('app.company_id', $3, false)`,
    [who.user_id, who.office_id, company ?? ''],
  );
await context(null);

const started = Date.now();
let done = 0;
for (let n = 1; n <= COMPANIES; n++) {
  const entries = n === 1 ? BIG : SMALL;
  const parties = n === 1 ? 400 : 35;
  const name = n === 1 ? 'Голяма Търговия АД' : `Фирма ${String(n).padStart(3, '0')} ООД`;
  if ((await db.query('SELECT 1 FROM app.company WHERE name = $1', [name])).rowCount) {
    done += entries;
    continue; // loaded before
  }
  // One transaction for a company: it is either whole or missing.
  await db.query('BEGIN');
  await context(null);
  const eik = String(999900000 + 1000 + n);
  const company = (await db.query('SELECT app.create_company($1, $2) AS id', [name, eik])).rows[0]
    .id;
  await context(company);
  await db.query(
    `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty, needs_document,
                              saft_account_code, saft_account_type)
     SELECT $1, $2, x->>0, x->>1, x->>0 IN ('401', '411'), x->>0 IN ('401', '411'), x->>2, x->>3
       FROM jsonb_array_elements($3::jsonb) x`,
    [who.office_id, company, JSON.stringify(ACCOUNTS)],
  );
  await db.query(
    `INSERT INTO app.counterparty (office_id, company_id, name, eik, vat_number, country, address, city)
     SELECT $1, $2, CASE WHEN i <= $3 THEN 'Клиент ' ELSE 'Доставчик ' END || lpad(i::text, 4, '0') || ' ЕООД',
            (999950000 + i)::text, 'BG' || (999950000 + i), 'BG', 'ул. Измислена ' || i, 'София'
       FROM generate_series(1, 2 * $3::int) i`,
    [who.office_id, company, parties],
  );
  // The header of the SAF-T file.
  await db.query(
    `INSERT INTO app.company_saft_profile (office_id, company_id, street_name, street_number, city,
       postal_code, region, contact_first_name, contact_last_name, contact_phone, contact_email, group_status)
     VALUES ($1, $2, 'ул. Измислена', '1', 'София', '1000', 'BG-22', 'Товар', 'Тестов', '0888000000',
             'load@kantora.test', '5')`,
    [who.office_id, company],
  );
  // Ten entries: 3 sales, 3 purchases, 2 payments received, 2 made. Amounts are pseudo-random but
  // the same at every run.
  await db.query('DROP TABLE IF EXISTS pg_temp.plan');
  await db.query(
    `CREATE TEMP TABLE plan AS
     WITH e AS (
       SELECT i, gen_random_uuid() AS id, 1 + (i - 1) * 12 / $2::int AS month, i % 10 AS k,
              (10 + (hashint4(i) & 1048575) % 199000 / 100.0)::numeric(19,2) AS net,
              1 + (hashint4(i * 7) & 1048575) % $3::int AS party
         FROM generate_series(1, $2::int) i)
     SELECT e.*, round(net * 0.2, 2) AS vat, p.id AS period_id,
            p.start_date + (hashint4(i * 3) & 1048575) % (p.end_date - p.start_date + 1) AS day,
            k < 3 AS sale, k BETWEEN 3 AND 5 AS purchase,
            (SELECT id FROM app.counterparty c WHERE c.company_id = $1
               AND c.eik = (999950000 + party + CASE WHEN k < 3 OR k IN (6, 7) THEN 0 ELSE $3::int END)::text) AS cp,
            CASE WHEN k < 6 THEN gen_random_uuid() END AS doc
       FROM e JOIN app.period p ON p.company_id = $1 AND p.month = e.month`,
    [company, entries, parties],
  );
  await db.query('ANALYZE pg_temp.plan');
  for (let month = 1; month <= 12; month++) {
    // The first rows of an empty database: without statistics the plans are very slow.
    if (n <= 2 && month === 2) await db.query(ANALYZE);
    await db.query(
      `INSERT INTO app.journal_entry (office_id, company_id, id, period_id, entry_date, description, created_by)
       SELECT $1, $2, id, period_id, day,
              CASE WHEN sale THEN 'Фактура за продажба ' WHEN purchase THEN 'Фактура за покупка '
                   ELSE 'Банково плащане ' END || i, $3
         FROM plan WHERE month = $4 ORDER BY day, i`,
      [who.office_id, company, who.user_id, month],
    );
    await db.query(
      `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount,
                                     counterparty_id, document_number, document_date)
       SELECT $1, $2, p.id, x.n, a.id, x.side::app.entry_side, x.amount,
              CASE WHEN x.code IN ('401', '411') THEN p.cp END,
              CASE WHEN x.code IN ('401', '411') THEN lpad(p.i::text, 10, '0') END,
              CASE WHEN x.code IN ('401', '411') THEN p.day END
         FROM plan p
         CROSS JOIN LATERAL (VALUES
           (1, CASE WHEN sale THEN '411' WHEN purchase THEN CASE k WHEN 3 THEN '602' ELSE '304' END
                    WHEN k IN (6, 7) THEN '503' ELSE '401' END, 'D',
               CASE WHEN purchase THEN net ELSE net + vat END),
           (2, CASE WHEN sale THEN '702' WHEN purchase THEN '4531'
                    WHEN k IN (6, 7) THEN '411' ELSE '503' END, CASE WHEN purchase THEN 'D' ELSE 'C' END,
               CASE WHEN sale THEN net WHEN purchase THEN vat ELSE net + vat END),
           (3, CASE WHEN sale THEN '4532' WHEN purchase THEN '401' END, 'C',
               CASE WHEN sale THEN vat ELSE net + vat END)) x (n, code, side, amount)
         JOIN app.account a ON a.company_id = $2 AND a.code = x.code
        WHERE p.month = $3 ORDER BY p.day, p.i, x.n`,
      [who.office_id, company, month],
    );
    await db.query(
      `UPDATE app.journal_entry e SET status = 'posted' FROM plan p WHERE p.id = e.id AND p.month = $1`,
      [month],
    );
    // VAT documents only for the big company: its ledgers and its SAF-T file are measured.
    if (n === 1) {
      await db.query(
        `INSERT INTO app.vat_document (office_id, company_id, id, direction, kind, number, issue_date,
                                       tax_event_date, counterparty_id, created_by, goods_description)
         SELECT $1, $2, doc, CASE WHEN sale THEN 'sale' ELSE 'purchase' END, 'invoice',
                lpad(i::text, 10, '0'), day, day, cp, $3, 'Стоки'
           FROM plan WHERE month = $4 AND doc IS NOT NULL ORDER BY day, i`,
        [who.office_id, company, who.user_id, month],
      );
      await db.query(
        `INSERT INTO app.vat_document_line (office_id, company_id, document_id, line_no, account_id,
                                            description, net_amount, rate_key, rate_percent, vat_amount, treatment)
         SELECT $1, $2, doc, 1, a.id, 'Стоки', net, 'vat_rate_standard',
                app.legal_numeric('vat_rate_standard', day), vat,
                CASE WHEN sale THEN 'domestic_20' ELSE 'full_credit' END
           FROM plan p JOIN app.account a ON a.company_id = $2
            AND a.code = CASE WHEN sale THEN '702' WHEN k = 3 THEN '602' ELSE '304' END
          WHERE month = $3 AND doc IS NOT NULL`,
        [who.office_id, company, month],
      );
      await db.query(
        `UPDATE app.vat_document d SET status = 'posted', entry_id = p.id
           FROM plan p WHERE p.doc = d.id AND p.month = $1`,
        [month],
      );
    }
  }
  await db.query('COMMIT');
  done += entries;
  // The server does this by itself a minute later; here the next company would not wait for it.
  if (n <= 3 || n % 20 === 0) {
    await db.query(ANALYZE);
  }
  const sec = (Date.now() - started) / 1000;
  if (n <= 3 || n % 10 === 0 || n === COMPANIES) {
    console.log(`${n}/${COMPANIES}: ${done} entries, ${sec.toFixed(0)} s`);
  }
}
await db.end();
