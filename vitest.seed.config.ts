import { defineConfig } from 'vitest/config';

// One-off data loaders that need the TypeScript packages (pnpm db:seed:payroll). Loads .env.
process.loadEnvFile?.('.env');

export default defineConfig({
  test: { include: ['packages/db/src/*.seed.ts'], fileParallelism: false },
});
