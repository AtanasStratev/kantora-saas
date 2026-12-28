import 'server-only';
import { auditTime, formatDate } from '@kantora/domain';
import {
  accountingYears,
  assetRegister,
  chronologicalRegister,
  csvCell,
  CSV_BOM,
  csvRow,
  exportColumnLabel,
  exportTableLabel,
  exportTables,
  financialStatements,
  generalLedger,
  payrollRun,
  snapshotPool,
  trialBalance,
  vatLedger,
  withTenant,
  type ExportedFile,
  type ExportScope,
} from '@kantora/db';
import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import type { PoolClient } from 'pg';
import { assetRegisterTable } from './asset-reports';
import type { ReportTable } from './export/table';
import { toXlsx } from './export/xlsx';
import { fieldKeys } from './field-keys';
import { fsTable } from './financial-statements';
import { registerTable as payrollRegisterTable } from './payroll-register';
import { periodLabel } from './period';
import { generalLedgerTable, registerTable, trialBalanceTable } from './reports';
import { vatLedgerTable } from './vat-ledger';

/**
 * The ZIP of the full export (ADR-0068): for each company the reports in Excel, for people, and
 * every table in CSV, for another program. Everything is read in the one snapshot transaction of
 * `client` and sent as it is made; nothing is kept on the server.
 */
export type ExportCompany = { id: string; name: string; eik: string | null };

/** A folder name that Windows accepts, unique by its number. */
export function folderName(n: number, c: { name: string; eik: string | null }): string {
  const clean = c.name
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .replace(/[. ]+$/, '');
  return `${String(n).padStart(3, '0')} ${[c.eik, clean].filter(Boolean).join(' ')}`.trim();
}

export async function writeFullExport(
  client: PoolClient,
  opts: {
    tenant: { userId: string; officeId: string };
    office: string;
    scope: ExportScope;
    /** null: the whole office. */
    company: ExportCompany | null;
    companies: ExportCompany[];
    now: Date;
    write: (chunk: Uint8Array) => Promise<void>;
  },
): Promise<void> {
  const { tenant, scope, now } = opts;
  const pool = snapshotPool(client);
  const keys = fieldKeys();

  // fflate hands out compressed chunks at once; they are sent before the next file is read.
  let failed: Error | null = null;
  let ready: Uint8Array[] = [];
  const zip = new Zip((err, chunk) => {
    if (err) failed = err;
    else ready.push(chunk);
  });
  const flush = async () => {
    if (failed) throw failed;
    const chunks = ready;
    ready = [];
    for (const c of chunks) await opts.write(c);
  };
  const add = async (path: string, data: Uint8Array | string) => {
    // An .xlsx is a ZIP already.
    const f = path.endsWith('.xlsx')
      ? new ZipPassThrough(path)
      : new ZipDeflate(path, { level: 6 });
    f.mtime = now;
    zip.add(f);
    f.push(typeof data === 'string' ? strToU8(data) : data, true);
    await flush();
  };

  /** All tables of one part, with the list of them and the names of the columns. */
  const tables = async (dir: string, companyId: string | null) => {
    let open: ZipDeflate | null = null;
    const files = await withTenant(pool, companyId ? { ...tenant, companyId } : tenant, (c) =>
      exportTables(c, {
        companyId,
        scope,
        keys,
        write: async (table, text, last) => {
          if (!open) {
            open = new ZipDeflate(`${dir}/${table}.csv`, { level: 6 });
            open.mtime = now;
            zip.add(open);
          }
          open.push(strToU8(text), last);
          if (last) open = null;
          await flush();
        },
      }),
    );
    await add(`${dir}/_съдържание.csv`, contents(files));
  };

  await add('ПРОЧЕТИ МЕ.txt', readme(opts));
  if (!opts.company) await tables('Кантора', null);
  const list = opts.company ? [opts.company] : opts.companies;
  for (const [i, company] of list.entries()) {
    const dir = folderName(i + 1, company);
    const t = { ...tenant, companyId: company.id };
    const sheet = async (path: string, table: ReportTable) =>
      add(`${dir}/Справки/${path}.xlsx`, await toXlsx(table));

    const { years, payrollRuns } = await withTenant(pool, t, (c) => accountingYears(c, scope));
    for (const y of years) {
      const from = y.periods[0]?.month ?? 1;
      const last = y.periods.at(-1);
      if (!last) continue;
      const meta = {
        company: company.name,
        year: y.year,
        from,
        to: last.month,
        currency: y.currency,
      };
      const p = `${y.year}/`;
      if (y.hasEntries) {
        const tb = await trialBalance(pool, t, last.id, from, last.month);
        await sheet(`${p}Оборотна ведомост ${y.year}`, trialBalanceTable(tb, meta));
        const gl = await generalLedger(pool, t, last.id, from, last.month);
        await sheet(`${p}Главна книга ${y.year}`, generalLedgerTable(gl, meta));
        const reg = await chronologicalRegister(pool, t, last.id, from, last.month);
        await sheet(`${p}Хронологичен регистър ${y.year}`, registerTable(reg, meta));
        const fs = await financialStatements(pool, t, last.id);
        if (fs?.templates) {
          await sheet(`${p}Баланс ${y.year}`, fsTable(fs, 'balance', company.name));
          await sheet(
            `${p}Отчет за приходите и разходите ${y.year}`,
            fsTable(fs, 'income', company.name),
          );
        }
      }
      const assets = await assetRegister(pool, t, last.id);
      if (assets && assets.rows.length > 0) {
        await sheet(`${p}Инвентарна книга ${y.year}`, assetRegisterTable(assets, company.name));
      }
      for (const m of y.periods) {
        for (const book of ['sales', 'purchases'] as const) {
          if (!m.books.includes(book === 'sales' ? 'sale' : 'purchase')) continue;
          const led = await vatLedger(pool, t, m.id, book);
          if (led.records.length === 0) continue;
          await sheet(
            `${p}ДДС/${book === 'sales' ? 'Продажби' : 'Покупки'} ${y.year}-${String(m.month).padStart(2, '0')}`,
            vatLedgerTable(led, {
              company: company.name,
              label: periodLabel({ year: y.year, month: m.month }),
              currency: y.currency,
            }),
          );
        }
      }
    }
    for (const id of payrollRuns) {
      const run = await payrollRun(pool, t, keys, id);
      if (!run) continue;
      const month = `${run.year}-${String(run.month).padStart(2, '0')}`;
      await sheet(
        `${run.year}/Ведомости/Ведомост ${month} версия ${run.version}`,
        payrollRegisterTable(run, company.name),
      );
    }
    await tables(`${dir}/Данни`, company.id);
  }
  zip.end();
  await flush();
}

