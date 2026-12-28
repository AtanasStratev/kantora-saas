import 'server-only';
import { panel } from '@kantora/db';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { panelPool } from './db';
import { requireSession } from './session';

/**
 * The panel for subscriptions (ADR-0072). It exists only in a process with PANEL_DATABASE_URL and
 * only for the accounts in app.panel_operator; for anyone else there is no such page. The database
 * asks again in every function.
 */
export const requirePanel = cache(async () => {
  if (!panelPool) notFound();
  const { user } = await requireSession();
  const p = panel(panelPool, user.id);
  if (!(await p.isOperator())) notFound();
  return { user: { id: user.id, name: user.name }, panel: p };
});

export async function isPanelOperator(userId: string): Promise<boolean> {
  return panelPool !== null && (await panel(panelPool, userId).isOperator());
}
