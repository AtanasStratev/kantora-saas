import { assetGroups } from '@kantora/db';
import { appPool } from '@/lib/db';
import { loadCounterparties } from '@/lib/ledger-data';
import type { GroupOption } from './AssetForm';

type Tenant = { userId: string; officeId: string; companyId: string };

/** Active groups for a new asset; the asset's own group is kept even if inactive. */
export async function formOptions(tenant: Tenant, keepGroupId?: string) {
  const [groups, counterparties] = await Promise.all([
    assetGroups(appPool, tenant),
    loadCounterparties(tenant),
  ]);
  const options: GroupOption[] = groups
    .filter((g) => g.isActive || g.id === keepGroupId)
    .map((g) => ({
      id: g.id,
      label: `${g.name} (${g.assetAccountLabel})`,
      taxCategory: g.taxCategory,
      usefulLifeMonths: g.usefulLifeMonths,
    }));
  return {
    groups: options,
    counterparties: counterparties.map((c) => ({
      id: c.id,
      label: c.eik ? `${c.name} (${c.eik})` : c.name,
    })),
  };
}
