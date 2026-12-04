import type { D1Database } from '@cloudflare/workers-types';
import { createContextKey, type Middleware } from 'remix/router';
import { Session } from 'remix/session';

import { findInviteAccess, type InviteAccess } from '../data/invites.ts';
import { clearSessionInviteId, readSessionInviteId } from '../data/session-invite.ts';

/**
 * What the server may do for this request on the owner's Anthropic key. A visitor's own key lives
 * in their browser only and the server never sees it, so here there are two states, not three.
 */
export type Access = { kind: 'none' } | { kind: 'invite'; invite: InviteAccess };

const accessContext = createContextKey<Access>();

/**
 * Puts `context.access` on the request context. The session only remembers which invite it
 * redeemed; whether that invite still gives access is asked of the database on every request, so
 * revoking an invite takes effect on the next one. A session whose invite is revoked or gone
 * loses it. A visitor without an invite costs no query.
 *
 * It runs after `session()`, whose session it reads.
 */
export function loadAccess(
  database: D1Database,
): Middleware<{ key: typeof accessContext; value: Access; property: 'access' }> {
  return async (context, next) => {
    const session = context.get(Session);
    if (session === undefined) {
      throw new Error('loadAccess() needs the session: put it after session() in the router.');
    }
    const access = await readAccess(database, session);
    context.set(accessContext, access, { property: 'access' });
    return next();
  };
}

async function readAccess(database: D1Database, session: Session): Promise<Access> {
  const inviteId = readSessionInviteId(session);
  if (inviteId === null) {
    return { kind: 'none' };
  }
  const invite = await findInviteAccess(database, inviteId, Date.now());
  if (invite === null) {
    clearSessionInviteId(session);
    return { kind: 'none' };
  }
  return { kind: 'invite', invite };
}
