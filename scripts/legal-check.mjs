// What the legal parameters still lack for this year and the next (ADR-0076):
//   pnpm legal:check [year ...]
// Exit code 1 when a year lacks a value, a rule is about to end or a text has not been compared for
// more than a year. What to do then: docs/runbooks/law-changes.md. Reads only.
import pg from 'pg';
import { parameterLabel, toRecheck, yearCoverage } from '../packages/domain/src/legal-watch.ts';

if (!process.env.DATABASE_URL) process.loadEnvFile('.env');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());
const now = Number(today.slice(0, 4));
const years = process.argv.slice(2).map(Number);
if (years.some((y) => !Number.isInteger(y) || y < 2026 || y > 2100)) {
  console.error('Usage: pnpm legal:check [year ...]');
  process.exit(2);
}
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const { rows } = await client.query(
  `SELECT key, valid_from::text AS "validFrom", valid_to::text AS "validTo",
          verified_at::date::text AS "verifiedAt"
   FROM app.legal_parameter`,
);
await client.end();

const day = (iso) => iso.split('-').reverse().join('.');
let open = 0;
const say = (title, items) => {
  open += items.length;
  console.log(
    items.length ? `${title}\n${items.map((x) => `  - ${x}`).join('\n')}` : `${title} няма`,
  );
};
for (const year of years.length ? years : [now, now + 1]) {
  const c = yearCoverage(rows, year);
  say(
    `${year} г., липсват:`,
    c.missing.map((k) => `${parameterLabel(k)} [${k}]`),
  );
  say(
    `${year} г., правила, чийто срок свършва:`,
    c.ending.map((e) => `${parameterLabel(e.key)}, до ${day(e.on)} [${e.key}]`),
  );
}
say(
  'Непроверявани в текста повече от година:',
  toRecheck(rows, today).map((k) => `${parameterLabel(k)} [${k}]`),
);
process.exitCode = open ? 1 : 0;
