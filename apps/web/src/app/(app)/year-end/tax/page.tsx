import { can, formatAmount } from '@kantora/domain';
import { corporateTaxState } from '@kantora/db';
import Link from '@/components/Link';
import { ExportLinks } from '@/components/ExportLinks';
import { EmptyState } from '@/components/ui';
import { corporateTaxRows, DIFFERENCE_LABEL } from '@/lib/corporate-tax';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { loadAccounts } from '@/lib/ledger-data';
import { AdjustmentForm, LossForm, PostTaxForm, RemoveButton, RevokeTax } from './TaxForms';
import { allowed } from '@/lib/allowed';

/**
 * Данъчен финансов резултат и корпоративен данък за годината на избрания период
 * (ЗКПО, чл. 18–24, 70–72, 92; ADR-0039).
 */
export default async function CorporateTaxPage() {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company || !ctx.period) {
    return (
      <EmptyState title="Изберете фирма и период" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />
    );
  }
  if (!allowed(role, 'accounting.view')) {
    return (
      <EmptyState
        title="Нямате достъп до счетоводството"
        next="Обърнете се към собственика на кантората."
      />
    );
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const [st, accounts] = await Promise.all([
    corporateTaxState(appPool, tenant, ctx.period.id),
    loadAccounts(tenant),
  ]);
  if (!st) {
    return (
      <EmptyState title="Периодът не е намерен" next="Изберете друг период:" shortcut="Alt+P" />
    );
  }
  const canEdit = can(role, 'accounting.post') && !st.live;
  const canPost = can(role, 'period.lock');
  const options = accounts
    .filter((a) => a.isPostable && a.isActive)
    .map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }));
  const { rows, strong } = corporateTaxRows(st);
  const c = st.calc;

  return (
    <section className="max-w-4xl">
      <p className="mb-2 text-sm">
        <Link href="/year-end" className="text-accent underline">
          ← Годишно приключване
        </Link>
      </p>
      <div className="mb-1 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Данъчен финансов резултат за {st.year.year} г.</h1>
        <span className="ml-auto">
          <ExportLinks report="corporate-tax" params={{}} />
        </span>
      </div>
      <p className="mb-4 max-w-3xl text-sm text-fg-muted">
        В {st.year.currency}. Данни за годишната данъчна декларация (ЗКПО, чл. 92). Редовете са по
        членове на ЗКПО: образецът на декларацията за {st.year.year} г. още не е в системата, затова
        номерата на редовете му не са тук. Друга година: <kbd>Alt</kbd>+<kbd>P</kbd>.
      </p>

      {st.missingParams.length > 0 ? (
        <p className="mb-3 text-sm text-negative" role="alert">
          Липсват параметри за {st.year.year} г.: {st.missingParams.join('; ')}.
        </p>
      ) : null}
      {st.markedAccounts === 0 ? (
        <p className="mb-3 text-sm text-negative" role="note">
          Няма отбелязани сметки за приходи и разходи: отбележете ги на екрана{' '}
          <Link href="/year-end" className="text-accent underline">
            Годишно приключване
          </Link>
          .
        </p>
      ) : null}
      {st.previousWithoutReturn !== null ? (
        <p className="mb-3 text-sm" role="note">
          За {st.previousWithoutReturn} г. няма записан данъчен резултат. Ако тогава има загуба,
          въведете я по-долу като загуба от минала година.
        </p>
      ) : null}
      {st.assetsSkipped > 0 ? (
        <p className="mb-3 text-sm" role="note">
          {st.assetsSkipped} актива без данъчен план не са в корекциите:{' '}
          <Link href="/assets/tax-year" className="text-accent underline">
            вижте данъчните амортизации
          </Link>
          .
        </p>
      ) : null}

      <table className="mb-4 w-full text-sm" aria-label="Данъчен финансов резултат">
        <thead>
          <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
            <th className="py-1 pr-3 font-normal">Показател</th>
            <th className="py-1 pr-3 font-normal">Основание</th>
            <th className="py-1 text-right font-normal">Сума</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, basis, amount], i) => (
            <tr
              key={i}
              className={`border-b border-line ${strong.includes(i) ? 'font-semibold' : ''}`}
            >
              <td className="py-1 pr-3">{label}</td>
              <td className="py-1 pr-3 text-fg-muted">{basis}</td>
              <td className="py-1 text-right tabular-nums">{formatAmount(amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {c && c.expired.length > 0 ? (
        <p className="mb-3 text-sm text-fg-muted">
          С изтекъл срок (не се приспадат):{' '}
          {c.expired.map((l) => `${l.year} г. ${formatAmount(l.remaining)}`).join('; ')}.
        </p>
      ) : null}

      {st.live ? (
        <div
          className="mb-6 rounded border border-line bg-surface-raised p-4 text-sm"
          role="status"
        >
          <p>
            Данъчният резултат е записан
            {st.live.entryId ? (
              <>
                {' '}
                със{' '}
                <Link href={`/journal/${st.live.entryId}`} className="text-accent underline">
                  статия № {st.live.number}
                </Link>
              </>
            ) : (
              ' без статия (данъкът е нула)'
            )}
            : данък {formatAmount(st.live.taxAmount)} {st.year.currency}.
          </p>
          {st.live.stale ? (
            <p className="mt-2 text-negative">
              Числата са се променили след записа. Отменете записа и запишете отново.
            </p>
          ) : null}
          {st.laterYear !== null ? (
            <p className="mt-2 text-fg-muted">
              Има записан данъчен резултат за {st.laterYear} г.: за отмяна първо отменете него.
            </p>
          ) : canPost ? (
            <RevokeTax locked={st.december.locked} />
          ) : null}
        </div>
      ) : canPost && c ? (
        <PostTaxForm
          accounts={options}
          tax={c.tax}
          currency={st.year.currency}
          expenseAccountId={st.defaults.expenseAccountId}
          payableAccountId={st.defaults.payableAccountId}
          locked={st.december.locked}
        />
      ) : null}

      <h2 className="mt-6 mb-2 text-lg font-semibold">Корекции на счетоводния резултат</h2>
      <p className="mb-2 max-w-3xl text-sm text-fg-muted">
        Амортизациите и отписаните активи идват от регистъра на ДМА. Другите увеличения и намаления
        се въвеждат тук, всяко с основание от ЗКПО.
      </p>
      <table className="mb-3 w-full text-sm" aria-label="Корекции">
        <thead>
          <tr className="border-b border-line text-left text-xs text-fg-muted">
            <th className="py-1 pr-3 font-normal">Вид</th>
            <th className="py-1 pr-3 font-normal">Описание</th>
            <th className="py-1 pr-3 font-normal">Основание</th>
            <th className="py-1 pr-3 text-right font-normal">Сума</th>
            <th className="py-1 font-normal">
              <span className="sr-only">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {st.lines.length === 0 ? (
            <tr>
              <td colSpan={5} className="py-2 text-fg-muted">
                Няма корекции.
              </td>
            </tr>
          ) : (
            st.lines.map((l, i) => (
              <tr key={l.id ?? `a${i}`} className="border-b border-line">
                <td className="py-1 pr-3">
                  {l.direction === 'increase' ? 'Увеличение' : 'Намаление'},{' '}
                  {DIFFERENCE_LABEL[l.difference]}
                </td>
                <td className="py-1 pr-3">
                  {l.description}
                  {l.source === 'assets' ? <span className="text-fg-muted"> (от ДМА)</span> : null}
                </td>
                <td className="py-1 pr-3">{l.legalBasis}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{formatAmount(l.amount)}</td>
                <td className="py-1 text-right">
                  {l.id && canEdit ? (
                    <RemoveButton
                      kind="adjustment"
                      id={l.id}
                      label={l.description || l.legalBasis}
                    />
                  ) : null}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      {canEdit ? <AdjustmentForm /> : null}

      <h2 className="mt-6 mb-2 text-lg font-semibold">Данъчни загуби от минали години</h2>
      <p className="mb-2 max-w-3xl text-sm text-fg-muted">
        Загубите за годините, записани тук, се вземат сами. Загубите отпреди системата се въвеждат с
        приспаднатото от тях досега (в лева за годините до 2025 г.). Приспадат се от най-старата
        (ЗКПО, чл. 72), до {st.params ? `${st.params.offsetPercent} %` : '…'} от положителния
        резултат и в срок от {st.params ? `${st.params.carryYears} години` : '…'}.
      </p>
      <table className="mb-3 w-full text-sm" aria-label="Данъчни загуби">
        <thead>
          <tr className="border-b border-line text-left text-xs text-fg-muted">
            <th className="py-1 pr-3 font-normal">Година</th>
            <th className="py-1 pr-3 font-normal">Откъде</th>
            <th className="py-1 pr-3 text-right font-normal">Загуба</th>
            <th className="py-1 pr-3 text-right font-normal">
              Остатък в началото на годината, {st.year.currency}
            </th>
            <th className="py-1 font-normal">
              <span className="sr-only">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {st.losses.length === 0 ? (
            <tr>
              <td colSpan={5} className="py-2 text-fg-muted">
                Няма загуби от минали години.
              </td>
            </tr>
          ) : (
            st.losses.map((l) => (
              <tr key={`${l.source}${l.year}`} className="border-b border-line">
                <td className="py-1 pr-3">{l.year}</td>
                <td className="py-1 pr-3">
                  {l.source === 'opening' ? 'въведена' : 'данъчен резултат'}
                </td>
                <td className="py-1 pr-3 text-right tabular-nums">
                  {formatAmount(l.amount)} {l.currency}
                </td>
                <td className="py-1 pr-3 text-right tabular-nums">{formatAmount(l.remaining)}</td>
                <td className="py-1 text-right">
                  {l.openingId && canEdit ? (
                    <RemoveButton kind="loss" id={l.openingId} label={`загуба за ${l.year} г.`} />
                  ) : null}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      {canEdit ? <LossForm /> : null}
    </section>
  );
}
