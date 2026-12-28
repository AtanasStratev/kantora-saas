import { test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { registerOwner } from '../e2e/helpers';

/** The owner of the office that scripts/load-data.mjs then fills (ADR-0070). */
test('register', async ({ page }) => {
  const owner = await registerOwner(page, 'Кантора Товар');
  writeFileSync('test-results-prod/load-owner.json', JSON.stringify(owner));
});
