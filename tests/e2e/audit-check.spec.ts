import { expect, test } from '@playwright/test';
import pg from 'pg';
import { checkThemes } from './a11y';
import { OWNER_STATE, sharedOwner } from './owner';

test.use({ storageState: OWNER_STATE });

/** The owner sees the last check of the audit log, and a warning on Начало (ADR-0067). */
test('the nightly check of the audit log on screen, three themes', async ({ page, context }) => {
  test.setTimeout(180_000);
  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  try {
    const office = (
      await admin.query<{ id: string }>(
        `SELECT m.office_id AS id FROM app.office_membership m JOIN auth."user" u ON u.id = m.user_id
         WHERE u.email = $1`,
        [sharedOwner().email],
      )
    ).rows[0]?.id;
    await admin.query('SELECT app.check_audit_chain($1)', [office]);
    await page.goto('/audit');
    await expect(page.getByTestId('audit-check')).toContainText('нищо не е променяно');
    await checkThemes(page, context, { 'audit-check-ok': '/audit' });

    // A result as the check would write it; the log itself is not touched.
    await admin.query(
      `INSERT INTO app.audit_check (office_id, result, row_count, broken_id) VALUES ($1, 'changed', 41, 42)`,
      [office],
    );
    await page.goto('/');
    await expect(page.getByRole('alert').filter({ hasText: 'запис № 42' })).toBeVisible();
    await checkThemes(page, context, { 'audit-check-home': '/', 'audit-check-changed': '/audit' });
    await page.goto('/');
    await page.getByRole('link', { name: 'Към журнала' }).press('Enter');
    await expect(page).toHaveURL(/\/audit$/);
  } finally {
    await admin.query(
      'SELECT app.check_audit_chain(id) FROM app.office WHERE id IN (SELECT m.office_id FROM app.office_membership m JOIN auth."user" u ON u.id = m.user_id WHERE u.email = $1)',
      [sharedOwner().email],
    );
    await admin.end();
  }
});
