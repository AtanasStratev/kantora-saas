import type { PoolClient } from 'pg';

/**
 * History of the SAF-T files (phase 8 step 9, ADR-0061) and the lock state of a file's
 * period. A file of an open period can still change after it is given to the NRA, so the
 * screen warns before the download and the history keeps whether the period was locked.
 */

export type SaftLogKind = 'monthly' | 'annual' | 'ondemand';

export type SaftPeriodLock = {
  /** Every month of the file's period exists and is locked. */
  locked: boolean;
  /** Open months as "ММ.ГГГГ", in order; months with no accounting period are not listed. */
  open: string[];
};

const pad = (n: number) => String(n).padStart(2, '0');

export async function saftPeriodLock(
  c: PoolClient,
  from: string,
  to: string,
): Promise<SaftPeriodLock> {
  const rows = (
    await c.query<{ month: number; year: number; locked: boolean }>(
      `SELECT p.month, extract(year FROM p.start_date)::int AS year, p.locked_at IS NOT NULL AS locked
       FROM app.period p
       WHERE p.start_date <= $2::date AND p.end_date >= $1::date
       ORDER BY p.start_date`,
      [from, to],
    )
  ).rows;
  const open = rows.filter((r) => !r.locked).map((r) => `${pad(r.month)}.${r.year}`);
  return { locked: rows.length > 0 && open.length === 0, open };
}

export type SaftFileLogInput = {
  action: 'download' | 'check';
  kind: SaftLogKind;
  from: string;
  to: string;
  version: string;
  fileName: string;
  bytes: number;
  sha256: string;
  /** Findings of the check; omitted for a download. */
  findings?: number;
};

/**
 * One row of history; the lock state is read here, at the moment of the file. A check of
 * the same file by the same user within a minute (a reloaded page) is not written again;
 * every download is.
 */
export async function logSaftFile(c: PoolClient, row: SaftFileLogInput): Promise<void> {
  if (row.action === 'check') {
    const again = await c.query(
      `SELECT 1 FROM app.saft_file_log
       WHERE action = 'check' AND sha256 = $1 AND created_by = app.current_user_id()
         AND created_at > clock_timestamp() - interval '1 minute'`,
      [row.sha256],
    );
    if (again.rowCount) return;
  }
  const lock = await saftPeriodLock(c, row.from, row.to);
  await c.query(
    `INSERT INTO app.saft_file_log
       (office_id, company_id, action, kind, period_from, period_to, version, file_name,
        bytes, sha256, period_locked, findings, created_by)
     VALUES (app.current_office_id(), app.current_company_id(), $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, app.current_user_id())`,
    [
      row.action,
      row.kind,
      row.from,
      row.to,
      row.version,
      row.fileName,
      row.bytes,
      row.sha256,
      lock.locked,
      row.action === 'check' ? (row.findings ?? 0) : null,
    ],
  );
}

export type SaftFileLogRow = {
  id: string;
  action: 'download' | 'check';
  kind: SaftLogKind;
  from: string;
  to: string;
  version: string;
  fileName: string;
  bytes: number;
  sha256: string;
  periodLocked: boolean;
  findings: number | null;
  user: string;
  at: Date;
};

/** The latest files of the company, newest first. */
export async function saftFileHistory(c: PoolClient, limit = 50): Promise<SaftFileLogRow[]> {
  const r = await c.query<{
    id: string;
    action: 'download' | 'check';
    kind: SaftLogKind;
    period_from: string;
    period_to: string;
    version: string;
    file_name: string;
    bytes: string;
    sha256: string;
    period_locked: boolean;
    findings: number | null;
    full_name: string | null;
    created_at: Date;
  }>(
    `SELECT l.id, l.action, l.kind, l.period_from::text, l.period_to::text, l.version,
            l.file_name, l.bytes::text, l.sha256, l.period_locked, l.findings, nullif(u.full_name, '') AS full_name,
            l.created_at
     FROM app.saft_file_log l LEFT JOIN app.users u ON u.id = l.created_by
     ORDER BY l.created_at DESC, l.id
     LIMIT $1`,
    [limit],
  );
  return r.rows.map((x) => ({
    id: x.id,
    action: x.action,
    kind: x.kind,
    from: x.period_from,
    to: x.period_to,
    version: x.version,
    fileName: x.file_name,
    bytes: Number(x.bytes),
    sha256: x.sha256,
    periodLocked: x.period_locked,
    findings: x.findings,
    user: x.full_name ?? '—',
    at: x.created_at,
  }));
}
