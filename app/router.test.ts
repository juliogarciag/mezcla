import type { D1Database } from '@cloudflare/workers-types';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { hashInviteCode } from './data/invite-code.ts';
import { consumeInvitePlaylist } from './data/invites.ts';
import { createAppRouter } from './router.ts';
import { createTestDatabase, type TestDatabase } from '../tools/test-database.ts';

describe('the app router', () => {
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
      database.prepare('delete from sessions'),
      database.prepare('delete from invite_usage'),
      database.prepare('delete from invites'),
    ]);
  });

  describe('for a visitor without an invite', () => {
    it('shows the home page without an invite and stores no session', async () => {
      const router = createTestRouter(database);

      const response = await router.fetch(`${ORIGIN}/`);

      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain('data-access="invite"');
      expect(response.headers.get('Set-Cookie')).toBeNull();
      expect(await countSessions(database)).toBe(0);
    });

    it('shows the invite page and stores no session', async () => {
      const router = createTestRouter(database);

      const response = await router.fetch(`${ORIGIN}/invite`);

      expect(response.status).toBe(200);
      expect(await response.text()).toContain('<form method="post" action="/invite">');
      expect(response.headers.get('Set-Cookie')).toBeNull();
      expect(await countSessions(database)).toBe(0);
    });

    it('sends a content security policy with a nonce that changes on every page', async () => {
      const router = createTestRouter(database);

      const firstResponse = await router.fetch(`${ORIGIN}/`);
      const secondResponse = await router.fetch(`${ORIGIN}/`);

      const policy = firstResponse.headers.get('Content-Security-Policy') ?? '';
      expect(policy).toContain("default-src 'self'");
      expect(policy).toContain("frame-ancestors 'none'");
      // What a page may reach on another origin is listed host by host (docs/decisions/0003):
      // MusicKit's script, Apple's and Anthropic's APIs, Apple's artwork and song previews.
      const directives = policy.split('; ');
      expect(directives).toContainEqual(
        expect.stringMatching(
          /^script-src 'nonce-[A-Za-z0-9+/=]+' https:\/\/js-cdn\.music\.apple\.com$/,
        ),
      );
      expect(directives).toContainEqual(expect.stringMatching(/^style-src 'nonce-[^' ]+'$/));
      expect(directives).toContain(
        "connect-src 'self' https://api.music.apple.com https://api.anthropic.com",
      );
      expect(directives).toContain("img-src 'self' https://*.mzstatic.com");
      expect(directives).toContain('media-src https://audio-ssl.itunes.apple.com');
      expect(policy).not.toContain('frame-src');
      expect(policy).not.toContain('unsafe');
      expect(secondResponse.headers.get('Content-Security-Policy')).not.toBe(policy);
    });

    it('loads the browser entry module with the nonce of the page', async () => {
      const router = createTestRouter(database);

      const response = await router.fetch(`${ORIGIN}/`);

      const nonce = readNonce(response);
      expect(await response.text()).toContain(
        `<script type="module" src="/assets/app/ui/public/entry.js" nonce="${nonce}"></script>`,
      );
    });

    it('tells the browser which modules hydrate the home page, and with which props', async () => {
      const router = createTestRouter(database);

      const response = await router.fetch(`${ORIGIN}/`);

      expect(readClientEntries(await response.text())).toEqual([
        {
          moduleUrl: '/assets/app/actions/public/playlist-builder.js',
          exportName: 'PlaylistBuilder',
          props: { inviteRemainingToday: null },
        },
        {
          moduleUrl: '/assets/app/actions/public/own-key-panel.js',
          exportName: 'OwnKeyPanel',
          props: { isInviteActive: false },
        },
      ]);
    });

    it('tells the browser which module hydrates the redeem form', async () => {
      const router = createTestRouter(database);

      const response = await router.fetch(`${ORIGIN}/invite`);

      expect(readClientEntries(await response.text())).toEqual([
        {
          moduleUrl: '/assets/app/actions/invite/public/redeem-invite-form.js',
          exportName: 'RedeemInviteForm',
          props: { errorMessage: '', isInviteActive: false },
        },
      ]);
    });

    it('says both ways in on the page the server renders, with a link to the invite page', async () => {
      const router = createTestRouter(database);

      const response = await router.fetch(`${ORIGIN}/`);

      const html = await response.text();
      expect(html).toContain('<p data-access="none">');
      expect(html).toContain('<a href="/invite">redeem an invite</a>');
      expect(html).toContain('Anthropic API key');
    });

    it('answers 404 to a URL that is not a route', async () => {
      const router = createTestRouter(database);

      const response = await router.fetch(`${ORIGIN}/nothing-here`);

      expect(response.status).toBe(404);
    });
  });

  describe('redeeming an invite', () => {
    it('attaches the invite to a session: one row, a signed cookie, the invite on the home page', async () => {
      const router = createTestRouter(database);
      const inviteId = await addInvite(database, { code: CODE, label: 'Ana & <friends>' });

      const response = await router.fetch(buildRedeemRequest(CODE, null));

      expect(response.status).toBe(303);
      expect(response.headers.get('Location')).toBe('/');
      const setCookie = response.headers.get('Set-Cookie') ?? '';
      expect(setCookie).toMatch(/^mezcla_session=/);
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('Secure');
      expect(setCookie).toContain('SameSite=Lax');
      const cookie = readSessionCookie(response);
      const sessions = await database.prepare('select id, data, expires_at from sessions').all();
      expect(sessions.results).toEqual([
        { id: expect.any(String), data: expect.any(String), expires_at: expect.any(Number) },
      ]);
      expect(JSON.parse(sessions.results[0]?.data as string)).toMatchObject([{ inviteId }, {}]);
      expect(sessions.results[0]?.expires_at).toBeGreaterThan(Date.now());
      // The session holds the invite's id, never its code, and the cookie carries the row's id
      // signed, never the id alone.
      expect(sessions.results[0]?.data).not.toContain(CODE);
      expect(cookie).not.toBe(`mezcla_session=${sessions.results[0]?.id as string}`);
      const home = await readHomePage(router, cookie);
      expect(home.inviteLabel).toBe('Ana &amp; &lt;friends&gt;');
      expect(home.remainingToday).toBe(20);
      expect(home.clientEntries).toMatchObject([
        { exportName: 'PlaylistBuilder', props: { inviteRemainingToday: 20 } },
        { exportName: 'InviteRemaining', props: { remainingToday: 20 } },
        { exportName: 'OwnKeyPanel', props: { isInviteActive: true } },
      ]);
    });

    it('forgives spaces around the code and capital letters', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE });

      const response = await router.fetch(buildRedeemRequest(`  ${CODE.toUpperCase()}\n`, null));

      expect(response.status).toBe(303);
    });

    it('gives the session a new id and deletes the old row', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE });
      await addInvite(database, { code: OTHER_CODE, label: 'Bea' });
      const firstResponse = await router.fetch(buildRedeemRequest(CODE, null));
      const firstCookie = readSessionCookie(firstResponse);
      const firstSessionIds = await readSessionIds(database);

      const secondResponse = await router.fetch(buildRedeemRequest(OTHER_CODE, firstCookie));

      const secondCookie = readSessionCookie(secondResponse);
      expect(secondCookie).not.toBe(firstCookie);
      const secondSessionIds = await readSessionIds(database);
      expect(secondSessionIds).toHaveLength(1);
      expect(secondSessionIds).not.toEqual(firstSessionIds);
      expect((await readHomePage(router, secondCookie)).inviteLabel).toBe('Bea');
      // The cookie from before the second invite names a row that is gone.
      expect((await readHomePage(router, firstCookie)).inviteLabel).toBeNull();
    });

    it('refuses a wrong code with a message, and stores nothing', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE });

      const response = await router.fetch(buildRedeemRequest(OTHER_CODE, null));

      expect(response.status).toBe(400);
      const html = await response.text();
      expect(html).toContain('<p role="alert">That invite code is not valid.');
      expect(html).not.toContain(OTHER_CODE);
      expect(response.headers.get('Set-Cookie')).toBeNull();
      expect(await countSessions(database)).toBe(0);
    });

    it('refuses a body over the limits of the form without a server error', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE });
      const fields = new FormData();
      fields.set('code', CODE);
      fields.set('upload', new File(['not a code'], 'code.txt'));

      const longResponse = await router.fetch(buildRedeemRequest(CODE.repeat(200), null));
      const fileResponse = await router.fetch(
        new Request(`${ORIGIN}/invite`, { method: 'POST', body: fields }),
      );

      expect(longResponse.status).toBe(400);
      expect(fileResponse.status).toBe(400);
      expect(await countSessions(database)).toBe(0);
    });

    it('refuses a request with no code in its body, and never reads one from the URL', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE });
      const request = new Request(`${ORIGIN}/invite?code=${CODE}`, { method: 'POST' });

      const response = await router.fetch(request);

      expect(response.status).toBe(400);
      expect(await countSessions(database)).toBe(0);
    });

    it('leaves the invite a session already has when a wrong code is posted', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE, label: 'Ana' });
      const cookie = readSessionCookie(await router.fetch(buildRedeemRequest(CODE, null)));
      const sessionsBefore = await readSessions(database);

      const response = await router.fetch(buildRedeemRequest(OTHER_CODE, cookie));

      expect(response.status).toBe(400);
      expect(response.headers.get('Set-Cookie')).toBeNull();
      expect(await readSessions(database)).toEqual(sessionsBefore);
      expect((await readHomePage(router, cookie)).inviteLabel).toBe('Ana');
    });

    it('refuses the code of a revoked invite', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE, revokedAt: Date.now() });

      const response = await router.fetch(buildRedeemRequest(CODE, null));

      expect(response.status).toBe(400);
      expect(await countSessions(database)).toBe(0);
    });

    it('refuses a code posted from another site', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE });
      const request = buildRedeemRequest(CODE, null);
      request.headers.set('Sec-Fetch-Site', 'cross-site');

      const response = await router.fetch(request);

      expect(response.status).toBe(403);
      expect(response.headers.get('Set-Cookie')).toBeNull();
      expect(await countSessions(database)).toBe(0);
    });

    it('refuses a code whose Origin is another site, from a browser that sends no Sec-Fetch-Site', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE });
      const request = buildRedeemRequest(CODE, null);
      request.headers.set('Origin', 'https://attacker.test');

      const response = await router.fetch(request);

      expect(response.status).toBe(403);
      expect(await countSessions(database)).toBe(0);
    });
  });

  describe('with an invite on the session', () => {
    it('tells the invite page that a code would replace the invite, and which one', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE, label: 'Ana' });
      const cookie = readSessionCookie(await router.fetch(buildRedeemRequest(CODE, null)));

      const response = await router.fetch(buildRequest('/invite', cookie));

      const html = await response.text();
      expect(html).toContain('You are already using the invite for <strong>Ana</strong>');
      expect(readClientEntries(html)).toMatchObject([{ props: { isInviteActive: true } }]);
    });

    it('shows how many playlists are left today', async () => {
      const router = createTestRouter(database);
      const inviteId = await addInvite(database, { code: CODE, dailyQuota: 5 });
      const cookie = readSessionCookie(await router.fetch(buildRedeemRequest(CODE, null)));
      await consumeInvitePlaylist(database, inviteId, Date.now());
      await consumeInvitePlaylist(database, inviteId, Date.now());

      const home = await readHomePage(router, cookie);

      expect(home.remainingToday).toBe(3);
    });

    it('shows no invite from the request after it was revoked, and takes it off the session', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE, label: 'Ana' });
      const cookie = readSessionCookie(await router.fetch(buildRedeemRequest(CODE, null)));
      expect((await readHomePage(router, cookie)).inviteLabel).toBe('Ana');
      await database.prepare('update invites set revoked_at = ?').bind(Date.now()).run();

      const response = await router.fetch(buildRequest('/', cookie));

      const html = await response.text();
      expect(html).not.toContain('data-access="invite"');
      expect(readClientEntries(html)).toMatchObject([
        { exportName: 'PlaylistBuilder', props: { inviteRemainingToday: null } },
        { exportName: 'OwnKeyPanel', props: { isInviteActive: false } },
      ]);
      // The session held nothing else, so it is gone: no row, and the cookie is cleared.
      expect(await countSessions(database)).toBe(0);
      expect(response.headers.get('Set-Cookie')).toMatch(/^mezcla_session=;/);
      // Un-revoking by hand does not bring the invite back to a session that lost it.
      await database.prepare('update invites set revoked_at = null').run();
      expect((await readHomePage(router, cookie)).inviteLabel).toBeNull();
    });

    it('shows no invite once its row is gone', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE });
      const cookie = readSessionCookie(await router.fetch(buildRedeemRequest(CODE, null)));
      await database.prepare('delete from invites').run();

      const home = await readHomePage(router, cookie);

      expect(home.inviteLabel).toBeNull();
    });

    it('stops using the invite when asked, and keeps no session that holds nothing', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE });
      const cookie = readSessionCookie(await router.fetch(buildRedeemRequest(CODE, null)));

      const response = await router.fetch(buildRequest('/invite/leave', cookie, 'POST'));

      expect(response.status).toBe(303);
      expect(response.headers.get('Location')).toBe('/');
      expect(response.headers.get('Set-Cookie')).toMatch(/^mezcla_session=;/);
      expect(await countSessions(database)).toBe(0);
      // The cookie from before names a row that is gone.
      expect((await readHomePage(router, cookie)).inviteLabel).toBeNull();
      // The invite itself is untouched: its code can be redeemed again.
      expect((await router.fetch(buildRedeemRequest(CODE, null))).status).toBe(303);
    });

    it('stores nothing when a visitor without an invite asks to stop using one', async () => {
      const router = createTestRouter(database);

      const response = await router.fetch(buildRequest('/invite/leave', null, 'POST'));

      expect(response.status).toBe(303);
      expect(response.headers.get('Set-Cookie')).toBeNull();
      expect(await countSessions(database)).toBe(0);
    });

    it('refuses to stop using the invite when another site asks', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE, label: 'Ana' });
      const cookie = readSessionCookie(await router.fetch(buildRedeemRequest(CODE, null)));
      const request = buildRequest('/invite/leave', cookie, 'POST');
      request.headers.set('Sec-Fetch-Site', 'cross-site');

      const response = await router.fetch(request);

      expect(response.status).toBe(403);
      expect((await readHomePage(router, cookie)).inviteLabel).toBe('Ana');
    });

    it('refuses to stop using the invite when the Origin is another site', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE, label: 'Ana' });
      const cookie = readSessionCookie(await router.fetch(buildRedeemRequest(CODE, null)));
      const request = buildRequest('/invite/leave', cookie, 'POST');
      request.headers.set('Origin', 'https://attacker.test');

      const response = await router.fetch(request);

      expect(response.status).toBe(403);
      expect((await readHomePage(router, cookie)).inviteLabel).toBe('Ana');
    });

    it('treats a session past its expiry as a new visitor', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE });
      const cookie = readSessionCookie(await router.fetch(buildRedeemRequest(CODE, null)));
      await database
        .prepare('update sessions set expires_at = ?')
        .bind(Date.now() - 1)
        .run();

      const home = await readHomePage(router, cookie);

      expect(home.inviteLabel).toBeNull();
    });

    it('ignores a session cookie that was not signed with the secret', async () => {
      const router = createTestRouter(database);
      await addInvite(database, { code: CODE });
      const cookie = readSessionCookie(await router.fetch(buildRedeemRequest(CODE, null)));
      const otherRouter = createAppRouter({ database, sessionSecret: 'another-secret' });

      const home = await readHomePage(otherRouter, cookie);

      expect(home.inviteLabel).toBeNull();
    });

    it('ignores an invite id in the session that is not a number, even one SQLite would match', async () => {
      const router = createTestRouter(database);
      const inviteId = await addInvite(database, { code: CODE });
      const cookie = readSessionCookie(await router.fetch(buildRedeemRequest(CODE, null)));
      // SQLite compares the text '7' with the integer 7 as equal: only the check on what the
      // session holds keeps this id from finding the invite.
      await database
        .prepare('update sessions set data = ?')
        .bind(JSON.stringify([{ inviteId: String(inviteId) }, {}]))
        .run();

      const home = await readHomePage(router, cookie);

      expect(home.inviteLabel).toBeNull();
    });
  });
});

