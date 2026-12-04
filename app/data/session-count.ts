import type { Session } from 'remix/session';

const SESSION_COUNT_KEY = 'count';

/** How many times this session pressed the home page's session button. */
export function readSessionCount(session: Session): number {
  const value: unknown = session.get(SESSION_COUNT_KEY);
  const isCount = typeof value === 'number' && Number.isInteger(value);
  if (!isCount) {
    return 0;
  }
  return value as number;
}

export function incrementSessionCount(session: Session): void {
  session.set(SESSION_COUNT_KEY, readSessionCount(session) + 1);
}
