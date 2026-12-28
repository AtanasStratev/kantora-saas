// Accounts for the panel (ADR-0072): the only way to add or remove one. The person first registers
// as everyone does, confirms the e-mail and turns on the codes, but creates no office.
//   node scripts/panel-operator.mjs add|remove|reset <e-mail>
//   node scripts/panel-operator.mjs list
// `reset`: lost phone; the codes and the password go, a new password comes by e-mail
// („Забравена парола“). Runs as the owner of the schema (DATABASE_URL).
import pg from 'pg';

if (!process.env.DATABASE_URL) process.loadEnvFile('.env');
const [action, email] = process.argv.slice(2);
if (!['add', 'remove', 'reset', 'list'].includes(action) || (action !== 'list' && !email)) {
  console.error('Usage: node scripts/panel-operator.mjs add|remove|reset <e-mail> | list');
  process.exit(2);
}
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  if (action === 'list') {
    const { rows } = await client.query(
      `SELECT u.email, p.added_at::date::text AS added
       FROM app.panel_operator p JOIN auth."user" u ON u.id = p.user_id ORDER BY 1`,
    );
    for (const r of rows) console.log(`${r.email}  ${r.added}`);
    console.log(`${rows.length} operator(s)`);
  } else {
    const { rows } = await client.query(
      `SELECT u.id, u."emailVerified" AND coalesce(u."twoFactorEnabled", false) AS ready,
              EXISTS (SELECT 1 FROM app.panel_operator p WHERE p.user_id = u.id) AS operator
       FROM auth."user" u WHERE lower(u.email) = lower($1)`,
      [email],
    );
    const user = rows[0];
    if (!user) throw new Error('There is no account with this e-mail.');
    if (action === 'add') {
      if (!user.ready) throw new Error('First confirm the e-mail and turn on the codes.');
      await client.query('INSERT INTO app.panel_operator (user_id) VALUES ($1)', [user.id]);
    } else if (!user.operator) {
      throw new Error('This account is not an operator.');
    } else if (action === 'remove') {
      await client.query('BEGIN');
      await client.query('DELETE FROM app.panel_operator WHERE user_id = $1', [user.id]);
      await client.query('DELETE FROM auth.session WHERE "userId" = $1', [user.id]);
      await client.query('COMMIT');
    } else {
      await client.query(`SELECT app.clear_two_factor($1, 'two_factor_reset_by_support')`, [
        user.id,
      ]);
    }
    console.log('Done.');
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end();
}
