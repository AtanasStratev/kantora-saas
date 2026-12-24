import type { SaftNomenclatureKind } from '@kantora/domain';
import type { Pool, PoolClient } from 'pg';

/** Reads of the NRA SAF-T nomenclatures (ADR-0054). Global data: no tenant filter. */
type Db = Pool | PoolClient;

export type SaftNomenclatureSet = {
  version: string;
  validFrom: string;
  validTo: string | null;
  sourceUrl: string;
  sourceRef: string;
  sourceFile: string;
  sourceSha256: string;
  itemCount: number;
  contentSha256: string;
  verifiedAt: string;
  counts: Record<string, number>;
};

export type SaftNomenclatureItem = {
  code: string;
  name: string;
  nameEn: string | null;
  groupName: string | null;
  attrs: Record<string, string> | null;
};

/** The version in force on a day, or null (then no SAF-T file can be generated). */
export async function saftVersionOn(db: Db, on: string): Promise<string | null> {
  const r = await db.query<{ v: string | null }>('SELECT app.saft_version_on($1::date) AS v', [on]);
  return r.rows[0]?.v ?? null;
}

/** All loaded versions, newest first, with the number of items of each kind. */
export async function saftNomenclatureSets(db: Db): Promise<SaftNomenclatureSet[]> {
  const r = await db.query<{
    version: string;
    valid_from: string;
    valid_to: string | null;
    source_url: string;
    source_ref: string;
    source_file: string;
    source_sha256: string;
    item_count: number;
    content_sha256: string;
    verified_at: string;
    counts: Record<string, number>;
  }>(
    `SELECT s.version, to_char(s.valid_from, 'YYYY-MM-DD') AS valid_from,
            to_char(s.valid_to, 'YYYY-MM-DD') AS valid_to, s.source_url, s.source_ref,
            s.source_file, s.source_sha256, s.item_count, s.content_sha256,
            to_char(s.verified_at, 'YYYY-MM-DD') AS verified_at,
            coalesce((SELECT jsonb_object_agg(kind, n)
                      FROM (SELECT kind, count(*)::int AS n FROM app.saft_nomenclature
                            WHERE version = s.version GROUP BY kind) k), '{}'::jsonb) AS counts
     FROM app.saft_nomenclature_set s
     ORDER BY s.valid_from DESC`,
  );
  return r.rows.map((x) => ({
    version: x.version,
    validFrom: x.valid_from,
    validTo: x.valid_to,
    sourceUrl: x.source_url,
    sourceRef: x.source_ref,
    sourceFile: x.source_file,
    sourceSha256: x.source_sha256,
    itemCount: x.item_count,
    contentSha256: x.content_sha256,
    verifiedAt: x.verified_at,
    counts: x.counts,
  }));
}

/**
 * Items of one kind, ordered by code. `search` matches the start of the code or any part of
 * the name (case-insensitive). Returns one page and the total that matched.
 */
export async function saftNomenclatureItems(
  db: Db,
  version: string,
  kind: SaftNomenclatureKind,
  opts: { search?: string; limit?: number; offset?: number } = {},
): Promise<{ total: number; items: SaftNomenclatureItem[] }> {
  const search = (opts.search ?? '').trim();
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const offset = Math.max(opts.offset ?? 0, 0);
  const like = search.replace(/[\\%_]/g, (m) => `\\${m}`);
  const r = await db.query<{
    total: number;
    code: string;
    name: string;
    name_en: string | null;
    group_name: string | null;
    attrs: Record<string, string> | null;
  }>(
    `SELECT count(*) OVER ()::int AS total, code, name, name_en, group_name, attrs
     FROM app.saft_nomenclature
     WHERE version = $1 AND kind = $2
       AND ($3 = '' OR code ILIKE $3 || '%' OR name ILIKE '%' || $3 || '%'
            OR coalesce(name_en, '') ILIKE '%' || $3 || '%')
     ORDER BY code COLLATE "C"
     LIMIT $4 OFFSET $5`,
    [version, kind, like, limit, offset],
  );
  return {
    total: r.rows[0]?.total ?? 0,
    items: r.rows.map((x) => ({
      code: x.code,
      name: x.name,
      nameEn: x.name_en,
      groupName: x.group_name,
      attrs: x.attrs,
    })),
  };
}
