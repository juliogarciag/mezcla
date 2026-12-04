import type { Session } from 'remix/session';

const SESSION_INVITE_KEY = 'inviteId';

/**
 * The id of the invite this session redeemed, or null. It says what the session once redeemed,
 * not that the invite still gives access: only `context.access` answers that
 * (app/middleware/access.ts).
 */
export function readSessionInviteId(session: Session): number | null {
  const value: unknown = session.get(SESSION_INVITE_KEY);
  const isInviteId = typeof value === 'number' && Number.isInteger(value) && value > 0;
  if (!isInviteId) {
    return null;
  }
  return value as number;
}

/**
 * Attaches a redeemed invite to the session. The session gets a new id and its old row is
 * deleted, so a session id that someone planted in the browser beforehand gains nothing.
 */
export function writeSessionInviteId(session: Session, inviteId: number): void {
  session.regenerateId(true);
  session.set(SESSION_INVITE_KEY, inviteId);
}

/**
 * Takes the invite off the session. A session without one is left as it is. A session that then
 * holds nothing is destroyed, its row deleted and its cookie emptied: a visitor who stores
 * nothing has no row. One that
 * holds something else keeps it under a new id.
 */
export function clearSessionInviteId(session: Session): void {
  if (!session.has(SESSION_INVITE_KEY)) {
    return;
  }
  session.unset(SESSION_INVITE_KEY);
  if (session.size === 0) {
    session.destroy();
    return;
  }
  session.regenerateId(true);
}
