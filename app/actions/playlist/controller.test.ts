import type { D1Database } from '@cloudflare/workers-types';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { hashInviteCode } from '../../data/invite-code.ts';
import { createAppRouter } from '../../router.ts';
import { createTestDatabase, type TestDatabase } from '../../../tools/test-database.ts';
import type { AppleMusicKey } from './developer-token.ts';

describe('the playlist routes', () => {
  let testDatabase: TestDatabase;
  let database: D1Database;
  let appleMusicKey: AppleMusicKey;
  let applePublicKey: CryptoKey;

  beforeAll(async () => {
    testDatabase = await createTestDatabase();
    database = testDatabase.database;
    const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    applePublicKey = keyPair.publicKey;
    appleMusicKey = {
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      privateKey: await buildPem(keyPair.privateKey),
    };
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

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('the developer token', () => {
    it('is signed with the MusicKit key, for this origin only, and for one hour', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOON });
      const router = createAppRouter({ database, sessionSecret: 'test-secret', appleMusicKey });

      const response = await router.fetch(`${ORIGIN}/playlist/developer-token`);

      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      // A visitor without an invite gets one too, and nothing is stored for it.
      expect(response.headers.get('Set-Cookie')).toBeNull();
      const body = (await response.json()) as { token: string; expiresAt: number };
      const parts = body.token.split('.');
      expect(parts).toHaveLength(3);
      const isSignatureValid = await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        applePublicKey,
        readBase64Url(parts[2] as string),
        new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
      );
      expect(isSignatureValid).toBe(true);
      expect(readTokenJson(parts[0] as string)).toEqual({
        alg: 'ES256',
        kid: 'KEY1234567',
        typ: 'JWT',
      });
      const issuedAt = NOON / 1000;
      expect(readTokenJson(parts[1] as string)).toEqual({
        iss: 'TEAM123456',
        iat: issuedAt,
        exp: issuedAt + 3600,
        origin: [ORIGIN],
      });
      // The token expires when the answer says it does.
      expect(body.expiresAt).toBe((issuedAt + 3600) * 1000);
    });

    it('is for the origin the request came to', async () => {
      const router = createAppRouter({ database, sessionSecret: 'test-secret', appleMusicKey });

      const response = await router.fetch('http://localhost:5208/playlist/developer-token');

      const body = (await response.json()) as { token: string };
      expect(readTokenJson(body.token.split('.')[1] as string)).toMatchObject({
        origin: ['http://localhost:5208'],
      });
    });

    it('reads a private key stored on one line, with its line breaks written out', async () => {
      const key = { ...appleMusicKey, privateKey: appleMusicKey.privateKey.replace(/\n/g, '\\n') };
      const router = createAppRouter({
        database,
        sessionSecret: 'test-secret',
        appleMusicKey: key,
      });

      const response = await router.fetch(`${ORIGIN}/playlist/developer-token`);

      expect(response.status).toBe(200);
    });

    it('answers "not configured" without a MusicKit key', async () => {
      const router = createAppRouter({ database, sessionSecret: 'test-secret' });

      const response = await router.fetch(`${ORIGIN}/playlist/developer-token`);

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: 'not_configured' } });
    });

    it('answers "not configured" with a private key that cannot sign, and logs why', async () => {
      const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const key = { ...appleMusicKey, privateKey: 'not a key' };
      const router = createAppRouter({
        database,
        sessionSecret: 'test-secret',
        appleMusicKey: key,
      });

      const response = await router.fetch(`${ORIGIN}/playlist/developer-token`);

      expect(response.status).toBe(503);
      const body = (await response.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('not_configured');
      expect(body.error.message).not.toContain('not a key');
      expect(logError).toHaveBeenCalled();
    });
  });

  describe('building a playlist on an invite', () => {
    it('asks Claude on the owner key and counts one playlist against the invite', async () => {
      const anthropic = createAnthropicStub([answerWith(PLAYLIST_ANSWER)]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);

      const response = await router.fetch(
        buildJsonRequest('/playlist/generate', cookie, {
          prompt: ' rainy day jazz ',
          songCount: 10,
        }),
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ playlist: PLAYLIST_ANSWER, remainingToday: 19 });
      expect(await readRemainingToday(router, cookie)).toBe(19);
      expect(anthropic.requests).toHaveLength(1);
      const request = anthropic.requests[0] as RecordedRequest;
      expect(request.url).toBe('https://api.anthropic.com/v1/messages');
      expect(request.headers.get('authorization')).toBe(`Bearer ${OWNER_KEY}`);
      expect(request.body).toMatchObject({
        model: 'claude-sonnet-5-5',
        max_tokens: 800,
        thinking: { type: 'between_tools' },
        output_config: { format: { type: 'json_schema' } },
      });
      const messages = request.body.messages as { content: string }[];
      expect(messages[0]?.content).toContain('exactly 10 specific');
      expect(messages[0]?.content).toContain('"rainy day jazz"');
    });

    it('gives the playlist back when Claude gives no answer', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const anthropic = createAnthropicStub([answerWithError(400), answerWithError(401)]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);

      const firstResponse = await router.fetch(
        buildJsonRequest('/playlist/generate', cookie, REQUEST),
      );
      const secondResponse = await router.fetch(
        buildJsonRequest('/playlist/generate', cookie, REQUEST),
      );

      expect(firstResponse.status).toBe(502);
      expect(secondResponse.status).toBe(502);
      const body = (await firstResponse.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('generation_failed');
      // Which way the owner's key failed is the owner's to know.
      expect(JSON.stringify(await secondResponse.json())).not.toMatch(/key|401/i);
      expect(anthropic.requests).toHaveLength(2);
      expect(await readRemainingToday(router, cookie)).toBe(20);
      expect(await readUsage(database)).toEqual([{ playlist_count: 0, replacement_count: 0 }]);
    });

    it('keeps the playlist counted when Claude answered with nothing usable', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const anthropic = createAnthropicStub([
        answerWith(PLAYLIST_ANSWER, 'refusal'),
        answerWith({ name: 'Empty', description: '', songs: [] }),
        answerWith(PLAYLIST_ANSWER, 'max_tokens'),
      ]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);
      const bodies: unknown[] = [];

      for (let count = 0; count < 3; count += 1) {
        const response = await router.fetch(
          buildJsonRequest('/playlist/generate', cookie, REQUEST),
        );
        expect(response.status).toBe(502);
        bodies.push(await response.json());
      }

      // Anthropic charged for each of these: an invite that got them free could ask for ever.
      expect(bodies).toMatchObject([
        { error: { code: 'generation_failed' }, remainingToday: 19 },
        { error: { code: 'generation_failed' }, remainingToday: 18 },
        { error: { code: 'generation_failed' }, remainingToday: 17 },
      ]);
      expect(await readRemainingToday(router, cookie)).toBe(17);
    });

    it('asks Anthropic once for a counted request, whatever the error', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const anthropic = createAnthropicStub([answerWithError(500), answerWithError(429)]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);

      await router.fetch(buildJsonRequest('/playlist/generate', cookie, REQUEST));
      const response = await router.fetch(buildJsonRequest('/playlist/generate', cookie, REQUEST));

      // No retry: two requests from the visitor, two to Anthropic. Neither cost anything.
      expect(anthropic.requests).toHaveLength(2);
      expect(await response.json()).not.toHaveProperty('remainingToday');
      expect(await readRemainingToday(router, cookie)).toBe(20);
    });

    it('refuses once the invite has built all its playlists for today, without asking Claude', async () => {
      const anthropic = createAnthropicStub([answerWith(PLAYLIST_ANSWER)]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 1);
      await router.fetch(buildJsonRequest('/playlist/generate', cookie, REQUEST));

      const response = await router.fetch(buildJsonRequest('/playlist/generate', cookie, REQUEST));

      expect(response.status).toBe(429);
      expect(await response.json()).toMatchObject({ error: { code: 'quota_used_up' } });
      expect(anthropic.requests).toHaveLength(1);
    });

    it('refuses a visitor without an invite, and one whose invite was revoked', async () => {
      const anthropic = createAnthropicStub([]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);

      const strangerResponse = await router.fetch(
        buildJsonRequest('/playlist/generate', null, REQUEST),
      );
      await database.prepare('update invites set revoked_at = ?').bind(Date.now()).run();
      const revokedResponse = await router.fetch(
        buildJsonRequest('/playlist/generate', cookie, REQUEST),
      );

      expect(strangerResponse.status).toBe(403);
      expect(await strangerResponse.json()).toMatchObject({ error: { code: 'no_invite' } });
      expect(strangerResponse.headers.get('Set-Cookie')).toBeNull();
      expect(revokedResponse.status).toBe(403);
      expect(anthropic.requests).toHaveLength(0);
      expect(await readUsage(database)).toEqual([]);
    });

    it('answers "not configured" without the owner key, and counts nothing', async () => {
      const router = createAppRouter({ database, sessionSecret: 'test-secret' });
      const cookie = await addRedeemedInvite(router, database, 20);

      const response = await router.fetch(buildJsonRequest('/playlist/generate', cookie, REQUEST));

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: 'not_configured' } });
      expect(await readUsage(database)).toEqual([]);
    });

    it.each([
      ['a prompt over 500 characters', { prompt: 'a'.repeat(501), songCount: 10 }],
      ['an empty prompt', { prompt: '   ', songCount: 10 }],
      ['a song count outside the list', { prompt: 'jazz', songCount: 20 }],
      ['a song count that is not a number', { prompt: 'jazz', songCount: '10' }],
      ['no song count', { prompt: 'jazz' }],
      ['a body that is not an object', 'jazz'],
    ])('refuses %s, without counting or asking Claude', async (_name, body) => {
      const anthropic = createAnthropicStub([]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);

      const response = await router.fetch(buildJsonRequest('/playlist/generate', cookie, body));

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'invalid_request' } });
      expect(anthropic.requests).toHaveLength(0);
      expect(await readUsage(database)).toEqual([]);
    });

    it('accepts a prompt of exactly 500 characters and every song count of the list', async () => {
      const counts = [10, 15, 25, 50, 75, 100];
      const anthropic = createAnthropicStub(counts.map(() => answerWith(PLAYLIST_ANSWER)));
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);

      for (const songCount of counts) {
        const response = await router.fetch(
          buildJsonRequest('/playlist/generate', cookie, { prompt: 'a'.repeat(500), songCount }),
        );
        expect(response.status).toBe(200);
      }

      expect(anthropic.requests.map((request) => request.body.max_tokens)).toEqual(
        counts.map((songCount) => 400 + 40 * songCount),
      );
    });

    it('refuses a body that is not JSON, and one too big to be a request', async () => {
      const anthropic = createAnthropicStub([]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);
      const notJson = buildJsonRequest('/playlist/generate', cookie, REQUEST, '{"prompt":');
      const tooBig = buildJsonRequest('/playlist/generate', cookie, {
        ...REQUEST,
        padding: 'a'.repeat(70_000),
      });

      const notJsonResponse = await router.fetch(notJson);
      const tooBigResponse = await router.fetch(tooBig);

      expect(notJsonResponse.status).toBe(400);
      expect(tooBigResponse.status).toBe(400);
      expect(anthropic.requests).toHaveLength(0);
    });

    it('cuts an answer down to the songs that were asked for', async () => {
      const songs = Array.from({ length: 14 }, (_, index) => ({
        artist: `Artist ${index}`,
        title: `Title ${index}`,
      }));
      const anthropic = createAnthropicStub([answerWith({ ...PLAYLIST_ANSWER, songs })]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);

      const response = await router.fetch(buildJsonRequest('/playlist/generate', cookie, REQUEST));

      const body = (await response.json()) as { playlist: { songs: unknown[] } };
      expect(body.playlist.songs).toEqual(songs.slice(0, 10));
    });

    it('refuses a request another site sent', async () => {
      const anthropic = createAnthropicStub([]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);
      const request = buildJsonRequest('/playlist/generate', cookie, REQUEST);
      request.headers.set('Sec-Fetch-Site', 'cross-site');

      const response = await router.fetch(request);

      expect(response.status).toBe(403);
      expect(anthropic.requests).toHaveLength(0);
      expect(await readUsage(database)).toEqual([]);
    });
  });

  describe('replacing a song on an invite', () => {
    it('asks Claude for one song and leaves the playlists of the invite alone', async () => {
      const anthropic = createAnthropicStub([answerWith({ song: REPLACEMENT_SONG })]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);

      const response = await router.fetch(
        buildJsonRequest('/playlist/replace-song', cookie, REPLACEMENT_REQUEST),
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ song: REPLACEMENT_SONG });
      expect(await readRemainingToday(router, cookie)).toBe(20);
      expect(await readUsage(database)).toEqual([{ playlist_count: 0, replacement_count: 1 }]);
      const request = anthropic.requests[0] as RecordedRequest;
      expect(request.body).toMatchObject({ model: 'claude-sonnet-5-5', max_tokens: 200 });
      const messages = request.body.messages as { content: string }[];
      expect(messages[0]?.content).toContain('They rejected this song: "Miles Davis - So What"');
      expect(messages[0]?.content).toContain('Bill Evans - Peace Piece');
    });

    it('refuses the 101st replacement of a day', async () => {
      const anthropic = createAnthropicStub([
        answerWith({ song: REPLACEMENT_SONG }),
        answerWith({ song: REPLACEMENT_SONG }),
      ]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);
      // The first replacement writes the day's row; the next 98 are written here.
      await router.fetch(buildJsonRequest('/playlist/replace-song', cookie, REPLACEMENT_REQUEST));
      await database.prepare('update invite_usage set replacement_count = 99').run();

      const hundredthResponse = await router.fetch(
        buildJsonRequest('/playlist/replace-song', cookie, REPLACEMENT_REQUEST),
      );
      const nextResponse = await router.fetch(
        buildJsonRequest('/playlist/replace-song', cookie, REPLACEMENT_REQUEST),
      );

      expect(hundredthResponse.status).toBe(200);
      expect(nextResponse.status).toBe(429);
      expect(await nextResponse.json()).toMatchObject({
        error: { code: 'replacement_limit_reached' },
      });
      expect(anthropic.requests).toHaveLength(2);
      expect(await readUsage(database)).toEqual([{ playlist_count: 0, replacement_count: 100 }]);
    });

    it('replaces for an invite that has built all its playlists for today', async () => {
      const anthropic = createAnthropicStub([
        answerWith(PLAYLIST_ANSWER),
        answerWith({ song: REPLACEMENT_SONG }),
      ]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 1);
      await router.fetch(buildJsonRequest('/playlist/generate', cookie, REQUEST));

      const response = await router.fetch(
        buildJsonRequest('/playlist/replace-song', cookie, REPLACEMENT_REQUEST),
      );

      expect(response.status).toBe(200);
      expect(await readUsage(database)).toEqual([{ playlist_count: 1, replacement_count: 1 }]);
    });

    it('gives the replacement back when Claude gives no answer', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const anthropic = createAnthropicStub([answerWithError(400)]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);

      const response = await router.fetch(
        buildJsonRequest('/playlist/replace-song', cookie, REPLACEMENT_REQUEST),
      );

      expect(response.status).toBe(502);
      expect(await readUsage(database)).toEqual([{ playlist_count: 0, replacement_count: 0 }]);
    });

    it('keeps the replacement counted when Claude declines', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const anthropic = createAnthropicStub([answerWith({ song: REPLACEMENT_SONG }, 'refusal')]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);

      const response = await router.fetch(
        buildJsonRequest('/playlist/replace-song', cookie, REPLACEMENT_REQUEST),
      );

      expect(response.status).toBe(502);
      expect(await readUsage(database)).toEqual([{ playlist_count: 0, replacement_count: 1 }]);
    });

    it.each([
      [
        'a list of 101 songs',
        {
          ...REPLACEMENT_REQUEST,
          currentSongs: Array.from({ length: 101 }, () => REPLACEMENT_SONG),
        },
      ],
      ['a list that is not one', { ...REPLACEMENT_REQUEST, currentSongs: 'So What' }],
      [
        'a song with a title over 200 characters',
        { ...REPLACEMENT_REQUEST, rejectedSong: { artist: 'Miles Davis', title: 'a'.repeat(201) } },
      ],
      [
        'a song without an artist',
        { ...REPLACEMENT_REQUEST, currentSongs: [{ title: 'So What' }] },
      ],
      ['a prompt over 500 characters', { ...REPLACEMENT_REQUEST, prompt: 'a'.repeat(501) }],
      ['no rejected song', { prompt: 'jazz', currentSongs: [] }],
    ])('refuses %s, without counting or asking Claude', async (_name, body) => {
      const anthropic = createAnthropicStub([]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);

      const response = await router.fetch(buildJsonRequest('/playlist/replace-song', cookie, body));

      expect(response.status).toBe(400);
      expect(anthropic.requests).toHaveLength(0);
      expect(await readUsage(database)).toEqual([]);
    });

    it('accepts a list of 100 songs', async () => {
      const anthropic = createAnthropicStub([answerWith({ song: REPLACEMENT_SONG })]);
      const router = createTestRouter(database, anthropic);
      const cookie = await addRedeemedInvite(router, database, 20);
      const currentSongs = Array.from({ length: 100 }, () => REPLACEMENT_SONG);

      const response = await router.fetch(
        buildJsonRequest('/playlist/replace-song', cookie, {
          ...REPLACEMENT_REQUEST,
          currentSongs,
        }),
      );

      expect(response.status).toBe(200);
    });

    it('refuses a visitor without an invite', async () => {
      const anthropic = createAnthropicStub([]);
      const router = createTestRouter(database, anthropic);

      const response = await router.fetch(
        buildJsonRequest('/playlist/replace-song', null, REPLACEMENT_REQUEST),
      );

      expect(response.status).toBe(403);
      expect(anthropic.requests).toHaveLength(0);
    });
  });
});

