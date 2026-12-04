import type { D1Database } from '@cloudflare/workers-types';
import { createContextKey, type Middleware } from 'remix/router';

const databaseContext = createContextKey<D1Database>();

/** Puts the D1 database on the request context as `context.database`. */
export function loadDatabase(
  database: D1Database,
): Middleware<{ key: typeof databaseContext; value: D1Database; property: 'database' }> {
  return (context, next) => {
    context.set(databaseContext, database, { property: 'database' });
    return next();
  };
}