function contents(files: ExportedFile[]): string {
  let s = CSV_BOM + csvRow(['Файл', 'Какво съдържа', 'Записи', 'Колона', 'Какво означава']);
  for (const f of files) {
    const name = csvCell(exportTableLabel(f.table) ?? f.table, true);
    if (f.rows === 0) {
      s += csvRow(['(няма записи)', name, '0', '', '']);
      continue;
    }
    for (const c of f.columns) {
      const label = exportColumnLabel(c.name) ?? c.name;
      s += csvRow([`${f.table}.csv`, name, String(f.rows), c.name, csvCell(label, true)]);
    }
  }
  return s;
}

function readme(o: {
  office: string;
  scope: ExportScope;
  company: ExportCompany | null;
  companies: ExportCompany[];
  now: Date;
}): string {
  const lines = [
    o.company ? `Експорт на данните на ${o.company.name}` : `Експорт на кантора „${o.office}“`,
    `Данните са към ${auditTime(o.now)}.`,
    '',
    ...(o.scope === 'full'
      ? [
          'ВНИМАНИЕ: файлът съдържа ЕГН, адреси, банкови сметки и заплати в четим вид.',
          'Пазете го на защитено място и го давайте само на когото се полага.',
        ]
      : [
          'Експортът е направен от главен счетоводител. В него НЯМА данни за служители, договори,',
          'отпуски и фишове, нито одитния журнал. Заплатите са само като общи суми за',
          'осчетоводяване. Пълният експорт се прави от собственика на кантората.',
        ]),
    '',
    'Какво има вътре',
    ...(o.company
      ? []
      : [
          `- Папка за всяка фирма (${o.companies.length}). На фирмата се дава нейната папка.`,
          '- Кантора: екипът, поканите и одитният журнал за самата кантора.',
        ]),
    '- Справки: книгите на фирмата по години в Excel.',
    '- Данни: всички записи от програмата, във файлове CSV, за прехвърляне в друга програма.',
    '  Файлът „_съдържание.csv“ обяснява всеки файл и всяка колона.',
    '',
    'Как да четете файловете CSV',
    '- Кодиране UTF-8, разделител точка и запетая, десетичен знак точка, дати ГГГГ-ММ-ДД,',
    '  часове по UTC.',
    '- Връзките между файловете са по идентификатор: например entry_id в journal_line.csv сочи',
    '  към колоната id в journal_entry.csv.',
    '- Текст, който започва с = + - @ или апостроф, е с един апостроф отпред, за да не го',
    '  изпълни Excel като формула. При прехвърляне в друга програма този апостроф се маха.',
    '',
    'Колко време се пазят (Закон за счетоводството, чл. 12, ал. 1)',
    '- Ведомости за заплати: 50 години.',
    '- Счетоводни регистри и финансови отчети: 10 години.',
    '- Останалите счетоводни документи: 3 години. По ДОПК, чл. 38 някои се пазят по-дълго.',
    '- Сроковете текат от 1 януари на следващата година. Задължена да ги пази е фирмата.',
    '',
    `Направен на ${formatDate(o.now.toISOString().slice(0, 10))} г. с „Кантора“.`,
    '',
  ];
  return CSV_BOM + lines.join('\r\n');
}
