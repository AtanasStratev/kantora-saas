import type { Pool, PoolClient } from 'pg';
import { withUser } from './tenant';

/** ok; grace: over, still working with a warning; read_only (ADR-0072). Decided by the database. */
export type SubscriptionState = 'ok' | 'grace' | 'read_only';
export type Subscription = {
  status: string;
  state: SubscriptionState;
  /** Last paid day; null: no term. */
  until: string | null;
  readOnlyFrom: string | null;
  daysLeft: number | null;
};

const TODAY = `(now() AT TIME ZONE 'Europe/Sofia')::date`;

export async function officeSubscription(c: PoolClient): Promise<Subscription | null> {
  const r = await c.query<Subscription>(
    `SELECT subscription_status AS status, subscription_until::text AS until,
            app.subscription_state(subscription_status, subscription_until) AS state,
            (subscription_until + 15)::text AS "readOnlyFrom",
            subscription_until - ${TODAY} AS "daysLeft"
     FROM app.office WHERE id = app.current_office_id()`,
  );
  return r.rows[0] ?? null;
}

export type SubscriptionPayment = {
  id: string;
  paidOn: string;
  amount: string;
  paidUntil: string;
  note: string;
  annulReason: string | null;
};
const PAYMENT = `id, paid_on::text AS "paidOn", amount::text, paid_until::text AS "paidUntil", note,
  annul_reason AS "annulReason"`;

/** For the owner of the office; RLS gives nobody else a row. */
export async function subscriptionPayments(c: PoolClient): Promise<SubscriptionPayment[]> {
  const r = await c.query<SubscriptionPayment>(
    `SELECT ${PAYMENT} FROM app.subscription_payment
     WHERE office_id = app.current_office_id() ORDER BY created_at DESC, id`,
  );
  return r.rows;
}

/** Whoever comes back after this needs a link by e-mail: for the mail the action sends. */
export type ResetPerson = { name: string; email: string };

export async function resetMemberTwoFactor(c: PoolClient, userId: string): Promise<ResetPerson> {
  const r = await c.query<ResetPerson>('SELECT * FROM app.reset_member_two_factor($1)', [userId]);
  const person = r.rows[0];
  if (!person) throw new Error('No person was reset.');
  return person;
}

export type PanelOffice = {
  id: string;
  name: string;
  createdOn: string;
  companies: number;
  members: number;
  status: string;
  until: string | null;
  state: SubscriptionState;
  readOnlyFrom: string | null;
  deleteOn: string | null;
  lastPaidOn: string | null;
};
export type PanelEvent = {
  id: string;
  at: Date;
  operator: string | null;
  action: string;
  officeId: string | null;
  office: string | null;
  details: Record<string, string | null>;
  ip: string | null;
};
export const PANEL_PAGE_SIZE = 50;

/** What the panel can ask and do; the role of `pool` has these functions and no table. */
export function panel(pool: Pool, operatorId: string) {
  const run = <T>(fn: (c: PoolClient) => Promise<T>) => withUser(pool, operatorId, fn);
  const call = (sql: string, args: unknown[]) =>
    run(async (c) => {
      await c.query(sql, args);
    });
  return {
    isOperator: () =>
      run(async (c) => {
        const r = await c.query<{ ok: boolean }>('SELECT app.is_panel_operator() AS ok');
        return r.rows[0]?.ok ?? false;
      }),
    offices: (officeId?: string) =>
      run(async (c) => {
        const r = await c.query<PanelOffice>(
          `SELECT id, name, created_on::text AS "createdOn", companies, members, status,
                  until::text, state, read_only_from::text AS "readOnlyFrom",
                  delete_on::text AS "deleteOn", last_paid_on::text AS "lastPaidOn"
           FROM app.panel_offices($1)`,
          [officeId ?? null],
        );
        return r.rows;
      }),
    payments: (officeId: string) =>
      run(async (c) => {
        const r = await c.query<SubscriptionPayment>(
          `SELECT ${PAYMENT} FROM app.panel_payments($1)`,
          [officeId],
        );
        return r.rows;
      }),
    history: (f: { officeId?: string; before?: string } = {}) =>
      run(async (c) => {
        const r = await c.query<PanelEvent>(
          `SELECT id::text, at, operator, action, office_id AS "officeId", office, details, ip
           FROM app.panel_history($1, $2, $3)`,
          [f.officeId ?? null, f.before ?? null, PANEL_PAGE_SIZE + 1],
        );
        const rows = r.rows.slice(0, PANEL_PAGE_SIZE);
        return { rows, next: r.rows.length > PANEL_PAGE_SIZE ? (rows.at(-1)?.id ?? null) : null };
      }),
    setTerm: (officeId: string, until: string, reason: string) =>
      call('SELECT app.panel_set_term($1, $2, $3)', [officeId, until, reason]),
    suspend: (officeId: string, suspend: boolean, reason: string) =>
      call('SELECT app.panel_suspend($1, $2, $3)', [officeId, suspend, reason]),
    recordPayment: (
      officeId: string,
      p: { paidOn: string; amount: string; until: string; note: string },
    ) =>
      call('SELECT app.panel_record_payment($1, $2, $3, $4, $5)', [
        officeId,
        p.paidOn,
        p.amount,
        p.until,
        p.note,
      ]),
    annulPayment: (officeId: string, paymentId: string, reason: string) =>
      call('SELECT app.panel_annul_payment($1, $2, $3)', [officeId, paymentId, reason]),
    resetTwoFactor: (officeId: string, email: string, checked: string) =>
      run(async (c) => {
        const r = await c.query<ResetPerson>(
          'SELECT * FROM app.panel_reset_two_factor($1, $2, $3)',
          [officeId, email, checked],
        );
        const person = r.rows[0];
        if (!person) throw new Error('No person was reset.');
        return person;
      }),
  };
}
export type Panel = ReturnType<typeof panel>;
