'use server';
import {
  declarantProblems,
  encodeCp1251,
  FieldError,
  NO_CHOICES,
  parseVatNumber,
  viesFile,
} from '@kantora/domain';
import {
  counterpartyVatNumber,
  postVatDocument,
  recordVatNumberCheck,
  saveCompanyVatNumber,
  saveVatSettings,
  saveViesSettings,
  vatReturnPackage,
  viesPackage,
} from '@kantora/db';
import { zipSync } from 'fflate';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { env } from '@/lib/env';
import { checkVatNumber } from '@/lib/vies/client';
import { appPool } from '@/lib/db';

type Result<T = object> = ({ error?: undefined } & T) | { error: string; problems?: string[] };

const id = z.union([z.uuid(), z.literal('')]).transform((v) => v || null);

/** Which accounts VAT documents post to (owner and chief accountant). */
export async function saveVatAccounts(input: {
  inputVatAccountId: string;
  outputVatAccountId: string;
  supplierAccountId: string;
  customerAccountId: string;
}): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = z
    .object({
      inputVatAccountId: id,
      outputVatAccountId: id,
      supplierAccountId: id,
      customerAccountId: id,
    })
    .safeParse(input);
  if (!p.success) return { error: 'Невалидни данни.' };
  await saveVatSettings(appPool, scope.tenant, p.data);
  return {};
}

const Money = z.string().regex(/^\d+(\.\d{1,2})?$/, 'Сумата е с до 2 знака след запетаята.');
const DocInput = z.object({
  direction: z.enum(['purchase', 'sale']),
  kind: z.enum(['invoice', 'debit_note', 'credit_note']),
  number: z.string().trim().min(1, 'Въведете номер на документа.').max(50),
  issueDate: z.iso.date('Въведете дата на издаване.'),
  taxEventDate: z.iso.date('Въведете дата на данъчното събитие.'),
  counterpartyId: z.uuid('Изберете контрагент.'),
  relatedId: z.union([z.uuid(), z.literal('')]).transform((v) => v || null),
  ledgerMonth: z.union([z.iso.date(), z.literal('')]).default(''),
  goodsDescription: z.string().trim().max(200).default(''),
  lines: z
    .array(
      z.object({
        accountId: z.uuid('Изберете сметка.'),
        description: z.string().max(500),
        net: Money,
        treatment: z.enum([
          'domestic_20',
          'domestic_9',
          'zero_ch3',
          'zero_icd',
          'zero_140_146_173',
          'services_21_2',
          'supply_69_2',
          'exempt',
          'triangular_sale',
          'no_credit',
          'full_credit',
          'partial_credit',
          'triangular_purchase',
        ]),
        rateKey: z
          .string()
          .regex(/^vat_rate_[a-z0-9_]+$/, 'Изберете ставка.')
          .nullable(),
        vat: Money,
      }),
    )
    .min(1, 'Документът няма редове.')
    .max(500),
});

/** Saves and posts a VAT document with its journal entry (ADR-0018). */
export async function saveVatDocument(
  input: z.input<typeof DocInput>,
): Promise<Result<{ documentId: string; entryNumber: number }>> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const p = DocInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  if (p.data.kind !== 'invoice' && !p.data.relatedId) {
    return { error: 'Изберете фактурата, която известието коригира.' };
  }
  const { ledgerMonth, goodsDescription, ...rest } = p.data;
  const r = await postVatDocument(appPool, scope.tenant, {
    ...rest,
    ...(ledgerMonth ? { ledgerMonth } : {}),
    ...(goodsDescription ? { goodsDescription } : {}),
  });
  return r.ok
    ? { documentId: r.documentId, entryNumber: r.entryNumber }
    : { error: 'Документът не е осчетоводен.', problems: r.problems };
}

/** The company's VAT number for the NAP files (owner and chief accountant). */
export async function saveVatNumber(input: { vatNumber: string }): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = parseVatNumber(String(input.vatNumber ?? ''));
  if (!p.ok) return { error: p.error };
  const ok = await saveCompanyVatNumber(appPool, scope.tenant, p.value);
  return ok ? {} : { error: 'Нямате право да променяте данните на фирмата.' };
}

const Amount = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, 'Сумите са с до 2 знака след точката.');
const ReturnInput = z.object({
  coefficient: z
    .string()
    .trim()
    .regex(/^\d(\.\d{1,2})?$/, 'Коефициентът е число от 0.00 до 1.00.'),
  deducted: Amount,
  refund80: Amount,
  refund81: Amount,
  refund82: Amount,
  submitter: z.string().max(200),
});
export type ReturnInput = z.input<typeof ReturnInput>;

const fix2 = (v: string) => (v.includes('.') ? v.padEnd(v.indexOf('.') + 3, '0') : `${v}.00`);

async function returnPackage(input: ReturnInput) {
  const scope = await companyScope('accounting.view');
  if ('error' in scope) return { error: scope.error } as const;
  if (!scope.period) return { error: 'Изберете период (месец).' } as const;
  const p = ReturnInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' } as const;
  const { submitter, ...c } = p.data;
  const choices = {
    ...NO_CHOICES,
    coefficient: fix2(c.coefficient),
    deducted: fix2(c.deducted),
    refund80: fix2(c.refund80),
    refund81: fix2(c.refund81),
    refund82: fix2(c.refund82),
  };
  return {
    pkg: await vatReturnPackage(appPool, scope.tenant, scope.period.id, choices, submitter),
  };
}

