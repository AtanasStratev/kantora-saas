/** NRA SAF-T nomenclatures in the database (phase 8 step 2, ADR-0054). */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SAFT_NOMENCLATURE_KINDS } from '@kantora/domain';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { saftNomenclatureItems, saftNomenclatureSets, saftVersionOn } from './saft-nomenclature';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('SAF-T nomenclatures', () => {
  it('version 1.0.3 is in force from 01.11.2026 and not before', async () => {
    expect(await saftVersionOn(app, '2026-11-01')).toBe('1.0.3');
    expect(await saftVersionOn(app, '2027-06-30')).toBe('1.0.3');
    expect(await saftVersionOn(app, '2026-10-31')).toBeNull();
  });

  it('the set records the workbook it came from, and that file is the one in docs/legal', async () => {
    const [set] = (await saftNomenclatureSets(app)).filter((s) => s.version === '1.0.3');
    expect(set).toBeDefined();
    const file = readFileSync(resolve(__dirname, '../../..', set!.sourceFile));
    expect(createHash('sha256').update(file).digest('hex')).toBe(set!.sourceSha256);
    expect(set!.sourceSha256).toBe(
      'e5ca32b5757c3b609694f53e32d541e1fc634404161ed1c9c9e6e18d0fc3a2a8',
    );
  });

  it('the loaded rows hash to the recorded content hash and the counts add up', async () => {
    const [set] = (await saftNomenclatureSets(app)).filter((s) => s.version === '1.0.3');
    const r = await app.query<{ d: string }>(`SELECT app.saft_nomenclature_digest('1.0.3') AS d`);
    expect(r.rows[0]!.d).toBe(set!.contentSha256);
    expect(Object.values(set!.counts).reduce((a, b) => a + b, 0)).toBe(set!.itemCount);
    // Every kind the UI knows is loaded, and nothing else.
    expect(Object.keys(set!.counts).sort()).toEqual(
      SAFT_NOMENCLATURE_KINDS.map((k) => k.kind).sort(),
    );
    // Counts checked by hand against the sheets of the workbook.
    expect(set!.counts).toMatchObject({
      account: 360,
      invoice_type: 19,
      stock_movement: 20,
      asset_movement: 13,
      vat_tax_type: 3,
      inventory_type: 5,
      payment_method: 3,
      payment_mechanism: 9,
      region: 28,
    });
  });

  it('known codes read as in the workbook', async () => {
    const acc = await saftNomenclatureItems(app, '1.0.3', 'account', { search: '602' });
    // 602 itself is not a code: only its sub-codes 60201–60212 are.
    expect(acc.items.map((i) => i.code)).not.toContain('602');
    expect(acc.items.find((i) => i.code === '60201')?.name).toBe('Разходи за подизпълнители');
    expect(acc.total).toBe(12);

    const uom = await saftNomenclatureItems(app, '1.0.3', 'uom', { search: 'H87' });
    expect(uom.items[0]).toMatchObject({ code: 'H87', name: 'бройка', nameEn: 'piece' });

    const tax = await saftNomenclatureItems(app, '1.0.3', 'tax', { search: '100211' });
    expect(tax.items[0]?.attrs).toMatchObject({ taxType: '100', rate: '0.2' });
    // 915010 is printed above its type row in the workbook: the type comes from the code.
    const t915 = await saftNomenclatureItems(app, '1.0.3', 'tax', { search: '915010' });
    expect(t915.items[0]?.attrs?.taxType).toBe('915');

    const mech = await saftNomenclatureItems(app, '1.0.3', 'payment_mechanism', {
      search: '42',
    });
    expect(mech.items[0]).toMatchObject({ code: '42', attrs: { paymentMethod: '03' } });

    const inv = await saftNomenclatureItems(app, '1.0.3', 'invoice_type');
    expect(inv.items.slice(0, 3).map((i) => i.code)).toEqual(['01', '02', '03']);
  });

  it('search by name is case-insensitive and paging returns the total', async () => {
    const r = await saftNomenclatureItems(app, '1.0.3', 'cn8', { search: 'КОНЕ', limit: 2 });
    expect(r.items).toHaveLength(2);
    expect(r.total).toBeGreaterThan(2);
    const none = await saftNomenclatureItems(app, '1.0.3', 'region', { search: '%' });
    expect(none.total).toBe(0); // the wildcard is taken literally
  });

  it('the application cannot change the nomenclatures', async () => {
    await expect(
      app.query(`UPDATE app.saft_nomenclature SET name = 'x' WHERE kind = 'uom' AND code = 'H87'`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      app.query(
        `INSERT INTO app.saft_nomenclature (version, kind, code, name) VALUES ('1.0.3', 'uom', 'ZZZ', 'x')`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(app.query(`DELETE FROM app.saft_nomenclature_set`)).rejects.toThrow(
      /permission denied/,
    );
  });

  it('not even the owner role can edit loaded data: a new version is a new set', async () => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.system_actor', 'test', true)`);
      await expect(
        c.query(`UPDATE app.saft_nomenclature SET name = 'x' WHERE kind = 'uom' AND code = 'H87'`),
      ).rejects.toThrow(/не се променят/);
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.system_actor', 'test', true)`);
      await expect(
        c.query(`DELETE FROM app.saft_nomenclature WHERE kind = 'uom' AND code = 'H87'`),
      ).rejects.toThrow(/не се променят/);
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.system_actor', 'test', true)`);
      await expect(
        c.query(
          `INSERT INTO app.saft_nomenclature_set
             (version, valid_from, source_url, source_ref, source_file, source_sha256, item_count, content_sha256, verified_at)
           VALUES ('9.9', DATE '2027-01-01', 'https://nra.bg/x', 'r', 'docs/legal/saf-t/x',
                   repeat('a', 64), 1, repeat('b', 64), DATE '2027-01-01')`,
        ),
      ).rejects.toThrow(/saft_nomenclature_set_no_overlap/);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