// ---- Helpers ----

const ORIGIN = 'https://mezcla.test';
const CODE = '0123456789abcdef0123456789abcdef';
const OWNER_KEY = 'test-owner-key';
const NOON = Date.UTC(2026, 11, 4, 12, 0, 0);

const REQUEST = { prompt: 'rainy day jazz', songCount: 10 };
const PLAYLIST_ANSWER = {
  name: 'Rainy Day Jazz',
  description: 'Slow jazz for a grey afternoon.',
  songs: [
    { artist: 'Miles Davis', title: 'Blue in Green' },
    { artist: 'Bill Evans', title: 'Peace Piece' },
  ],
};
const REPLACEMENT_SONG = { artist: 'Chet Baker', title: 'Almost Blue' };
const REPLACEMENT_REQUEST = {
  prompt: 'rainy day jazz',
  currentSongs: [
    { artist: 'Miles Davis', title: 'So What' },
    { artist: 'Bill Evans', title: 'Peace Piece' },
  ],
  rejectedSong: { artist: 'Miles Davis', title: 'So What' },
};

type AppRouter = ReturnType<typeof createAppRouter>;

interface RecordedRequest {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

interface AnthropicStub {
  fetch: typeof fetch;
  /** Every request the app sent to Anthropic, in order. */
  requests: RecordedRequest[];
}

/**
 * Stands where Anthropic's API is: it records what the app sends and answers with `responses`
 * in order. A request past the last of them fails the test.
 */
function createAnthropicStub(responses: (() => Response)[]): AnthropicStub {
  const requests: RecordedRequest[] = [];
  const pendingResponses = [...responses];
  return {
    requests,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      requests.push({
        url: request.url,
        headers: request.headers,
        body: (await request.json()) as Record<string, unknown>,
      });
      const buildResponse = pendingResponses.shift();
      if (buildResponse === undefined) {
        throw new Error('The app asked Anthropic more often than the test expected.');
      }
      return buildResponse();
    },
  };
}