// ---- Helpers ----

const ORIGIN = 'https://mezcla.test';
const CODE = '0123456789abcdef0123456789abcdef';
const OTHER_CODE = 'fedcba9876543210fedcba9876543210';

type AppRouter = ReturnType<typeof createAppRouter>;

interface InviteFixture {
  code: string;
  label?: string;
  dailyQuota?: number;
  revokedAt?: number;
}

interface HomePageContent {
  /** The invite's label as the page's HTML has it, or null when the page shows no invite. */
  inviteLabel: string | null;
  remainingToday: number | null;
  clientEntries: unknown[];
}

function createTestRouter(database: D1Database): AppRouter {
  return createAppRouter({ database, sessionSecret: 'test-secret' });
}

async function addInvite(database: D1Database, invite: InviteFixture): Promise<number> {
  const row = await database
    .prepare(
      `insert into invites (code_hash, label, daily_quota, created_at, revoked_at)
       values (?, ?, ?, ?, ?) returning id`,
    )
    .bind(
      await hashInviteCode(invite.code),
      invite.label ?? 'A friend',
      invite.dailyQuota ?? 20,
      Date.now(),
      invite.revokedAt ?? null,
    )
    .first<{ id: number }>();
  if (row === null) {
    throw new Error('The invite was not inserted.');
  }
  return row.id;
}

