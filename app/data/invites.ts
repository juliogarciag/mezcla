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

/** What using one replacement song of an invite's daily limit came to. */
export interface ReplacementResult {
  /** False when today's limit is reached, or the invite is revoked or gone. */
  isAllowed: boolean;
}

/**
 * How many replacement songs an invite may ask for on one UTC day. Replacing a song does not use
 * up a playlist, and each replacement is a request on the owner's key: this bounds them.
 */
const DAILY_REPLACEMENT_LIMIT = 100;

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

/**
 * Gives back the playlist that `consumeInvitePlaylist` used at `timestamp`, because it was not
 * built and cost the owner nothing: Anthropic answered with an error, or was not reached. Pass
 * the same `timestamp`, so a request that began before midnight UTC gives back to the day it
 * took from.
 */
export async function restoreInvitePlaylist(
  database: D1Database,
  inviteId: number,
  timestamp: number,
): Promise<void> {
  await database
    .prepare(
      `update invite_usage set playlist_count = playlist_count - 1
       where invite_id = ?1 and usage_day = ?2 and playlist_count > 0`,
    )
    .bind(inviteId, buildUsageDay(timestamp))
    .run();
}

/**
 * Uses one replacement song of the invite's limit for the UTC day of `timestamp`
 * (DAILY_REPLACEMENT_LIMIT), when there is one left. Call it before asking for a replacement on
 * the owner's key, and ask only when it allows.
 *
 * One statement, like `consumeInvitePlaylist`: it adds the day's row with one replacement and no
 * playlist, or raises the row's count while it is under the limit. Nothing is written, and no row
 * comes back, when the limit is reached or the invite is revoked or gone. An invite whose
 * playlists for the day are used up may still replace songs in the ones it built.
 */
export async function consumeInviteReplacement(
  database: D1Database,
  inviteId: number,
  timestamp: number,
): Promise<ReplacementResult> {
  const row = await database
    .prepare(
      `insert into invite_usage (invite_id, usage_day, playlist_count, replacement_count)
       select id, ?2, 0, 1 from invites
       where id = ?1 and revoked_at is null
       on conflict (invite_id, usage_day) do update
         set replacement_count = replacement_count + 1
         where replacement_count < ?3
       returning replacement_count`,
    )
    .bind(inviteId, buildUsageDay(timestamp), DAILY_REPLACEMENT_LIMIT)
    .first<{ replacement_count: number }>();
  return { isAllowed: row !== null };
}

/** Gives back the replacement that `consumeInviteReplacement` used at `timestamp`. */
export async function restoreInviteReplacement(
  database: D1Database,
  inviteId: number,
  timestamp: number,
): Promise<void> {
  await database
    .prepare(
      `update invite_usage set replacement_count = replacement_count - 1
       where invite_id = ?1 and usage_day = ?2 and replacement_count > 0`,
    )
    .bind(inviteId, buildUsageDay(timestamp))
    .run();
}

/** The UTC day a quota is counted on, as `invite_usage.usage_day` holds it: YYYY-MM-DD. */
function buildUsageDay(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}
