'use server';
import { setHiddenColumns, withUser } from '@kantora/db';
import { z } from 'zod';
import { appPool } from '@/lib/db';
import { currentSession } from '@/lib/session';
import { LIST_IDS } from './defs';

const Input = z.object({
  list: z.enum(LIST_IDS),
  hidden: z.array(z.string().regex(/^[a-z]{1,20}$/)).max(20),
});

/** Remembers which columns of a list the person has hidden, on every computer. */
export async function saveHiddenColumns(list: string, hidden: string[]): Promise<boolean> {
  const input = Input.safeParse({ list, hidden });
  const session = await currentSession();
  if (!input.success || !session?.user.twoFactorEnabled) return false;
  await withUser(appPool, session.user.id, (c) =>
    setHiddenColumns(c, session.user.id, input.data.list, input.data.hidden),
  );
  return true;
}
