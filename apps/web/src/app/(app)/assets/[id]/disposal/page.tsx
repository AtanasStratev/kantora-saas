import { DISPOSAL_KIND_LABEL, formatAmount, formatDate } from '@kantora/domain';
import { assetDisposals, assetSettings, disposalPreview, fixedAsset } from '@kantora/db';
import Link from '@/components/Link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { loadAccounts } from '@/lib/ledger-data';
import { DisposalForm, DisposalValuesView, UndoDisposal } from './DisposalForm';
import { allowed } from '@/lib/allowed';

/** Disposal of an asset: sale, scrapping, shortage (ADR-0035). */
export default async function AssetDisposalPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
  }
  if (!allowed(role, 'accounting.post')) {
    return (
      <EmptyState
        title="Нямате право да отписвате активи"
        next="Обърнете се към главния счетоводител."
      />
    );
  }
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const a = await fixedAsset(appPool, tenant, id);
  if (!a) notFound();
  const [disposals, policy, accounts] = await Promise.all([
    assetDisposals(appPool, tenant, id),
    assetSettings(appPool, tenant),
    loadAccounts(tenant),
  ]);
  const live = disposals.find((d) => d.reversedBy === null) ?? null;
  const shown = live ? await disposalPreview(appPool, tenant, id, live.kind, live.date) : null;
  const options = accounts
    .filter((x) => x.isPostable && x.isActive)
    .map((x) => ({ id: x.id, label: `${x.code} ${x.name}` }));

  return (
    <div className="max-w-3xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/assets">
          ← Регистър на активите
        </Link>
        {' · '}
        <Link className="text-accent underline" href={`/assets/${a.id}/plan`}>
          Амортизационни планове
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">
        Отписване: № {a.inventoryNo} „{a.name}“
      </h1>
      <p className="mb-4 text-sm text-fg-muted">
        {a.groupName} · отчетна стойност {formatAmount(a.cost)} {a.currency}
        {a.putInUseDate ? ` · в употреба от ${formatDate(a.putInUseDate)}` : ' · не е в употреба'}
      </p>

      {live && shown?.ok ? (
        <section aria-labelledby="disposed" className="mb-6 rounded border border-line p-4">
          <h2 id="disposed" className="mb-2 font-semibold">
            Отписан на {formatDate(live.date)}: {DISPOSAL_KIND_LABEL[live.kind].toLowerCase()}
          </h2>
          <p className="mb-3 text-sm">
            Статия{' '}
            <Link className="text-accent underline" href={`/journal/${live.entryId}`}>
              № {live.entryNumber}
            </Link>
            {live.document ? ` · ${live.document}` : ''}. Активът е заключен: поправка и промени
            след отмяна на отписването.
          </p>
          <DisposalValuesView
            values={shown.values}
            month={`${live.date.slice(5, 7)}.${live.date.slice(0, 4)}`}
            accountLabel={live.accountLabel}
            assetAccount={a.assetAccountLabel}
            depreciationAccount={a.depreciationAccountLabel}
          />
          <UndoDisposal id={live.id} />
        </section>
      ) : (
        <DisposalForm
          assetId={a.id}
          accounts={options}
          defaultAccountId={policy.disposalAccountId}
          assetAccount={a.assetAccountLabel}
          depreciationAccount={a.depreciationAccountLabel}
        />
      )}

      {disposals.some((d) => d.reversedBy !== null) ? (
        <section aria-labelledby="undone" className="mt-6">
          <h2 id="undone" className="mb-1 text-sm font-semibold">
            Отменени отписвания
          </h2>
          <ul className="text-sm text-fg-muted">
            {disposals
              .filter((d) => d.reversedBy !== null)
              .map((d) => (
                <li key={d.id}>
                  {formatDate(d.date)}, {DISPOSAL_KIND_LABEL[d.kind].toLowerCase()}: статия №{' '}
                  {d.entryNumber}, сторно № {d.reversedBy}
                </li>
              ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
