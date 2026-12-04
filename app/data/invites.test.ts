import type { D1Database } from '@cloudflare/workers-types';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  consumeInvitePlaylist,
  consumeInviteReplacement,
  findInviteAccess,
  restoreInvitePlaylist,
  restoreInviteReplacement,
} from './invites.ts';
import { createTestDatabase, type TestDatabase } from '../../tools/test-database.ts';

describe('the quota of an invite', () => {
  let testDatabase: TestDatabase;
  let database: D1Database;

  beforeAll(async () => {
    testDatabase = await createTestDatabase();
    database = testDatabase.database;
  });

  afterAll(async () => {
    await testDatabase.stop();
  });

  beforeEach(async () => {
    await database.batch([
      database.prepare('delete from invite_usage'),
      database.prepare('delete from invites'),
    ]);
  });

  it('allows a playlist and says how many are left', async () => {
    const inviteId = await addInvite(database, 20);

    const result = await consumeInvitePlaylist(database, inviteId, NOON);

    expect(result).toEqual({ isAllowed: true, remainingToday: 19 });
    expect(await findInviteAccess(database, inviteId, NOON)).toMatchObject({ remainingToday: 19 });
  });

  it('allows exactly the daily quota when more requests than that arrive together', async () => {
    const inviteId = await addInvite(database, 20);

    const results = await Promise.all(
      Array.from({ length: 35 }, () => consumeInvitePlaylist(database, inviteId, NOON)),
    );

    expect(results.filter((result) => result.isAllowed)).toHaveLength(20);
    expect(results.filter((result) => !result.isAllowed)).toHaveLength(15);
    // Every allowed request was told a different number left: no two of them shared a count.
    const remainingCounts = results
      .filter((result) => result.isAllowed)
      .map((result) => result.remainingToday)
      .sort((first, second) => first - second);
    expect(remainingCounts).toEqual(Array.from({ length: 20 }, (_, index) => index));
    expect(await readUsage(database, inviteId)).toEqual([
      { usage_day: '2026-12-04', playlist_count: 20 },
    ]);
  });

  it('lets one of two requests pass at 19 of 20', async () => {
    const inviteId = await addInvite(database, 20);
    for (let count = 0; count < 19; count += 1) {
      await consumeInvitePlaylist(database, inviteId, NOON);
    }

    const results = await Promise.all([
      consumeInvitePlaylist(database, inviteId, NOON),
      consumeInvitePlaylist(database, inviteId, NOON),
    ]);

    expect(results.map((result) => result.isAllowed).sort()).toEqual([false, true]);
  });

  it('refuses the playlist after the last one, and writes nothing for it', async () => {
    const inviteId = await addInvite(database, 2);
    await consumeInvitePlaylist(database, inviteId, NOON);
    await consumeInvitePlaylist(database, inviteId, NOON);

    const result = await consumeInvitePlaylist(database, inviteId, NOON);

    expect(result).toEqual({ isAllowed: false, remainingToday: 0 });
    expect(await readUsage(database, inviteId)).toEqual([
      { usage_day: '2026-12-04', playlist_count: 2 },
    ]);
    expect(await findInviteAccess(database, inviteId, NOON)).toMatchObject({ remainingToday: 0 });
  });

  it('allows again on the next UTC day, from the first millisecond of it', async () => {
    const inviteId = await addInvite(database, 1);
    await consumeInvitePlaylist(database, inviteId, NOON);
    const lastMillisecond = Date.UTC(2026, 11, 4, 23, 59, 59, 999);
    const nextDay = Date.UTC(2026, 11, 5, 0, 0, 0, 0);

    const lateResult = await consumeInvitePlaylist(database, inviteId, lastMillisecond);
    const nextDayResult = await consumeInvitePlaylist(database, inviteId, nextDay);

    expect(lateResult.isAllowed).toBe(false);
    expect(nextDayResult).toEqual({ isAllowed: true, remainingToday: 0 });
    expect(await findInviteAccess(database, inviteId, nextDay + 1)).toMatchObject({
      remainingToday: 0,
    });
    expect(await readUsage(database, inviteId)).toEqual([
      { usage_day: '2026-12-04', playlist_count: 1 },
      { usage_day: '2026-12-05', playlist_count: 1 },
    ]);
  });

  it('counts each invite by itself', async () => {
    const firstInviteId = await addInvite(database, 1);
    const secondInviteId = await addInvite(database, 1);
    await consumeInvitePlaylist(database, firstInviteId, NOON);

    const result = await consumeInvitePlaylist(database, secondInviteId, NOON);

    expect(result.isAllowed).toBe(true);
  });

  it('refuses a revoked invite, with quota left or with a day already started', async () => {
    const freshInviteId = await addInvite(database, 20);
    const usedInviteId = await addInvite(database, 20);
    await consumeInvitePlaylist(database, usedInviteId, NOON);
    await database.prepare('update invites set revoked_at = ?').bind(NOON).run();

    const freshResult = await consumeInvitePlaylist(database, freshInviteId, NOON);
    const usedResult = await consumeInvitePlaylist(database, usedInviteId, NOON);

    expect(freshResult).toEqual({ isAllowed: false, remainingToday: 0 });
    expect(usedResult).toEqual({ isAllowed: false, remainingToday: 0 });
    expect(await readUsage(database, freshInviteId)).toEqual([]);
    expect(await readUsage(database, usedInviteId)).toEqual([
      { usage_day: '2026-12-04', playlist_count: 1 },
    ]);
    expect(await findInviteAccess(database, usedInviteId, NOON)).toBeNull();
  });

  it('refuses an invite that does not exist and one whose quota is zero', async () => {
    const zeroInviteId = await addInvite(database, 0);

    const unknownResult = await consumeInvitePlaylist(database, 999, NOON);
    const zeroResult = await consumeInvitePlaylist(database, zeroInviteId, NOON);

    expect(unknownResult).toEqual({ isAllowed: false, remainingToday: 0 });
    expect(zeroResult).toEqual({ isAllowed: false, remainingToday: 0 });
    expect(await findInviteAccess(database, 999, NOON)).toBeNull();
  });

  it('follows a quota that the owner lowered under what was already used', async () => {
    const inviteId = await addInvite(database, 5);
    await consumeInvitePlaylist(database, inviteId, NOON);
    await consumeInvitePlaylist(database, inviteId, NOON);
    await database.prepare('update invites set daily_quota = 1').run();

    const result = await consumeInvitePlaylist(database, inviteId, NOON);

    expect(result.isAllowed).toBe(false);
    expect(await findInviteAccess(database, inviteId, NOON)).toMatchObject({ remainingToday: 0 });
  });

  it('gives a playlist back on the day it was counted, and never under zero', async () => {
    const inviteId = await addInvite(database, 20);
    const beforeMidnight = Date.UTC(2026, 11, 4, 23, 59, 59, 999);
    await consumeInvitePlaylist(database, inviteId, beforeMidnight);
    await consumeInvitePlaylist(database, inviteId, beforeMidnight + 1);

    await restoreInvitePlaylist(database, inviteId, beforeMidnight);
    await restoreInvitePlaylist(database, inviteId, beforeMidnight);

    expect(await readUsage(database, inviteId)).toEqual([
      { usage_day: '2026-12-04', playlist_count: 0 },
      { usage_day: '2026-12-05', playlist_count: 1 },
    ]);
    expect(await findInviteAccess(database, inviteId, NOON)).toMatchObject({ remainingToday: 20 });
  });

  it('allows exactly 100 replacements a day when more than that arrive together', async () => {
    const inviteId = await addInvite(database, 20);

    const results = await Promise.all(
      Array.from({ length: 130 }, () => consumeInviteReplacement(database, inviteId, NOON)),
    );

    expect(results.filter((result) => result.isAllowed)).toHaveLength(100);
    expect(await readReplacementCounts(database, inviteId)).toEqual([100]);
    // Replacing uses up no playlist.
    expect(await findInviteAccess(database, inviteId, NOON)).toMatchObject({ remainingToday: 20 });
  });

  it('allows replacements again on the next UTC day, and after one is given back', async () => {
    const inviteId = await addInvite(database, 20);
    await consumeInviteReplacement(database, inviteId, NOON);
    await database.prepare('update invite_usage set replacement_count = 100').run();
    expect(await consumeInviteReplacement(database, inviteId, NOON)).toEqual({ isAllowed: false });

    const nextDayResult = await consumeInviteReplacement(database, inviteId, NOON + DAY);
    await restoreInviteReplacement(database, inviteId, NOON);
    const sameDayResult = await consumeInviteReplacement(database, inviteId, NOON);

    expect(nextDayResult).toEqual({ isAllowed: true });
    expect(sameDayResult).toEqual({ isAllowed: true });
    expect(await readReplacementCounts(database, inviteId)).toEqual([100, 1]);
  });

  it('refuses a replacement to a revoked invite and to one that does not exist', async () => {
    const inviteId = await addInvite(database, 20);
    await consumeInviteReplacement(database, inviteId, NOON);
    await database.prepare('update invites set revoked_at = ?').bind(NOON).run();

    const revokedResult = await consumeInviteReplacement(database, inviteId, NOON);
    const nextDayResult = await consumeInviteReplacement(database, inviteId, NOON + DAY);
    const missingResult = await consumeInviteReplacement(database, inviteId + 1000, NOON);

    expect(revokedResult).toEqual({ isAllowed: false });
    expect(nextDayResult).toEqual({ isAllowed: false });
    expect(missingResult).toEqual({ isAllowed: false });
    expect(await readReplacementCounts(database, inviteId)).toEqual([1]);
  });
});

// ---- Helpers ----

const NOON = Date.UTC(2026, 11, 4, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

let insertedInviteCount = 0;

async function addInvite(database: D1Database, dailyQuota: number): Promise<number> {
  insertedInviteCount += 1;
  const row = await database
    .prepare(
      `insert into invites (code_hash, label, daily_quota, created_at)
       values (?, 'A friend', ?, ?) returning id`,
    )
    .bind(`hash-${insertedInviteCount}`, dailyQuota, NOON)
    .first<{ id: number }>();
  if (row === null) {
    throw new Error('The invite was not inserted.');
  }
  return row.id;
}

async function readUsage(database: D1Database, inviteId: number): Promise<unknown[]> {
  const usage = await database
    .prepare(
      `select usage_day, playlist_count from invite_usage
       where invite_id = ? order by usage_day`,
    )
    .bind(inviteId)
    .all();
  return usage.results;
}

async function readReplacementCounts(database: D1Database, inviteId: number): Promise<unknown[]> {
  const usage = await database
    .prepare('select replacement_count from invite_usage where invite_id = ? order by usage_day')
    .bind(inviteId)
    .all<{ replacement_count: number }>();
  return usage.results.map((row) => row.replacement_count);
}