/** The cells, problems and notices for the given choices (nothing is saved). */
export async function previewVatReturn(
  input: ReturnInput,
): Promise<Result<{ cells: Record<string, string>; problems: string[]; notices: string[] }>> {
  const r = await returnPackage(input);
  if ('error' in r) return { error: r.error ?? '' };
  return { cells: r.pkg.cells, problems: r.pkg.problems, notices: r.pkg.notices };
}

/**
 * DEKLAR.TXT, PRODAGBI.TXT and POKUPKI.TXT in windows-1251, in one zip (ADR-0020).
 * Nothing is produced while a problem remains.
 */
export async function downloadVatReturn(
  input: ReturnInput,
): Promise<Result<{ fileName: string; base64: string }>> {
  const r = await returnPackage(input);
  if ('error' in r) return { error: r.error ?? '' };
  const { pkg } = r;
  if (!pkg.files) return { error: 'Файловете не са създадени.', problems: pkg.problems };
  const zip = zipSync(
    {
      'DEKLAR.TXT': encodeCp1251(pkg.files['DEKLAR.TXT']),
      'PRODAGBI.TXT': encodeCp1251(pkg.files['PRODAGBI.TXT']),
      'POKUPKI.TXT': encodeCp1251(pkg.files['POKUPKI.TXT']),
    },
    { level: 6 },
  );
  const period = pkg.month.slice(0, 4) + pkg.month.slice(5, 7);
  return {
    fileName: `DDS-${pkg.company.vatNumber ?? ''}-${period}.zip`,
    base64: Buffer.from(zip).toString('base64'),
  };
}

const text = (max: number) => z.string().max(max, `До ${max} знака.`);
const ViesSettingsInput = z.object({
  correspondenceAddress: text(200),
  name: text(150),
  city: text(50),
  postcode: z
    .string()
    .trim()
    .regex(/^(\d{4})?$/, 'Пощенският код е 4 цифри.'),
  address: text(150),
  capacity: z.enum(['A', 'R', '']),
});

/** The VIES submitter's data and the company address (no ЕГН: ADR-0021). */
export async function saveViesData(input: z.input<typeof ViesSettingsInput>): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = ViesSettingsInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  await saveViesSettings(appPool, scope.tenant, p.data);
  return {};
}

/**
 * VIES.TXT in windows-1251. The personal ID is used only to build this file: it is not
 * stored, not logged and never repeated in a message (ADR-0021).
 */
export async function downloadVies(input: {
  personalId: string;
}): Promise<Result<{ fileName: string; base64: string }>> {
  const scope = await companyScope('accounting.view');
  if ('error' in scope) return { error: scope.error };
  if (!scope.period) return { error: 'Изберете период (месец).' };
  const personalId = typeof input.personalId === 'string' ? input.personalId.trim() : '';
  const pkg = await viesPackage(appPool, scope.tenant, scope.period.id);
  if (pkg.vies.rows.length === 0) {
    return {
      error: 'За месеца няма доставки за VIES: декларация не се подава (ППЗДДС, чл. 117, ал. 5).',
    };
  }
  const s = pkg.settings;
  const declarant = {
    personalId,
    name: s.name,
    city: s.city,
    postcode: s.postcode,
    address: s.address,
    capacity: s.capacity as 'A' | 'R',
  };
  const problems = [...pkg.problems, ...declarantProblems(declarant)];
  if (problems.length) return { error: 'Файлът не е създаден.', problems };
  let file: string;
  try {
    file = viesFile(
      pkg.month,
      {
        vatNumber: pkg.company.vatNumber ?? '',
        name: pkg.company.name,
        address: pkg.company.address,
      },
      declarant,
      pkg.vies,
    );
  } catch (e) {
    if (e instanceof FieldError) return { error: 'Файлът не е създаден.', problems: [e.message] };
    throw e;
  }
  return {
    // приложение № 15: the file НАП accepts is named VIES.TXT.
    fileName: 'VIES.TXT',
    base64: Buffer.from(encodeCp1251(file)).toString('base64'),
  };
}

/**
 * Checks the counterparty's VAT number in VIES and keeps the answer (ADR-0023). Sends only
 * that number and the company's own VAT number (for the consultation number).
 */
export async function checkCounterpartyVat(
  counterpartyId: string,
): Promise<Result<{ status: 'valid' | 'invalid' | 'error'; message: string }>> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(counterpartyId).success) return { error: 'Невалиден контрагент.' };
  const cp = await counterpartyVatNumber(appPool, scope.tenant, counterpartyId);
  if (!cp) return { error: 'Контрагентът не е намерен.' };
  if (!cp.vatNumber) return { error: 'Контрагентът няма ДДС номер.' };
  const r = await checkVatNumber(cp.vatNumber, cp.companyVatNumber, { baseUrl: env.VIES_API_URL });
  if (r.status === 'error' && /код на държава членка/.test(r.error)) return { error: r.error };
  await recordVatNumberCheck(appPool, scope.tenant, counterpartyId, cp.vatNumber, r);
  return {
    status: r.status,
    message:
      r.status === 'error'
        ? r.error
        : `${cp.vatNumber} ${r.status === 'valid' ? 'е валиден' : 'не е валиден'} във VIES.`,
  };
}
