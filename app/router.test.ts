import type { D1Database } from '@cloudflare/workers-types';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
    await database.prepare('delete from sessions').run();
  });

  it('shows the home page to a visitor and stores no session for them', async () => {
    const router = createTestRouter(database);

    const response = await router.fetch(`${ORIGIN}/`);

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<output data-session-count="true">0</output>');
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(await countSessions(database)).toBe(0);
  });

  it('sends a content security policy with a nonce that changes on every page', async () => {
    const router = createTestRouter(database);

    const firstResponse = await router.fetch(`${ORIGIN}/`);
    const secondResponse = await router.fetch(`${ORIGIN}/`);

    const policy = firstResponse.headers.get('Content-Security-Policy') ?? '';
    expect(policy).toMatch(/script-src 'nonce-[A-Za-z0-9+/=]+'(;|$)/);
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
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

  it('tells the browser which module hydrates the click counter, and with which props', async () => {
    const router = createTestRouter(database);

    const response = await router.fetch(`${ORIGIN}/`);

    const html = await response.text();
    const clientEntryData = /<script type="application\/json" id="rmx-data">(.*?)<\/script>/.exec(
      html,
    );
    const clientEntries = Object.values(JSON.parse(clientEntryData?.[1] ?? '{}').h ?? {});
    expect(clientEntries).toEqual([
      {
        moduleUrl: '/assets/app/actions/public/click-counter.js',
        exportName: 'ClickCounter',
        props: { initialCount: 0 },
      },
    ]);
  });

  it('counts in the session: one row, a signed cookie, the count on the next page', async () => {
    const router = createTestRouter(database);

    const firstResponse = await router.fetch(buildRequest('/session-count', null, 'POST'));

    expect(firstResponse.status).toBe(302);
    expect(firstResponse.headers.get('Location')).toBe('/');
    const setCookie = firstResponse.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toMatch(/^mezcla_session=/);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    const cookie = readSessionCookie(firstResponse);

    await router.fetch(buildRequest('/session-count', cookie, 'POST'));

    const sessions = await database.prepare('select id, data, expires_at from sessions').all();
    expect(sessions.results).toEqual([
      { id: expect.any(String), data: expect.any(String), expires_at: expect.any(Number) },
    ]);
    expect(JSON.parse(sessions.results[0]?.data as string)).toMatchObject([{ count: 2 }, {}]);
    expect(sessions.results[0]?.expires_at).toBeGreaterThan(Date.now());
    // The cookie carries the row's id signed, never the id alone.
    expect(cookie).not.toBe(`mezcla_session=${sessions.results[0]?.id as string}`);
    const homeResponse = await router.fetch(buildRequest('/', cookie));
    expect(await homeResponse.text()).toContain('<output data-session-count="true">2</output>');
  });

  it('refuses a POST that another site sent', async () => {
    const router = createTestRouter(database);
    const request = buildRequest('/session-count', null, 'POST');
    request.headers.set('Sec-Fetch-Site', 'cross-site');

    const response = await router.fetch(request);

    expect(response.status).toBe(403);
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(await countSessions(database)).toBe(0);
  });

  it('refuses a POST whose Origin is another site, from a browser that sends no Sec-Fetch-Site', async () => {
    const router = createTestRouter(database);
    const request = buildRequest('/session-count', null, 'POST');
    request.headers.set('Origin', 'https://attacker.test');

    const response = await router.fetch(request);

    expect(response.status).toBe(403);
    expect(await countSessions(database)).toBe(0);
  });

  it('treats a session past its expiry as a new visitor', async () => {
    const router = createTestRouter(database);
    const firstResponse = await router.fetch(buildRequest('/session-count', null, 'POST'));
    const cookie = readSessionCookie(firstResponse);
    await database
      .prepare('update sessions set expires_at = ?')
      .bind(Date.now() - 1)
      .run();

    const homeResponse = await router.fetch(buildRequest('/', cookie));

    expect(await homeResponse.text()).toContain('<output data-session-count="true">0</output>');
  });

  it('ignores a session cookie that was not signed with the secret', async () => {
    const router = createTestRouter(database);
    const firstResponse = await router.fetch(buildRequest('/session-count', null, 'POST'));
    const cookie = readSessionCookie(firstResponse);
    const otherRouter = createAppRouter({ database, sessionSecret: 'another-secret' });

    const homeResponse = await otherRouter.fetch(buildRequest('/', cookie));

    expect(await homeResponse.text()).toContain('<output data-session-count="true">0</output>');
  });

  it('answers 404 to a URL that is not a route', async () => {
    const router = createTestRouter(database);

    const response = await router.fetch(`${ORIGIN}/nothing-here`);

    expect(response.status).toBe(404);
  });
});

// ---- Helpers ----

const ORIGIN = 'https://mezcla.test';

type AppRouter = ReturnType<typeof createAppRouter>;

function createTestRouter(database: D1Database): AppRouter {
  return createAppRouter({ database, sessionSecret: 'test-secret' });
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

async function countSessions(database: D1Database): Promise<number> {
  const row = await database
    .prepare('select count(*) as count from sessions')
    .first<{ count: number }>();
  return row?.count ?? 0;
}
