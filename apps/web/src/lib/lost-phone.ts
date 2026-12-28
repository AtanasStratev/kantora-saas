import 'server-only';
import type { ResetPerson } from '@kantora/db';
import { auth } from './auth';
import { notifySecurityChange } from './auth-events';
import { logError } from './server-log';

/**
 * After the protection of someone was reset (ADR-0072): they are told, and get the link for a new
 * password, which is their only way back in. False: the link was not sent, they ask for it themselves
 * from „Забравена парола“.
 */
export async function inviteBack(person: ResetPerson, by: string): Promise<boolean> {
  await notifySecurityChange(
    person,
    `Двуфакторната защита на профила ви беше нулирана от ${by}. Излязохте от всички устройства и ` +
      'старата ви парола вече не важи. В отделен имейл получавате връзка за нова парола. След нея ' +
      'влизате и настройвате телефона си отново.',
  );
  try {
    await auth.api.requestPasswordReset({
      body: { email: person.email, redirectTo: '/reset-password' },
    });
    return true;
  } catch (err) {
    logError('mail.failed', err);
    return false;
  }
}
