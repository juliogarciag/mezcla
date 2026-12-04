import type { D1Database } from '@cloudflare/workers-types';

import { hashInviteCode } from './invite-code.ts';

/** An invite that gives access right now: it exists and is not revoked. */
export interface InviteAccess {
  inviteId: number;
  /** Who the owner made the invite for. */
  label: string;
  /** How many playlists the invite may build on one UTC day. */
  dailyQuota: number;
  /** How many of them are left today. */
  remainingToday: number;
}

/** What using one playlist of an invite's quota came to. */
export interface QuotaResult {
  /** False when today's quota is used up, or the invite is revoked or gone. */
  isAllowed: boolean;
  remainingToday: number;
}

/** The id of the invite a code redeems, or null when no invite that is not revoked has it. */
export async function findInviteIdByCode(
  database: D1Database,
  code: string,
): Promise<number | null> {
  const row = await database
    .prepare('select id from invites where code_hash = ? and revoked_at is null')
    .bind(await hashInviteCode(code))
    .first<{ id: number }>();
  return row?.id ?? null;
}

/**
 * The invite with what is left of its quota on the UTC day of `timestamp`, or null when it is
 * revoked or gone.
 */
export async function findInviteAccess(
  database: D1Database,
  inviteId: number,
  timestamp: number,
): Promise<InviteAccess | null> {
  const row = await database
    .prepare(
      `select invites.id, invites.label, invites.daily_quota,
              coalesce(invite_usage.playlist_count, 0) as playlist_count
       from invites
       left join invite_usage
         on invite_usage.invite_id = invites.id and invite_usage.usage_day = ?2
       where invites.id = ?1 and invites.revoked_at is null`,
    )
    .bind(inviteId, buildUsageDay(timestamp))
    .first<{ id: number; label: string; daily_quota: number; playlist_count: number }>();
  if (row === null) {
    return null;
  }
  return {
    inviteId: row.id,
    label: row.label,
    dailyQuota: row.daily_quota,
    remainingToday: Math.max(0, row.daily_quota - row.playlist_count),
  };
}

/**
 * Uses one playlist of the invite's quota for the UTC day of `timestamp`, when there is one left.
 * Call it before building a playlist on the owner's key, and build only when it allows.
 *
 * It is one statement, so the check and the count cannot come apart: of two requests that arrive
 * together at 19 of 20, one is allowed and the other refused. The `select` finds the invite only
 * while it is not revoked and has a quota; for that invite the statement adds the day's row at 1,
 * or raises its count while the count is under the quota. Nothing is written, and no row comes
 * back, when the quota is used up or the invite is revoked or gone.
 */
export async function consumeInvitePlaylist(
  database: D1Database,
  inviteId: number,
  timestamp: number,
): Promise<QuotaResult> {
  const row = await database
    .prepare(
      `insert into invite_usage (invite_id, usage_day, playlist_count)
       select id, ?2, 1 from invites
       where id = ?1 and revoked_at is null and daily_quota > 0
       on conflict (invite_id, usage_day) do update
         set playlist_count = playlist_count + 1
         where playlist_count < (select daily_quota from invites where id = invite_usage.invite_id)
       returning
         playlist_count,
         (select daily_quota from invites where id = invite_usage.invite_id) as daily_quota`,
    )
    .bind(inviteId, buildUsageDay(timestamp))
    .first<{ playlist_count: number; daily_quota: number }>();
  if (row === null) {
    return { isAllowed: false, remainingToday: 0 };
  }
  return { isAllowed: true, remainingToday: Math.max(0, row.daily_quota - row.playlist_count) };
}

/** The UTC day a quota is counted on, as `invite_usage.usage_day` holds it: YYYY-MM-DD. */
function buildUsageDay(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}
