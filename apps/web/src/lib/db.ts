import 'server-only';
import { Pool } from 'pg';
import { env } from './env';
import { logError } from './server-log';

/** Business-data pool: role kantora_app (member of app_user, no BYPASSRLS). */
export const appPool = new Pool({ connectionString: env.APP_DATABASE_URL, max: 10 });
// Without a listener, a connection lost while idle would stop the whole process.
appPool.on('error', (err) => logError('db.connection', err, { pool: 'app', requestId: null }));
