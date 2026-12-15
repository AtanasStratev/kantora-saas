import 'server-only';
import { cashDesks, type CashDesk } from '@kantora/db';
import { appPool } from './db';

/** The desks of the company and the one chosen by ?desk= (else the first active one). */
export async function pickDesk(
  tenant: { userId: string; officeId: string; companyId: string },
  wanted: string | undefined,
): Promise<{ desks: CashDesk[]; desk: CashDesk | null }> {
  const desks = await cashDesks(appPool, tenant);
  const desk =
    desks.find((d) => d.id === wanted) ?? desks.find((d) => d.isActive) ?? desks[0] ?? null;
  return { desks, desk };
}