async function readHomePage(router: AppRouter, cookie: string): Promise<HomePageContent> {
  const response = await router.fetch(buildRequest('/', cookie));
  const html = await response.text();
  const remainingToday = /<output data-invite-remaining="true">(\d+)<\/output>/.exec(html)?.[1];
  return {
    inviteLabel: /<strong data-invite-label="true">(.*?)<\/strong>/.exec(html)?.[1] ?? null,
    remainingToday: remainingToday === undefined ? null : Number(remainingToday),
    clientEntries: readClientEntries(html),
  };
}

/** The client entries a page asks the browser to hydrate, as `render()` writes them. */
function readClientEntries(html: string): unknown[] {
  const data = /<script type="application\/json" id="rmx-data">(.*?)<\/script>/.exec(html);
  return Object.values(JSON.parse(data?.[1] ?? '{}').h ?? {});
}

function readNonce(response: Response): string {
  const policy = response.headers.get('Content-Security-Policy') ?? '';
  const nonce = /script-src 'nonce-([^']+)'/.exec(policy)?.[1];
  if (nonce === undefined) {
    throw new Error('The response has no script nonce in its content security policy.');
  }
  return nonce;
}

function readSessionCookie(response: Response): string {
  const cookie = response.headers.get('Set-Cookie')?.split(';')[0];
  if (cookie === undefined) {
    throw new Error('The response set no session cookie.');
  }
  return cookie;
}

function buildRequest(path: string, cookie: string | null, method = 'GET'): Request {
  const headers = new Headers();
  if (cookie !== null) {
    headers.set('Cookie', cookie);
  }
  return new Request(`${ORIGIN}${path}`, { method, headers });
}

/** The request the redeem form sends: the code in the body, never in the URL. */
function buildRedeemRequest(code: string, cookie: string | null): Request {
  const headers = new Headers();
  if (cookie !== null) {
    headers.set('Cookie', cookie);
  }
  return new Request(`${ORIGIN}/invite`, {
    method: 'POST',
    headers,
    body: new URLSearchParams({ code }),
  });
}

async function countSessions(database: D1Database): Promise<number> {
  const row = await database
    .prepare('select count(*) as count from sessions')
    .first<{ count: number }>();
  return row?.count ?? 0;
}

async function readSessions(database: D1Database): Promise<Record<string, unknown>[]> {
  const sessions = await database.prepare('select id, data from sessions order by id').all();
  return sessions.results;
}

async function readSessionIds(database: D1Database): Promise<unknown[]> {
  const sessions = await readSessions(database);
  return sessions.map((session) => session.id);
}
