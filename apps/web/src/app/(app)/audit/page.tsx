import {
  AUDIT_ACTIONS,
  AUDIT_ACTION_LABEL,
  AUDIT_DETAIL_TABLES,
  AUDIT_TABLE_LABEL,
  auditFieldLabel,
  auditFields,
  auditTableLabel,
  auditTime,
  auditValue,
  type AuditRef,
  compareNames,
} from '@kantora/domain';
import { auditLog, lastAuditCheck, withTenant, type AuditFilter, type AuditRow } from '@kantora/db';
import Link from '@/components/Link';
import { z } from 'zod';
import { Button, EmptyState, inputClass } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { AuditCheckStatus } from './AuditCheckStatus';
import { allowed } from '@/lib/allowed';

/** A wrong value in the address is ignored, like an empty field of the form. */
const Search = z.object({
  company: z
    .union([z.uuid(), z.literal('office')])
    .optional()
    .catch(undefined),
  user: z.uuid().optional().catch(undefined),
  table: z
    .string()
    .refine((t) => t in AUDIT_TABLE_LABEL)
    .optional()
    .catch(undefined),
  action: z.enum(AUDIT_ACTIONS).optional().catch(undefined),
  from: z.iso.date().optional().catch(undefined),
  to: z.iso.date().optional().catch(undefined),
  record: z.uuid().optional().catch(undefined),
  details: z.literal('1').optional().catch(undefined),
  before: z
    .string()
    .regex(/^\d{1,18}$/)
    .optional()
    .catch(undefined),
});
type Search = z.infer<typeof Search>;

const href = (s: Search, change: Partial<Record<keyof Search, string | undefined>>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...s, ...change })) if (v) p.set(k, v);
  const q = p.toString();
  return q ? `/audit?${q}` : '/audit';
};