/** Anthropic's answer to a request with structured outputs: the JSON, as the text of a message. */
function answerWith(answer: unknown, stopReason = 'end_turn'): () => Response {
  return () =>
    Response.json({
      id: 'msg_test',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content: [{ type: 'text', text: JSON.stringify(answer) }],
      stop_reason: stopReason,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 100 },
    });
}

/** An error from Anthropic with a status the SDK does not retry. */
function answerWithError(status: number): () => Response {
  return () =>
    Response.json(
      { type: 'error', error: { type: 'invalid_request_error', message: 'Refused by the test.' } },
      { status },
    );
}

function createTestRouter(database: D1Database, anthropic: AnthropicStub): AppRouter {
  return createAppRouter({
    database,
    sessionSecret: 'test-secret',
    anthropicApiKey: OWNER_KEY,
    fetchAnthropic: anthropic.fetch,
  });
}

/** Adds an invite and redeems it: the cookie of a session that holds it. */
async function addRedeemedInvite(
  router: AppRouter,
  database: D1Database,
  dailyQuota: number,
): Promise<string> {
  await database
    .prepare(
      `insert into invites (code_hash, label, daily_quota, created_at)
       values (?, 'A friend', ?, ?)`,
    )
    .bind(await hashInviteCode(CODE), dailyQuota, Date.now())
    .run();
  const response = await router.fetch(
    new Request(`${ORIGIN}/invite`, { method: 'POST', body: new URLSearchParams({ code: CODE }) }),
  );
  const cookie = response.headers.get('Set-Cookie')?.split(';')[0];
  if (cookie === undefined) {
    throw new Error('Redeeming the invite set no session cookie.');
  }
  return cookie;
}

