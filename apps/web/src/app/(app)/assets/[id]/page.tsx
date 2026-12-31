import { formatDate } from '@kantora/domain';
import { fixedAsset } from '@kantora/db';
import Link from '@/components/Link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { AssetForm } from '../AssetForm';
import { formOptions } from '../data';
import { allowed } from '@/lib/allowed';

/** Correction of a registered asset (ADR-0031). */
export default async function AssetPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
  }
  if (!allowed(role, 'accounting.post')) {
    return (
      <EmptyState
        title="Нямате право да променяте активи"
        next="Обърнете се към главния счетоводител."
      />
    );
  }
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const a = await fixedAsset(appPool, tenant, id);
  if (!a) notFound();
  const { groups, counterparties } = await formOptions(tenant, a.groupId);
  return (
    <div className="max-w-3xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/assets">
          ← Регистър на активите
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">
        Актив № {a.inventoryNo} „{a.name}“
      </h1>
      <p className="mb-4 text-sm text-fg-muted">
        Сметки: {a.assetAccountLabel} · {a.depreciationAccountLabel} · {a.expenseAccountLabel}. При
        смяна на групата активът взема сметките на новата група.{' '}
        <Link className="text-accent underline" href={`/assets/${a.id}/plan`}>
          Амортизационни планове
        </Link>
        {' · '}
        <Link className="text-accent underline" href={`/assets/${a.id}/disposal`}>
          Отписване
        </Link>
      </p>
      {a.disposedOn ? (
        <p role="note" className="mb-4 text-sm text-warning">
          Активът е отписан на {formatDate(a.disposedOn)} и вече не се поправя. За поправка първо
          отменете отписването.
        </p>
      ) : null}
      {a.accrued && !a.disposedOn ? (
        <p role="note" className="mb-4 text-sm text-warning">
          Активът има начислена амортизация: групата, датите, стойностите и полезният живот вече не
          се променят. Поправка: отменете начисленията или въведете промяна от плановете.
        </p>
      ) : null}
      <AssetForm
        assetId={a.id}
        groups={groups}
        counterparties={counterparties}
        initial={{
          inventoryNo: a.inventoryNo,
          name: a.name,
          groupId: a.groupId,
          acquisitionDate: a.acquisitionDate,
          putInUseDate: a.putInUseDate ?? '',
          cost: a.cost.replace('.', ','),
          residualValue: a.residualValue === '0.00' ? '' : a.residualValue.replace('.', ','),
          usefulLifeMonths: String(a.usefulLifeMonths),
          taxCategory: a.taxCategory ? String(a.taxCategory) : '',
          taxBasis: a.taxBasis,
          taxRate: a.taxRate?.replace('.', ',') ?? '',
          document: a.document ?? '',
          counterpartyId: a.counterpartyId ?? '',
        }}
      />
    </div>
  );
}
