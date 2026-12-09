import { viesFromSales, type Vies, type ViesDeclarant } from '@kantora/domain';
import type { Pool, PoolClient } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';
import { vatLedger } from './vat';

/**
 * VIES-декларация (ADR-0021): the rows from the sales ledger of the month and the data of
 * the sections VDR and VTR kept in the VAT settings. The ЕГН/ЛНЧ is never stored.
 */
export type ViesSettings = Omit<ViesDeclarant, 'personalId' | 'capacity'> & {
  capacity: 'A' | 'R' | '';
  correspondenceAddress: string;
};

export async function loadViesSettings(c: PoolClient): Promise<ViesSettings> {
  const r = await c.query<{
    correspondence_address: string | null;
    declarant_name: string | null;
    declarant_city: string | null;
    declarant_postcode: string | null;
    declarant_address: string | null;
    declarant_capacity: 'A' | 'R' | null;
  }>(
    `SELECT correspondence_address, declarant_name, declarant_city, declarant_postcode,
            declarant_address, declarant_capacity FROM app.vat_setting`,
  );
  const s = r.rows[0];
  return {
    correspondenceAddress: s?.correspondence_address ?? '',
    name: s?.declarant_name ?? '',
    city: s?.declarant_city ?? '',
    postcode: s?.declarant_postcode ?? '',
    address: s?.declarant_address ?? '',
    capacity: s?.declarant_capacity ?? '',
  };
}

export async function saveViesSettings(
  pool: Pool,
  tenant: ReportTenant,
  s: ViesSettings,
): Promise<void> {
  const v = (x: string) => x.trim() || null;
  await withTenant(pool, tenant, (c) =>
    c.query(
      `INSERT INTO app.vat_setting (office_id, company_id, correspondence_address, declarant_name,
                                    declarant_city, declarant_postcode, declarant_address, declarant_capacity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (company_id) DO UPDATE SET
         correspondence_address = EXCLUDED.correspondence_address,
         declarant_name = EXCLUDED.declarant_name,
         declarant_city = EXCLUDED.declarant_city,
         declarant_postcode = EXCLUDED.declarant_postcode,
         declarant_address = EXCLUDED.declarant_address,
         declarant_capacity = EXCLUDED.declarant_capacity`,
      [
        tenant.officeId,
        tenant.companyId,
        v(s.correspondenceAddress),
        v(s.name),
        v(s.city),
        v(s.postcode),
        v(s.address),
        s.capacity || null,
      ],
    ),
  );
}

export type ViesPackage = {
  month: string;
  company: { name: string; vatNumber: string | null; address: string };
  settings: ViesSettings;
  vies: Vies;
  /** Problems with the company data (the submitter's are checked at export). */
  problems: string[];
};

export async function viesPackage(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<ViesPackage> {
  const [sales, rest] = await Promise.all([
    vatLedger(pool, tenant, periodId, 'sales'),
    withTenant(pool, tenant, async (c) => ({
      settings: await loadViesSettings(c),
      company: (
        await c.query<{ name: string; vat_number: string | null }>(
          'SELECT name, vat_number FROM app.company WHERE id = $1',
          [tenant.companyId],
        )
      ).rows[0],
    })),
  ]);
  const vies = viesFromSales(sales.records);
  const problems = [...vies.problems];
  const vatNumber = rest.company?.vat_number ?? null;
  if (!vatNumber) problems.push('Фирмата няма ДДС номер (Настройки на ДДС).');
  if (!rest.settings.correspondenceAddress) {
    problems.push('Въведете адреса за кореспонденция на фирмата (Настройки на ДДС).');
  }
  if ([...(rest.company?.name ?? '')].length > 150) {
    problems.push('Името на фирмата е по-дълго от 150 знака.');
  }
  return {
    month: sales.month,
    company: {
      name: rest.company?.name ?? '',
      vatNumber,
      address: rest.settings.correspondenceAddress,
    },
    settings: rest.settings,
    vies,
    problems,
  };
}
