import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { createSession, type Session, type SessionStorage } from 'remix/session';

/** How long a session lives after it was last written. The session cookie lasts as long. */
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

/**
 * Session storage in the `sessions` table: the cookie carries the row's id, the row carries the
 * data. A row past its `expires_at` is treated as missing.
 */
export function createDatabaseSessionStorage(database: D1Database): SessionStorage {
  async function readSession(cookie: string | null): Promise<Session> {
    const hasNoSessionId = cookie === null || cookie === '';
    if (hasNoSessionId) {
      return createSession();
    }
    const row = await database
      .prepare('select data from sessions where id = ? and expires_at > ?')
      .bind(cookie, Date.now())
      .first<{ data: string }>();
    if (row === null) {
      // An id the table does not know is never reused: the browser gets a fresh one.
      return createSession();
    }
    return createSession(cookie, JSON.parse(row.data) as Session['data']);
  }

  async function writeSession(session: Session): Promise<string | null> {
    const statements: D1PreparedStatement[] = [];
    if (session.deleteId !== undefined) {
      statements.push(buildDeleteStatement(database, session.deleteId));
    }

    if (session.destroyed) {
      await database.batch([...statements, buildDeleteStatement(database, session.id)]);
      return '';
    }
    if (session.dirty) {
      await database.batch([...statements, buildUpsertStatement(database, session)]);
      return session.id;
    }

    if (statements.length > 0) {
      await database.batch(statements);
    }
    return null;
  }

  return { read: readSession, save: writeSession };
}

function buildDeleteStatement(database: D1Database, sessionId: string): D1PreparedStatement {
  return database.prepare('delete from sessions where id = ?').bind(sessionId);
}

function buildUpsertStatement(database: D1Database, session: Session): D1PreparedStatement {
  const now = Date.now();
  const expiresAt = now + SESSION_MAX_AGE_SECONDS * 1000;
  return database
    .prepare(
      `insert into sessions (id, data, expires_at, created_at, updated_at)
       values (?, ?, ?, ?, ?)
       on conflict (id) do update set
         data = excluded.data,
         expires_at = excluded.expires_at,
         updated_at = excluded.updated_at`,
    )
    .bind(session.id, JSON.stringify(session.data), expiresAt, now, now);
}
