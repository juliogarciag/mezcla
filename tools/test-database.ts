import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { D1Database } from '@cloudflare/workers-types';
import { Miniflare } from 'miniflare';

/** A local D1 with every migration applied, for tests. It runs in Node, never in the Worker. */
export interface TestDatabase {
  database: D1Database;
  /** Stops the local D1. Call it when the test file is done. */
  stop: () => Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const miniflare = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['DB'],
  });
  const database = (await miniflare.getD1Database('DB')) as unknown as D1Database;
  await runMigrations(database);
  return { database, stop: () => miniflare.dispose() };
}

/**
 * Applies every file in `migrations/`, in order. It splits a file into statements at each `;`
 * and drops `--` lines, which is cruder than `wrangler d1 migrations apply`: a migration with a
 * trigger, or with `;` or `--` inside a string, needs this function taught first.
 */
async function runMigrations(database: D1Database): Promise<void> {
  const directory = join(import.meta.dirname, '../migrations');
  for (const file of readdirSync(directory).sort()) {
    const sql = readFileSync(join(directory, file), 'utf8').replace(/^--.*$/gm, '');
    const statements = sql
      .split(';')
      .map((statement) => statement.trim())
      .filter((statement) => statement !== '');
    await database.batch(statements.map((statement) => database.prepare(statement)));
  }
}
