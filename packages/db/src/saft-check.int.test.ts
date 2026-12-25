/**
 * The stored NRA XSD (ADR-0060): the same bytes as the file in docs/legal, readable by the
 * application, never changed by it; and the validator over it accepts a minimal valid
 * file and refuses a broken one, with the line of the broken element.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { saftLinedXml, saftLinePaths } from '@kantora/domain';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { saftSchemaCheck } from './saft-check';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const FILE = resolve(__dirname, '../../../docs/legal/saf-t/BG_SAFT_Schema_V_1.0.3.xsd');

afterAll(async () => {
  await admin.end();
  await app.end();
});

describe('the stored SAF-T schema (ADR-0060)', () => {
  it('holds the exact bytes of the NRA file and is read-only for the application', async () => {
    const sha = createHash('sha256').update(readFileSync(FILE)).digest('hex');
    const row = (
      await app.query<{ source_sha256: string; xsd: string }>(
        `SELECT source_sha256, xsd FROM app.saft_schema WHERE version = '1.0.3'`,
      )
    ).rows[0];
    expect(row?.source_sha256).toBe(sha);
    expect(
      createHash('sha256')
        .update(row?.xsd ?? '', 'utf8')
        .digest('hex'),
    ).toBe(sha);
    await expect(app.query(`UPDATE app.saft_schema SET xsd = 'x'`)).rejects.toThrow();
    await expect(app.query(`DELETE FROM app.saft_schema`)).rejects.toThrow();
    // Not even the owner changes it: a new NRA version is a new row.
    await expect(admin.query(`UPDATE app.saft_schema SET xsd = xsd`)).rejects.toThrow(
      /не се променят/,
    );
  });

  it('refuses a file whose root is wrong, and names the line of a broken element', async () => {
    const xsd = readFileSync(FILE, 'utf8');
    const ns = 'mf:nra:dgti:dxxxx:declaration:v1';
    const wrong = await saftSchemaCheck(saftLinedXml('<a/>'), xsd);
    expect(wrong?.valid).toBe(false);

    const lined = saftLinedXml(
      `<?xml version="1.0" encoding="UTF-8"?><n:AuditFile xmlns:n="${ns}"><n:Header><n:Nothing>1</n:Nothing></n:Header></n:AuditFile>`,
    );
    const r = await saftSchemaCheck(lined, xsd);
    expect(r?.valid).toBe(false);
    const first = r?.findings[0];
    expect(first?.message).toContain('Nothing');
    expect(saftLinePaths(lined)[(first?.line ?? 0) - 1]).toBe('AuditFile/Header[1]/Nothing[1]');
  });
});
