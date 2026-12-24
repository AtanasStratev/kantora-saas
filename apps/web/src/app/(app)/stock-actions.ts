'use server';
import { createHash } from 'node:crypto';
import {
  annulStockMovement,
  applyStockImport,
  postStockMovement,
  saveStockItem,
  saveWarehouse,
  setStockMethod,
  type StockImportResult,
} from '@kantora/db';
import { parseAmount, parseStockWorkbook, STOCK_METHODS } from '@kantora/domain';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';
import { MAX_UPLOAD_BYTES, readXlsx, XlsxError } from '@/lib/import/xlsx-read';

type Result<T = object> = ({ error?: undefined } & T) | { error: string; problems?: string[] };

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null);
const optId = z.union([z.uuid(), z.literal('')]).transform((v) => v || null);
const optDate = z.union([z.iso.date(), z.literal('')]).transform((v) => v || null);

/** СС 2, т. 9.2: the company's method (owner and chief accountant). */
export async function saveStockMethod(method: string): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = z.enum(STOCK_METHODS).safeParse(method);
  if (!p.success) return { error: 'Изберете метод.' };
  const r = await setStockMethod(appPool, scope.tenant, p.data);
  return r.ok ? {} : { error: r.problems[0] ?? 'Методът не е записан.' };
}

const WarehouseInput = z.object({
  id: optId,
  code: z.string().trim().min(1, 'Въведете код на склада.').max(35, 'Кодът е до 35 знака.'),
  name: z.string().trim().min(1, 'Въведете наименование.').max(100),
  isActive: z.boolean().default(true),
});

export async function saveWarehouseAction(input: z.input<typeof WarehouseInput>): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const p = WarehouseInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const r = await saveWarehouse(appPool, scope.tenant, p.data.id, p.data);
  return r.ok ? {} : { error: r.problems[0] ?? 'Складът не е записан.' };
}

const ItemInput = z.object({
  id: optId,
  code: z.string().trim().min(1, 'Въведете код на артикула.').max(70, 'Кодът е до 70 знака.'),
  name: z.string().trim().min(1, 'Въведете наименование.').max(256),
  inventoryType: z.enum(['10', '20', '30', '40', '50'], 'Изберете вид на запаса.'),
  uomCode: z.string().trim().min(1, 'Въведете мярка (код на НАП).').max(9),
  commodityCode: z
    .string()
    .trim()
    .regex(/^(\d{8}|0|)$/, 'Кодът по КН е 8 цифри или 0.'),
  productGroup: optText(70),
  accountId: z.uuid('Изберете сметка.'),
  isActive: z.boolean().default(true),
});

export async function saveStockItemAction(input: z.input<typeof ItemInput>): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const p = ItemInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const r = await saveStockItem(appPool, scope.tenant, p.data.id, {
    ...p.data,
    uomCode: p.data.uomCode.toUpperCase(),
  });
  return r.ok ? {} : { error: r.problems[0] ?? 'Артикулът не е записан.' };
}

const MovementInput = z.object({
  date: z.iso.date('Въведете дата.'),
  type: z.string().max(10),
  warehouseId: z.uuid('Изберете склад.'),
  toWarehouseId: optId,
  counterpartyId: optId,
  documentType: optText(35),
  documentNumber: optText(35),
  documentDate: optDate,
  description: z.string().trim().max(256),
  contraAccountId: optId,
  lines: z
    .array(
      z.object({ itemId: z.string(), quantity: z.string().max(30), value: z.string().max(30) }),
    )
    .max(500),
});

/** Posts a movement, with its entry when it has a contra account (ADR-0056). */
export async function saveStockMovement(
  input: z.input<typeof MovementInput>,
): Promise<Result<{ movementId: string; number: number }>> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const p = MovementInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const problems: string[] = [];
  const lines = p.data.lines
    .filter((l) => l.itemId || l.quantity.trim() || l.value.trim())
    .map((l, i) => {
      const q = parseAmount(l.quantity, 6);
      if (!q.ok) problems.push(`Ред ${i + 1}: количество: ${q.error}`);
      const v = l.value.trim() ? parseAmount(l.value, 2) : null;
      if (v && !v.ok) problems.push(`Ред ${i + 1}: стойност: ${v.error}`);
      return {
        itemId: l.itemId,
        quantity: q.ok ? q.value : '0',
        value: v?.ok ? v.value : null,
      };
    });
  if (problems.length) return { error: 'Движението не е осчетоводено.', problems };
  const r = await postStockMovement(appPool, scope.tenant, { ...p.data, lines });
  return r.ok
    ? { movementId: r.movementId, number: r.number }
    : { error: 'Движението не е осчетоводено.', problems: r.problems };
}

/** ЗСч чл. 8: annuls a wrong movement by reversing its entry. */
export async function annulStockMovementAction(id: string): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалидно движение.' };
  const r = await annulStockMovement(appPool, scope.tenant, id);
  return r.ok ? {} : { error: r.problems[0] ?? 'Движението не е анулирано.' };
}

export type StockImportResponse = { error: string } | (StockImportResult & { sha256: string });

/**
 * Checks (preview) or imports a warehouse template file (ADR-0056). The import is
 * accepted only for the very file that was checked (same SHA-256) and the same date.
 */
export async function importStock(form: FormData): Promise<StockImportResponse> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return { error: 'Изберете файл .xlsx.' };
  if (file.size > MAX_UPLOAD_BYTES) return { error: 'Файлът е по-голям от 10 MB.' };
  const opts = z
    .object({
      commit: z.enum(['0', '1']),
      expectedSha256: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .or(z.literal('')),
      date: z.iso.date('Изберете датата на началните наличности.'),
    })
    .safeParse({
      commit: form.get('commit'),
      expectedSha256: form.get('expectedSha256') ?? '',
      date: form.get('date'),
    });
  if (!opts.success) return { error: opts.error.issues[0]?.message ?? 'Невалидна заявка.' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = createHash('sha256').update(bytes).update(opts.data.date).digest('hex');
  const commit = opts.data.commit === '1';
  if (commit && sha256 !== opts.data.expectedSha256) {
    return { error: 'Файлът или датата са различни от проверените. Проверете отново.' };
  }
  let parsed;
  try {
    parsed = parseStockWorkbook(readXlsx(bytes).sheets);
  } catch (err) {
    if (err instanceof XlsxError) return { error: err.message };
    throw err;
  }
  const empty = {
    warehouses: { added: 0, existing: 0 },
    items: { added: 0, existing: 0 },
    opening: { movements: 0, lines: 0, value: '0.00' },
  };
  if (parsed.issues.length > 0) {
    return { ok: false, issues: parsed.issues, summary: empty, sha256 };
  }
  const r = await applyStockImport(appPool, scope.tenant, parsed, { date: opts.data.date, commit });
  return { ...r, sha256 };
}
