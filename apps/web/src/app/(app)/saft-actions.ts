'use server';
import { SAFT_ACCOUNT_TYPES } from '@kantora/domain';
import {
  applySaftSuggestions,
  saveSaftCompanyProfile,
  setAccountSaft,
  withTenant,
} from '@kantora/db';
import { DatabaseError } from 'pg';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';

type Result<T = object> = ({ error?: undefined } & T) | { error: string };

const AccountSaft = z.object({
  accountId: z.uuid(),
  code: z
    .string()
    .trim()
    .regex(/^([1-9][0-9]{2,4})?$/, 'Кодът по SAF-T е от 3 до 5 цифри.'),
  type: z.union([z.enum(SAFT_ACCOUNT_TYPES), z.literal('')]),
});

/** Saves the SAF-T code and type of one account (ADR-0055). Empty clears it. */
export async function saveAccountSaft(input: z.input<typeof AccountSaft>): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = AccountSaft.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  try {
    const ok = await withTenant(appPool, scope.tenant, (c) =>
      setAccountSaft(c, p.data.accountId, p.data.code || null, p.data.type || null),
    );
    return ok ? {} : { error: 'Сметката не е намерена.' };
  } catch (err) {
    if (err instanceof DatabaseError && err.code === '23514') return { error: err.message };
    throw err;
  }
}

/** Fills every unmapped account that has a single suggested code. */
export async function fillSaftSuggestions(version: string): Promise<Result<{ filled: number }>> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  if (!/^[0-9]+\.[0-9]+(\.[0-9]+)?$/.test(version)) return { error: 'Невалидна версия.' };
  const filled = await withTenant(appPool, scope.tenant, (c) => applySaftSuggestions(c, version));
  return { filled };
}

const opt = (max: number, msg: string) => z.string().trim().max(max, msg);
const SaftProfile = z
  .object({
    street: opt(70, 'Улицата е до 70 знака.'),
    number: opt(18, 'Номерът е до 18 знака.'),
    city: z.string().trim().min(1, 'Въведете населено място.').max(35, 'До 35 знака.'),
    postalCode: opt(18, 'Пощенският код е до 18 знака.'),
    region: z.union([z.literal(''), z.string().regex(/^BG-[0-9]{2}$/, 'Невалидна област.')]),
    contactFirstName: z.string().trim().min(1, 'Въведете име на лицето за контакт.').max(35),
    contactLastName: z.string().trim().min(1, 'Въведете фамилия на лицето за контакт.').max(70),
    contactPhone: z.string().trim().min(1, 'Въведете телефон.').max(18, 'Телефонът е до 18 знака.'),
    contactEmail: z.email('Невалиден имейл.').max(70, 'Имейлът е до 70 знака.'),
    groupStatus: z.enum(['1', '2', '3', '4', '5']),
    parentKind: z.enum(['bg', 'foreign']),
    parentNameBg: opt(70, 'До 70 знака.'),
    parentEikBg: z.union([
      z.literal(''),
      z.string().regex(/^[0-9]{9}([0-9]{4})?$/, 'ЕИК е 9 или 13 цифри.'),
    ]),
    parentNameForeign: opt(70, 'До 70 знака.'),
    parentNameForeignLatin: opt(70, 'До 70 знака.'),
    parentCountry: z.union([z.literal(''), z.string().regex(/^[A-Z]{2}$/, 'Изберете държава.')]),
  })
  .superRefine((v, ctx) => {
    if (v.groupStatus !== '3' && v.groupStatus !== '4') return;
    const need = (ok: boolean, message: string) => {
      if (!ok) ctx.addIssue({ code: 'custom', message });
    };
    if (v.parentKind === 'bg') {
      need(!!v.parentNameBg && !!v.parentEikBg, 'Въведете името и ЕИК на предприятието майка.');
    } else {
      need(
        !!v.parentNameForeign && !!v.parentNameForeignLatin && !!v.parentCountry,
        'Въведете името (на кирилица и на латиница) и държавата на предприятието майка.',
      );
    }
  });
export type SaftProfileInput = z.input<typeof SaftProfile>;

/** The header data of the SAF-T file that the books do not hold (ADR-0057). */
export async function saveSaftProfile(input: SaftProfileInput): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = SaftProfile.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const v = p.data;
  const bg = v.parentKind === 'bg';
  try {
    await withTenant(appPool, scope.tenant, (c) =>
      saveSaftCompanyProfile(c, {
        street: v.street || null,
        number: v.number || null,
        city: v.city,
        postalCode: v.postalCode || null,
        region: v.region || null,
        contactFirstName: v.contactFirstName,
        contactLastName: v.contactLastName,
        contactPhone: v.contactPhone,
        contactEmail: v.contactEmail,
        groupStatus: v.groupStatus,
        parentNameBg: bg ? v.parentNameBg || null : null,
        parentEikBg: bg ? v.parentEikBg || null : null,
        parentNameForeign: bg ? null : v.parentNameForeign || null,
        parentNameForeignLatin: bg ? null : v.parentNameForeignLatin || null,
        parentCountry: bg ? null : v.parentCountry || null,
      }),
    );
    return {};
  } catch (err) {
    if (err instanceof DatabaseError && ['23514', '23502'].includes(err.code ?? '')) {
      return { error: 'Данните не отговарят на изискванията на SAF-T: ' + err.message };
    }
    throw err;
  }
}
