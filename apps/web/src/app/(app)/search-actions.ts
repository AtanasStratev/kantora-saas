'use server';
import { formatDate, matchScore } from '@kantora/domain';
import { withTenant } from '@kantora/db';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';

export type FoundRecord = { href: string; label: string; detail: string };
const EACH = 5;

/**
 * Accounts, counterparties and documents of the selected company for Ctrl+K (PROMPT.md 5.2).
 * Names are matched like everywhere else, in Cyrillic or Latin; a document by its number.
 */
export async function searchRecords(query: string): Promise<FoundRecord[]> {
  const q = z.string().trim().min(1).max(80).safeParse(query);
  // One letter fits half of the names; one digit is already the number of an entry.
  if (!q.success || /^\D$/.test(q.data)) return [];
  const scope = await companyScope('accounting.view');
  if ('error' in scope) return [];
  const digits = /^\d{1,20}$/.test(q.data) ? q.data : null;
  return withTenant(appPool, scope.tenant, async (c) => {
    const accounts = await c.query<{ id: string; code: string; name: string }>(
      'SELECT id, code, name FROM app.account ORDER BY code',
    );
    const parties = await c.query<{ id: string; name: string; eik: string | null }>(
      'SELECT id, name, eik FROM app.counterparty ORDER BY name',
    );
    const best = <T>(rows: T[], text: (r: T) => string) =>
      rows
        .map((r) => ({ r, s: matchScore(text(r), q.data) }))
        // Letters scattered through a name (20) are noise among thousands of names.
        .filter((x) => x.s >= 60)
        .sort((a, b) => b.s - a.s)
        .slice(0, EACH)
        .map((x) => x.r);
    const found: FoundRecord[] = [
      ...best(accounts.rows, (a) => `${a.code} ${a.name}`).map((a) => ({
        href: `/reports/account/${a.id}`,
        label: `${a.code} ${a.name}`,
        detail: 'сметка',
      })),
      ...best(parties.rows, (p) => `${p.name} ${p.eik ?? ''}`).map((p) => ({
        href: `/counterparties/${p.id}`,
        label: p.name,
        detail: 'контрагент',
      })),
    ];
    if (!digits) return found;
    // Leading zeros of a document number are not typed by hand.
    const docs = await c.query<{ entry_id: string; number: string; date: string; name: string }>(
      `SELECT d.entry_id, d.number, to_char(d.issue_date, 'YYYY-MM-DD') AS date,
              coalesce(p.name, 'отчет за продажбите') AS name
       FROM app.vat_document d LEFT JOIN app.counterparty p ON p.id = d.counterparty_id
       WHERE d.entry_id IS NOT NULL AND ltrim(d.number, '0') LIKE ltrim($1, '0') || '%'
         AND ltrim($1, '0') <> ''
       ORDER BY length(d.number), d.issue_date DESC LIMIT ${EACH}`,
      [digits],
    );
    const entries =
      digits.length > 9
        ? { rows: [] }
        : await c.query<{ id: string; date: string; description: string }>(
            `SELECT id, to_char(entry_date, 'YYYY-MM-DD') AS date, description
             FROM app.journal_entry WHERE status = 'posted' AND number = $1::integer
             ORDER BY entry_date DESC LIMIT ${EACH}`,
            [digits],
          );
    return [
      ...found,
      ...docs.rows.map((d) => ({
        href: `/journal/${d.entry_id}`,
        label: `Документ № ${d.number} от ${formatDate(d.date)}`,
        detail: d.name,
      })),
      ...entries.rows.map((e) => ({
        href: `/journal/${e.id}`,
        label: `Статия № ${digits} от ${formatDate(e.date)}`,
        detail: e.description,
      })),
    ];
  });
}
