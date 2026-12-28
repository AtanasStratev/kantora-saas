/** Sign-in events, attempts, sessions (ADR-0071): who may see and end what. */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signInEvents } from './sign-in-events';
import { withTenant, withUser } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const auth = new pg.Pool({ connectionString: process.env.AUTH_DATABASE_URL });
const U = { owner: randomUUID(), member: randomUUID(), other: randomUUID() };
let office = '';
let otherOffice = '';

const session = async (userId: string) => {
  const id = randomUUID();
  await auth.query(
    `INSERT INTO auth.session (id, "userId", token, "expiresAt") VALUES ($1, $2, $3, now() + interval '12 hours')`,
    [id, userId, randomUUID()],
  );
  return id;
};
const sessions = async (userId: string) =>
  (await auth.query('SELECT 1 FROM auth.session WHERE "userId" = $1', [userId])).rowCount;
const kinds = (rows: { kind: string; user_id: string }[]) => rows.map((r) => [r.user_id, r.kind]);

beforeAll(async () => {
  for (const id of Object.values(U)) {
    await admin.query('INSERT INTO auth."user" (id, name, email) VALUES ($1, $2, $3)', [
      id,
      `Вход ${id.slice(0, 4)}`,
      `${id}@test.local`,
    ]);
    await auth.query(
      `INSERT INTO auth.event (user_id, kind, ip) VALUES ($1, 'sign_in', '192.0.2.7')`,
      [id],
    );
  }
  const register = (id: string) =>
    withUser(app, id, async (c) => {
      const r = await c.query<{ id: string }>(
        `SELECT app.register_office('Кантора Входове') AS id`,
      );
      return r.rows[0]!.id;
    });
  office = await register(U.owner);
  otherOffice = await register(U.other);
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.system_actor', 'test', true)`);
    await c.query(
      `INSERT INTO app.users (id, email, full_name) VALUES ($1, $2, 'Член') ON CONFLICT DO NOTHING`,
      [U.member, `${U.member}@test.local`],
    );
    await c.query(
      `INSERT INTO app.office_membership (office_id, user_id, role) VALUES ($1, $2, 'accountant')`,
      [office, U.member],
    );
    await c.query('COMMIT');
  } finally {
    c.release();
  }
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end(), auth.end()]);
});

describe('sign-in events', () => {
  it('the owner sees the office, a member only their own, nobody another office', async () => {
    const see = (userId: string, officeId: string, of?: string) =>
      withTenant(app, { userId, officeId }, async (c) =>
        kinds((await signInEvents(c, of ? { userId: of } : {})).rows),
      );
    expect(await see(U.owner, office)).toEqual([
      [U.member, 'sign_in'],
      [U.owner, 'sign_in'],
    ]);
    expect(await see(U.member, office)).toEqual([[U.member, 'sign_in']]);
    expect(await see(U.member, office, U.owner)).toEqual([]);
    expect(await see(U.other, otherOffice, U.owner)).toEqual([]);
    // Naming an office one does not belong to changes nothing.
    expect(await see(U.other, office, U.owner)).toEqual([]);
    const own = await withUser(app, U.member, (c) => signInEvents(c));
    expect(own.rows[0]).toMatchObject({ kind: 'sign_in', ip: '192.0.2.7', user_id: U.member });
  });

  it('are written by the sign-in only and never changed', async () => {
    await expect(app.query('SELECT 1 FROM auth.event')).rejects.toThrow(/permission denied/);
    for (const sql of [
      'SELECT 1 FROM auth.event',
      'DELETE FROM auth.event',
      `UPDATE auth.event SET kind = 'sign_out'`,
    ]) {
      await expect(auth.query(sql)).rejects.toThrow(/permission denied/);
    }
    await expect(
      admin.query(`UPDATE auth.event SET kind = 'sign_out' WHERE user_id = $1`, [U.owner]),
    ).rejects.toThrow(/не се променят/);
  });

  it('pages', async () => {
    const first = await withTenant(app, { userId: U.owner, officeId: office }, (c) =>
      signInEvents(c, { limit: 1 }),
    );
    expect(first.rows).toHaveLength(1);
    const second = await withTenant(app, { userId: U.owner, officeId: office }, (c) =>
      signInEvents(c, { limit: 1, before: first.next! }),
    );
    expect(second.rows[0]!.user_id).toBe(U.owner);
    expect(second.next).toBeNull();
  });
});

describe('sessions', () => {
  it('no session lives longer than 24 hours, however often it is extended', async () => {
    const id = await session(U.owner);
    await auth.query(
      `UPDATE auth.session SET "createdAt" = now() - interval '20 hours', "expiresAt" = now() + interval '12 hours' WHERE id = $1`,
      [id],
    );
    const r = await auth.query<{ h: string }>(
      `SELECT round(extract(epoch FROM "expiresAt" - now()) / 3600)::text AS h FROM auth.session WHERE id = $1`,
      [id],
    );
    expect(r.rows[0]!.h).toBe('4');
  });

  it('the owner ends the sessions of a member; a member and another office cannot', async () => {
    await session(U.member);
    const end = (userId: string, officeId: string, whose: string) =>
      withTenant(app, { userId, officeId }, (c) =>
        c.query('SELECT app.end_member_sessions($1)', [whose]),
      );
    await expect(end(U.member, office, U.owner)).rejects.toThrow(/собственикът/);
    await expect(end(U.other, otherOffice, U.member)).rejects.toThrow(/собственикът/);
    expect(await sessions(U.member)).toBe(1);
    await end(U.owner, office, U.member);
    expect(await sessions(U.member)).toBe(0);
  });

  it('a removed member is signed out at once', async () => {
    await session(U.member);
    await withTenant(app, { userId: U.owner, officeId: office }, (c) =>
      c.query('DELETE FROM app.office_membership WHERE user_id = $1', [U.member]),
    );
    expect(await sessions(U.member)).toBe(0);
  });
});

it('attempts and the new phone belong to the sign-in alone', async () => {
  for (const t of ['attempt', 'pending_two_factor']) {
    await expect(app.query(`SELECT 1 FROM auth.${t}`)).rejects.toThrow(/permission denied/);
    await auth.query(`SELECT 1 FROM auth.${t}`);
  }
});
