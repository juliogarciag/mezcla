import type { D1Database } from '@cloudflare/workers-types';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  buildInviteLink,
  buildListInvitesSql,
  buildRevokeInviteSql,
  makeNewInvite,
} from './invite-commands.ts';
import { createTestDatabase, type TestDatabase } from './test-database.ts';
import { createAppRouter } from '../app/router.ts';

describe("the SQL of the owner's invite scripts", () => {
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
      database.prepare('delete from sessions'),
    ]);
  });

  it('creates an invite that the app redeems with the code the script printed', async () => {
    const invite = await makeNewInvite({ label: 'Ana', createdAt: NOW });
    await database.prepare(invite.sql).run();

    const response = await sendCode(database, invite.code);

    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/');
  });

  it('stores the hash of the code, never the code', async () => {
    const invite = await makeNewInvite({ label: 'Ana', createdAt: NOW });
    await database.prepare(invite.sql).run();

    const rows = await database.prepare('select * from invites').all();

    expect(invite.code).toMatch(/^[0-9a-f]{32}$/);
    expect(rows.results).toEqual([
      {
        id: expect.any(Number),
        code_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        label: 'Ana',
        daily_quota: 20,
        created_at: NOW,
        revoked_at: null,
      },
    ]);
    expect(JSON.stringify(rows.results)).not.toContain(invite.code);
    expect(invite.sql).not.toContain(invite.code);
  });

  it('makes a different code every time', async () => {
    const codes = await Promise.all(
      Array.from({ length: 50 }, async () => {
        const invite = await makeNewInvite({ label: 'Ana', createdAt: NOW });
        return invite.code;
      }),
    );

    expect(new Set(codes).size).toBe(50);
  });

  it('keeps a label that is written like SQL as text', async () => {
    const label = "O'Brien'); drop table invites; --";
    const invite = await makeNewInvite({ label, dailyQuota: 3, createdAt: NOW });

    await database.prepare(invite.sql).run();

    const rows = await database.prepare('select label, daily_quota from invites').all();
    expect(rows.results).toEqual([{ label, daily_quota: 3 }]);
  });

  it('refuses a label that is empty, too long or on several lines, and a quota that is no count', async () => {
    await expect(makeNewInvite({ label: '  ', createdAt: NOW })).rejects.toThrow(/label/);
    await expect(makeNewInvite({ label: 'a'.repeat(81), createdAt: NOW })).rejects.toThrow(/label/);
    await expect(makeNewInvite({ label: 'Ana\nBea', createdAt: NOW })).rejects.toThrow(/label/);
    await expect(
      makeNewInvite({ label: 'Ana', dailyQuota: Number.NaN, createdAt: NOW }),
    ).rejects.toThrow(/quota/);
    await expect(makeNewInvite({ label: 'Ana', dailyQuota: -1, createdAt: NOW })).rejects.toThrow(
      /quota/,
    );
    await expect(makeNewInvite({ label: 'Ana', dailyQuota: 1.5, createdAt: NOW })).rejects.toThrow(
      /quota/,
    );
  });

  it('revokes an invite once: the app then refuses its code', async () => {
    const invite = await makeNewInvite({ label: 'Ana', createdAt: NOW });
    const created = await database.prepare(invite.sql).first<{ id: number }>();
    const inviteId = created?.id ?? 0;

    const firstRevocation = await database.prepare(buildRevokeInviteSql(inviteId, NOW + 1)).all();
    const secondRevocation = await database.prepare(buildRevokeInviteSql(inviteId, NOW + 2)).all();

    expect(firstRevocation.results).toEqual([{ id: inviteId, label: 'Ana' }]);
    expect(secondRevocation.results).toEqual([]);
    const row = await database.prepare('select revoked_at from invites').first();
    expect(row).toEqual({ revoked_at: NOW + 1 });
    const response = await sendCode(database, invite.code);
    expect(response.status).toBe(400);
  });

  it('refuses to build a revocation for an id that is not a whole number', () => {
    expect(() => buildRevokeInviteSql(Number.NaN, NOW)).toThrow(/id/);
    expect(() => buildRevokeInviteSql(1.5, NOW)).toThrow(/id/);
    expect(() => buildRevokeInviteSql(-1, NOW)).toThrow(/id/);
  });

  it('lists every invite, newest first, with what it used today', async () => {
    const firstInvite = await makeNewInvite({ label: 'Ana', createdAt: NOW });
    const secondInvite = await makeNewInvite({ label: 'Bea', dailyQuota: 5, createdAt: NOW });
    const first = await database.prepare(firstInvite.sql).first<{ id: number }>();
    const second = await database.prepare(secondInvite.sql).first<{ id: number }>();
    await database.prepare(buildRevokeInviteSql(first?.id ?? 0, NOW)).run();
    await database
      .prepare(
        `insert into invite_usage (invite_id, usage_day, playlist_count)
         values (?1, strftime('%Y-%m-%d', 'now'), 4), (?1, '2020-01-01', 9)`,
      )
      .bind(second?.id)
      .run();

    const rows = await database.prepare(buildListInvitesSql()).all();

    expect(rows.results).toEqual([
      {
        id: second?.id,
        label: 'Bea',
        daily_quota: 5,
        used_today: 4,
        created_day: '2026-12-04',
        revoked_day: null,
      },
      {
        id: first?.id,
        label: 'Ana',
        daily_quota: 20,
        used_today: 0,
        created_day: '2026-12-04',
        revoked_day: '2026-12-04',
      },
    ]);
  });

  it('puts the code in the fragment of the link, which a browser never sends', () => {
    const link = buildInviteLink('http://localhost:5200/', 'abc');

    expect(link).toBe('http://localhost:5200/invite#abc');
    expect(new URL(link).pathname + new URL(link).search).toBe('/invite');
  });
});

// ---- Helpers ----

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);

function sendCode(database: D1Database, code: string): Promise<Response> {
  const router = createAppRouter({ database, sessionSecret: 'test-secret' });
  return router.fetch(
    new Request('https://mezcla.test/invite', {
      method: 'POST',
      body: new URLSearchParams({ code }),
    }),
  );
}
