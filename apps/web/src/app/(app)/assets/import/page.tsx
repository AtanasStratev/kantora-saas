import { can, isRole } from '@kantora/domain';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { AssetImportForm } from './AssetImportForm';

/** Import of assets taken over from another program (ADR-0036). */
export default async function AssetImportPage() {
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
  // By default: the end of the year before the current period's.
  const year = (ctx.period?.year ?? new Date().getFullYear()) - 1;
  return (
    <div className="max-w-5xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/assets">
          ← Регистър на активите
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">Внос на активи от Excel</h1>
      <p className="mb-3 max-w-3xl text-sm text-fg-muted">
        Активите от досегашната програма с натрупаните амортизации (счетоводна и данъчна) към дата.
        Плановете продължават от следващия месец: остатъкът се разпределя в оставащите месеци от
        полезния живот. Вносът не осчетоводява: салдата на сметките идват с началните салда.
      </p>
      <p className="mb-4 text-sm">
        <a className="text-accent underline" href="/asset-import-template" download>
          Изтегли празния шаблон за активи (.xlsx)
        </a>
      </p>
      <AssetImportForm defaultDate={`${year}-12-31`} />
    </div>
  );
}
