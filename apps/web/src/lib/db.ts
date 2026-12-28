import 'server-only';
import { Pool } from 'pg';
import { env } from './env';
import { logError } from './server-log';

/** Business-data pool: role kantora_app (member of app_user, no BYPASSRLS). */
export const appPool = new Pool({ connectionString: env.APP_DATABASE_URL, max: 10 });
// Without a listener, a connection lost while idle would stop the whole process.
// The panel: a role that may run its functions and sees no table. Null: there is no panel here.
export const panelPool = env.PANEL_DATABASE_URL
  ? new Pool({ connectionString: env.PANEL_DATABASE_URL, max: 2 })
  : null;
panelPool?.on('error', (err) => logError('db.connection', err, { pool: 'panel', requestId: null }));
appPool.on('error', (err) => logError('db.connection', err, { pool: 'app', requestId: null }));