/** Одитен журнал (ADR-0065): who changed what and when. Only for the owner of the office. */
export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !allowed(role, 'audit.view')) {
    return (
      <EmptyState
        title="Одитният журнал е за собственика на кантората"
        next="Ако ви трябва справка кой какво е променил, обърнете се към собственика."
      />
    );
  }
  const s = Search.parse(await searchParams);
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id };
  const filter: AuditFilter = {
    ...(s.company ? { company: s.company } : {}),
    ...(s.user ? { userId: s.user } : {}),
    ...(s.table ? { table: s.table } : {}),
    ...(s.action ? { action: s.action } : {}),
    ...(s.from ? { from: s.from } : {}),
    ...(s.to ? { to: s.to } : {}),
    ...(s.record ? { recordId: s.record } : {}),
    ...(s.details ? { details: true } : {}),
    ...(s.before ? { before: s.before } : {}),
  };
  const [page, users, check] = await Promise.all([
    auditLog(appPool, tenant, filter),
    withTenant(
      appPool,
      tenant,
      async (c) =>
        (
          await c.query<{ id: string; full_name: string }>(
            `SELECT u.id, u.full_name FROM app.office_membership m JOIN app.users u ON u.id = m.user_id
             ORDER BY u.full_name`,
          )
        ).rows,
    ),
    withTenant(appPool, tenant, lastAuditCheck),
  ]);
  const label = (ref: AuditRef, id: string) => page.labels.get(`${ref}:${id}`) ?? null;
  const tables = Object.entries(AUDIT_TABLE_LABEL).sort((a, b) => compareNames(a[1], b[1]));
  const filtered = Object.keys(filter).some((k) => k !== 'before' && k !== 'details');
  const field = 'flex flex-col gap-1 text-xs text-fg-muted';

  return (
    <div className="max-w-6xl">
      <h1 className="mb-1 text-xl font-semibold">Одитен журнал — {ctx.office.name}</h1>
      <p className="mb-4 text-sm text-fg-muted">
        Кой какво е променил и кога, най-новото отгоре. Записите не могат да се променят или
        изтриват. ЕГН, IBAN и заплати не се показват. Кой кога е влизал, е във{' '}
        <Link className="text-accent underline" href="/audit/sign-ins">
          „Входове“
        </Link>
        .
      </p>

      <AuditCheckStatus check={check} />

      <form action="/audit" className="mb-4 flex flex-wrap items-end gap-3" role="search">
        <div className={field}>
          <label htmlFor="audit-company">Фирма</label>
          <select
            id="audit-company"
            name="company"
            defaultValue={s.company ?? ''}
            className={`${inputClass} w-48`}
          >
            <option value="">всички</option>
            <option value="office">само кантората</option>
            {ctx.companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className={field}>
          <label htmlFor="audit-user">Потребител</label>
          <select
            id="audit-user"
            name="user"
            defaultValue={s.user ?? ''}
            className={`${inputClass} w-44`}
          >
            <option value="">всички</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.full_name}
              </option>
            ))}
          </select>
        </div>
        <div className={field}>
          <label htmlFor="audit-table">Какво</label>
          <select
            id="audit-table"
            name="table"
            defaultValue={s.table ?? ''}
            className={`${inputClass} w-52`}
          >
            <option value="">всичко</option>
            {tables.map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <div className={field}>
          <label htmlFor="audit-action">Действие</label>
          <select
            id="audit-action"
            name="action"
            defaultValue={s.action ?? ''}
            className={`${inputClass} w-32`}
          >
            <option value="">всички</option>
            {AUDIT_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {AUDIT_ACTION_LABEL[a]}
              </option>
            ))}
          </select>
        </div>
        <label className={field}>
          От дата
          <input type="date" name="from" defaultValue={s.from} className={inputClass} />
        </label>
        <label className={field}>
          До дата
          <input type="date" name="to" defaultValue={s.to} className={inputClass} />
        </label>
        {s.record ? <input type="hidden" name="record" value={s.record} /> : null}
        {s.details ? <input type="hidden" name="details" value="1" /> : null}
        <Button inline type="submit">
          Покажи
        </Button>
        {filtered ? (
          <Link className="py-1 text-sm text-accent underline" href="/audit">
            Изчисти
          </Link>
        ) : null}
      </form>

      {s.record ? (
        <p className="mb-2 text-sm">
          Показана е историята на един запис.{' '}
          <Link
            className="text-accent underline"
            href={href(s, { record: undefined, before: undefined })}
          >
            Всички записи
          </Link>
        </p>
      ) : !s.table ? (
        <p className="mb-2 text-sm text-fg-muted">
          {s.details
            ? 'Показани са и редовете на статиите, документите и ведомостите.'
            : 'Редовете на статиите, документите и ведомостите са скрити.'}{' '}
          <Link
            className="text-accent underline"
            href={href(s, { details: s.details ? undefined : '1', before: undefined })}
          >
            {s.details ? 'Скрий ги' : 'Покажи ги'}
          </Link>
        </p>
      ) : null}

      {page.rows.length === 0 ? (
        <EmptyState
          title="Няма промени за тези условия"
          next={filtered ? 'Разширете периода или изчистете филтрите.' : 'Журналът се пълни сам.'}
        />
      ) : (
        <table className="w-full table-fixed border-collapse text-sm" aria-label="Одитен журнал">
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className="w-40 px-2 py-1 font-normal">Кога</th>
              <th className="w-40 px-2 py-1 font-normal">Кой</th>
              <th className="w-60 px-2 py-1 font-normal">Запис</th>
              <th className="px-2 py-1 font-normal">Промяна</th>
            </tr>
          </thead>
          <tbody>
            {page.rows.map((r) => (
              <tr key={r.id} className="border-b border-line align-top">
                <td className="px-2 py-1 tabular-nums">{auditTime(r.at)}</td>
                <td className="px-2 py-1 break-words">
                  {who(r)}
                  {r.ip ? <span className="block text-xs text-fg-muted">{r.ip}</span> : null}
                </td>
                <td className="px-2 py-1 break-words">
                  {auditTableLabel(r.table_name)}
                  <Subject row={r} label={label} />
                  {r.table_name === 'company' ? null : (
                    <span className="block text-xs text-fg-muted">
                      {r.company ?? (r.company_id ? 'фирма без достъп' : 'кантората')}
                    </span>
                  )}
                  {r.record_id && !s.record && !AUDIT_DETAIL_TABLES.includes(r.table_name) ? (
                    <Link
                      className="block w-fit text-xs text-accent underline"
                      href={href({}, { table: r.table_name, record: r.record_id })}
                    >
                      история
                    </Link>
                  ) : null}
                </td>
                <td className="px-2 py-1 break-words">
                  <Change row={r} label={label} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <nav aria-label="Страници" className="mt-3 flex gap-4 text-sm">
        {s.before ? (
          <Link className="text-accent underline" href={href(s, { before: undefined })}>
            ← Най-новите
          </Link>
        ) : null}
        {page.next ? (
          <Link className="text-accent underline" href={href(s, { before: page.next })}>
            По-стари →
          </Link>
        ) : null}
      </nav>
    </div>
  );
}

type Label = (ref: AuditRef, id: string) => string | null;

function who(r: AuditRow): string {
  if (r.user_id) return r.user_name ?? 'бивш потребител';
  if (r.actor === 'system:support') return 'поддръжката на програмата';
  if (r.actor === 'system:rekey') return 'смяна на ключа';
  return `програмата (${r.actor.replace(/^system:/, '')})`;
}

/** The record by its present name, else by the name or number written in the log. */
function Subject({ row, label }: { row: AuditRow; label: Label }) {
  const v = row.new_values ?? row.old_values ?? {};
  const own = row.record_id ? label(row.table_name as AuditRef, row.record_id) : null;
  const written = [v.name, v.full_name, v.number, v.code, v.file_name].find(
    (x) => typeof x === 'string' || typeof x === 'number',
  );
  const text = own ?? (written === undefined ? null : String(written));
  return text ? <strong className="font-semibold"> {text}</strong> : null;
}

function Change({ row, label }: { row: AuditRow; label: Label }) {
  const fields = auditFields(row.old_values, row.new_values);
  if (row.action === 'UPDATE') {
    return (
      <>
        <span className="text-xs text-fg-muted">{AUDIT_ACTION_LABEL.UPDATE}</span>
        <ul>
          {fields.map((f) => (
            <li key={f}>
              <span className="text-fg-muted">{auditFieldLabel(f)}:</span>{' '}
              {auditValue(f, row.old_values?.[f], label)} →{' '}
              {auditValue(f, row.new_values?.[f], label)}
            </li>
          ))}
        </ul>
      </>
    );
  }
  const values = row.action === 'INSERT' ? row.new_values : row.old_values;
  return (
    <details>
      <summary className={row.action === 'DELETE' ? 'text-negative' : ''}>
        {AUDIT_ACTION_LABEL[row.action]}
        <span className="text-xs text-fg-muted">
          {' '}
          · {fields.length} {fields.length === 1 ? 'поле' : 'полета'}
        </span>
      </summary>
      <ul>
        {fields.map((f) => (
          <li key={f}>
            <span className="text-fg-muted">{auditFieldLabel(f)}:</span>{' '}
            {auditValue(f, values?.[f], label)}
          </li>
        ))}
      </ul>
    </details>
  );
}
