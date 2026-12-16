'use server';
import {
  csvCells,
  mappingProblems,
  parseCamt053,
  parseCsv,
  pickCamtStatements,
  type CamtBalance,
  type CamtSkipped,
  parseStatement,
  type ImportCell,
  type StatementMapping,
  type StatementRow,
} from '@kantora/domain';
import { bankAccounts, deleteStatement, importStatement, loadImportProfile } from '@kantora/db';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { MAX_UPLOAD_BYTES, readXlsx, XlsxError } from '@/lib/import/xlsx-read';

const col = z.number().int().min(0).max(200).nullable();
const Mapping = z.object({
  headerRows: z.number().int().min(0).max(50),
  date: z.number().int().min(0).max(200),
  amount: col,
  debit: col,
  credit: col,
  counterparty: col,
  counterpartyIban: col,
  description: col,
  reference: col,
});

type Issue = { row: number; message: string };
export type StatementResponse =
  | { error: string }
  | {
      fileName: string;
      sha256: string;
      /** A CAMT.053 file needs no columns: its balances and skipped entries are shown. */
      camt: {
        opening: CamtBalance | null;
        closing: CamtBalance | null;
        skipped: CamtSkipped[];
      } | null;
      /** The first rows as text, for choosing the columns. */
      sample: string[][];
      totalRows: number;
      mapping: StatementMapping | null;
      preview: {
        committed: boolean;
        imported: StatementRow[];
        duplicates: StatementRow[];
        problems: Issue[];
      } | null;
    };

/** CSV in UTF-8, else windows-1251 (common in Bulgarian bank exports); or Excel .xlsx. */
function readTable(
  bytes: Uint8Array,
  name: string,
): { rows: (ImportCell | undefined)[][]; date1904: boolean } {
  if (/\.xlsx$/i.test(name)) {
    const wb = readXlsx(bytes);
    return { rows: wb.sheets[0]?.rows ?? [], date1904: wb.date1904 };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1251').decode(bytes);
  }
  return { rows: csvCells(parseCsv(text)), date1904: false };
}

/**
 * One action for the three steps (ADR-0026): `read` returns the first rows and the saved
 * mapping; `preview` checks everything and writes nothing; `commit` imports, only the very
 * file that was previewed (same SHA-256).
 */
export async function statementFile(form: FormData): Promise<StatementResponse> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0)
    return { error: 'Изберете файл (.csv или .xlsx).' };
  if (file.size > MAX_UPLOAD_BYTES) return { error: 'Файлът е по-голям от 10 MB.' };
  if (!/\.(csv|txt|xlsx|xml)$/i.test(file.name))
    return { error: 'Файлът трябва да е .csv, .xlsx или .xml (CAMT.053).' };
  const opts = z
    .object({
      mode: z.enum(['read', 'preview', 'commit']),
      bankAccountId: z.uuid('Изберете банкова сметка.'),
      expectedSha256: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .or(z.literal('')),
      mapping: z.string().max(2000),
    })
    .safeParse({
      mode: form.get('mode'),
      bankAccountId: form.get('bankAccountId'),
      expectedSha256: form.get('expectedSha256') ?? '',
      mapping: form.get('mapping') ?? '',
    });
  if (!opts.success) return { error: opts.error.issues[0]?.message ?? 'Невалидна заявка.' };
  const { mode, bankAccountId } = opts.data;

  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (mode === 'commit' && sha256 !== opts.data.expectedSha256) {
    return { error: 'Файлът е различен от проверения. Проверете го отново.' };
  }
  if (/\.xml$/i.test(file.name))
    return camtFile(scope.tenant, bytes, file.name, sha256, mode, bankAccountId);
  let table;
  try {
    table = readTable(bytes, file.name);
  } catch (e) {
    if (e instanceof XlsxError) return { error: e.message };
    throw e;
  }
  const sample = table.rows.slice(0, 8).map((r) => r.map((c) => c?.value ?? ''));
  const base = { fileName: file.name, sha256, camt: null, sample, totalRows: table.rows.length };
  if (mode === 'read') {
    return {
      ...base,
      mapping: await loadImportProfile(appPool, scope.tenant, bankAccountId),
      preview: null,
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(opts.data.mapping);
  } catch {
    return { error: 'Невалидно съпоставяне на колоните.' };
  }
  const m = Mapping.safeParse(raw);
  if (!m.success) return { error: 'Изберете колоните.' };
  const bad = mappingProblems(m.data);
  if (bad.length) return { error: bad[0] ?? 'Изберете колоните.' };
  const parsed = parseStatement(table.rows, m.data, { date1904: table.date1904 });
  const r = await importStatement(appPool, scope.tenant, fieldKeys(), {
    bankAccountId,
    fileName: file.name,
    sha256,
    rows: parsed.rows,
    mapping: m.data,
    commit: mode === 'commit' && parsed.issues.length === 0,
  });
  return {
    ...base,
    mapping: m.data,
    preview: {
      committed: r.committed,
      imported: r.imported,
      duplicates: r.duplicates,
      problems: [...parsed.issues, ...r.problems].sort((a, b) => a.row - b.row),
    },
  };
}

/**
 * CAMT.053 (ADR-0029): no columns to choose, so `read` already previews. The statements
 * of the file for the chosen account's IBAN are imported with the bank's balances.
 */
async function camtFile(
  tenant: Parameters<typeof importStatement>[1],
  bytes: Uint8Array,
  fileName: string,
  sha256: string,
  mode: 'read' | 'preview' | 'commit',
  bankAccountId: string,
): Promise<StatementResponse> {
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { error: 'XML файлът трябва да е в UTF-8.' };
  }
  const parsed = parseCamt053(xml);
  if (!parsed.ok) return { error: parsed.error };
  const account = (await bankAccounts(appPool, tenant, fieldKeys())).find(
    (a) => a.id === bankAccountId,
  );
  if (!account) return { error: 'Изберете банкова сметка.' };
  const pick = pickCamtStatements(parsed, { iban: account.iban, currency: account.currency });
  if (!pick.ok) return { error: pick.error };
  const issues = pick.issues;
  const r = await importStatement(appPool, tenant, fieldKeys(), {
    bankAccountId,
    fileName,
    sha256,
    rows: pick.rows,
    mapping: null,
    commit: mode === 'commit' && issues.length === 0,
    format: 'camt053',
    opening: pick.opening,
    closing: pick.closing,
  });
  return {
    fileName,
    sha256,
    camt: { opening: pick.opening, closing: pick.closing, skipped: pick.skipped },
    sample: [],
    totalRows: pick.rows.length,
    mapping: null,
    preview: {
      committed: r.committed,
      imported: r.imported,
      duplicates: r.duplicates,
      problems: [...issues, ...r.problems].sort((a, b) => a.row - b.row),
    },
  };
}

export async function removeStatement(id: string): Promise<{ error?: string }> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалидно извлечение.' };
  const r = await deleteStatement(appPool, scope.tenant, id);
  return r.ok ? {} : { error: r.error };
}
