import { can, isRole } from '@kantora/domain';
import { nextInventoryNo } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { AssetForm } from '../AssetForm';
import { formOptions } from '../data';

/** A new asset in the register (ADR-0031). */
export default async function NewAssetPage() {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
  }
  if (!isRole(role) || !can(role, 'accounting.post')) {
    return (
      <EmptyState
        title="Нямате право да въвеждате активи"
        next="Обърнете се към главния счетоводител."
      />
    );
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const [{ groups, counterparties }, inventoryNo] = await Promise.all([
    formOptions(tenant),
    nextInventoryNo(appPool, tenant),
  ]);
  if (groups.length === 0) {
    return (
      <EmptyState
        title="Няма групи активи"
        next="Групите и сметките им се добавят от „ДМА: настройки“."
      />
    );
  }
  return (
    <div className="max-w-3xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/assets">
          ← Регистър на активите
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">Нов актив</h1>
      <p className="mb-4 text-sm text-fg-muted">
        {ctx.company.name} · Сметките идват от групата. Регистърът не осчетоводява: покупката се
        осчетоводява от фактурата.
      </p>
      <AssetForm
        groups={groups}
        counterparties={counterparties}
        initial={{
          inventoryNo,
          name: '',
          groupId: '',
          acquisitionDate: '',
          putInUseDate: '',
          cost: '',
          residualValue: '',
          usefulLifeMonths: '',
          taxCategory: '',
          taxBasis: 'standard',
          taxRate: '',
          document: '',
          counterpartyId: '',
        }}
      />
    </div>
  );
}
