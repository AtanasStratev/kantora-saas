'use server';
import { type Permission } from '@kantora/domain';
import {
  cancelOfficeDeletion,
  requestExport,
  requestOfficeDeletion,
  withTenant,
} from '@kantora/db';
import { revalidatePath } from 'next/cache';
import { DatabaseError } from 'pg';
import { z } from 'zod';
import { confirmPassword } from '@/lib/confirm-password';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { allowed } from '@/lib/allowed';

type Failed = { error: string };

async function officeScope(permission: Permission) {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !allowed(role, permission)) return null;
  return { userId: ctx.user.id, officeId: ctx.office.id };
}

/** The messages of our own functions are written for the user. */
function dbError(err: unknown): Failed {
  if (err instanceof DatabaseError && ['42501', '23514'].includes(err.code ?? '')) {
    return { error: err.message };
  }
  throw err;
}

const Password = z.string().min(1, 'Въведете паролата си.').max(128);
const Ask = z.object({ companyId: z.uuid().nullable(), password: Password });

/** Returns the one-time number of the download. */
export async function askForExport(
  input: z.input<typeof Ask>,
): Promise<{ id: string; error?: undefined } | Failed> {
  const p = Ask.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const tenant = await officeScope('data.export');
  if (!tenant) return { error: 'Нямате право да свалите тези данни.' };
  const refused = await confirmPassword(tenant.userId, p.data.password);
  if (refused) return { error: refused };
  try {
    return {
      id: await withTenant(appPool, tenant, (c) => requestExport(c, p.data.companyId)),
    };
  } catch (err) {
    return dbError(err);
  }
}

const Delete = z.object({
  password: Password,
  handedOver: z.literal(true, 'Потвърдете, че фирмите са получили данните си.'),
});

export async function askForDeletion(input: {
  password: string;
  handedOver: boolean;
}): Promise<{ error?: string }> {
  const p = Delete.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const tenant = await officeScope('office.delete');
  if (!tenant) return { error: 'Само собственикът може да поиска изтриване на кантората.' };
  const refused = await confirmPassword(tenant.userId, p.data.password);
  if (refused) return { error: refused };
  try {
    await withTenant(appPool, tenant, requestOfficeDeletion);
  } catch (err) {
    return dbError(err);
  }
  revalidatePath('/', 'layout');
  return {};
}

export async function cancelDeletion(): Promise<{ error?: string }> {
  const tenant = await officeScope('office.delete');
  if (!tenant) return { error: 'Само собственикът може да откаже изтриването.' };
  try {
    await withTenant(appPool, tenant, cancelOfficeDeletion);
  } catch (err) {
    return dbError(err);
  }
  revalidatePath('/', 'layout');
  return {};
}
