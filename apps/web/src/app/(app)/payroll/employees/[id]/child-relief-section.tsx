import { formatDate } from '@kantora/domain';
import { childReliefDeclarations, type ReportTenant } from '@kantora/db';
import { appPool } from '@/lib/db';
import { ChildReliefForm, DeleteChildReliefButton } from '../child-relief-forms';

const kids = (children: number, disabled: number) =>
  [
    children > 0 ? (children === 3 ? '3 и повече деца' : children === 1 ? '1 дете' : '2 деца') : '',
    disabled > 0 ? `${disabled} с увреждане` : '',
  ]
    .filter(Boolean)
    .join(', ');

/** The declaration for the advance relief for children (ЗДБРБ 2026, ПЗР § 3, ал. 5; ADR-0052). */
export async function ChildReliefSection({
  tenant,
  employeeId,
  canEdit,
}: {
  tenant: ReportTenant;
  employeeId: string;
  canEdit: boolean;
}) {
  const list = await childReliefDeclarations(appPool, tenant, employeeId);
  return (
    <section aria-labelledby="child-relief" className="mb-6">
      <h2 id="child-relief" className="mb-1 font-semibold">
        Облекчение за деца (авансово)
      </h2>
      <p className="mb-2 text-sm text-fg-muted">
        По писмена декларация данъчната основа намалява всеки месец от месеца на декларацията (за
        2026 г.: ЗДБРБ 2026, ПЗР § 3, ал. 4–8; от 2027 г.: ЗДДФЛ, чл. 22г¹). Декларацията се въвежда
        отделно за всяка година. При годишното изравняване облекчението се проверява.
      </p>
      {list.length === 0 ? (
        <p className="mb-2 text-sm text-fg-muted">Няма декларация.</p>
      ) : (
        <ul className="mb-2 text-sm" aria-label="Декларации за облекчение за деца">
          {list.map((x) => (
            <li key={x.year} className="flex flex-wrap items-center gap-3">
              <span>
                {x.year} г.: {kids(x.children, x.disabledChildren)}, декларация от{' '}
                {formatDate(x.declaredOn)}
              </span>
              {canEdit ? <DeleteChildReliefButton employeeId={employeeId} year={x.year} /> : null}
            </li>
          ))}
        </ul>
      )}
      {canEdit ? (
        <details>
          <summary className="cursor-pointer text-sm text-accent">Декларация</summary>
          <div className="mt-2 max-w-md">
            <ChildReliefForm employeeId={employeeId} />
          </div>
        </details>
      ) : null}
    </section>
  );
}