/** The request the playlist builder sends. `text` replaces the body's JSON when it is given. */
function buildJsonRequest(
  path: string,
  cookie: string | null,
  body: unknown,
  text = JSON.stringify(body),
): Request {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (cookie !== null) {
    headers.set('Cookie', cookie);
  }
  return new Request(`${ORIGIN}${path}`, { method: 'POST', headers, body: text });
}

/** How many playlists the home page says the invite has left today. */
async function readRemainingToday(router: AppRouter, cookie: string): Promise<number | null> {
  const response = await router.fetch(new Request(`${ORIGIN}/`, { headers: { Cookie: cookie } }));
  const remainingToday = /<output data-invite-remaining="true">(\d+)<\/output>/.exec(
    await response.text(),
  )?.[1];
  return remainingToday === undefined ? null : Number(remainingToday);
}

async function readUsage(database: D1Database): Promise<unknown[]> {
  const usage = await database
    .prepare('select playlist_count, replacement_count from invite_usage order by usage_day')
    .all();
  return usage.results;
}

/** The PKCS#8 PEM of a private key: what the .p8 file Apple gives the owner holds. */
async function buildPem(privateKey: CryptoKey): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.exportKey('pkcs8', privateKey));
  const base64 = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
  const lines = base64.match(/.{1,64}/g) ?? [];
  return ['-----BEGIN PRIVATE KEY-----', ...lines, '-----END PRIVATE KEY-----'].join('\n');
}

function readBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

function readTokenJson(text: string): unknown {
  return JSON.parse(new TextDecoder().decode(readBase64Url(text)));
}
