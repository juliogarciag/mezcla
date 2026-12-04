import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, type TestDatabase } from './tools/test-database.ts';
import worker from './worker.ts';

// The Worker builds its router once, so the test that serves the app comes last.
describe('the Worker entry', () => {
  let testDatabase: TestDatabase;

  beforeAll(async () => {
    testDatabase = await createTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.stop();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['', 'too-short'])(
    'answers 500 and says why in the log when SESSION_SECRET is %j',
    async (secret) => {
      const logError = vi.spyOn(console, 'error').mockImplementation(() => {});

      const response = await worker.fetch(new Request('https://mezcla.test/'), {
        DB: testDatabase.database,
        SESSION_SECRET: secret,
      });

      expect(response.status).toBe(500);
      expect(await response.text()).toBe('Internal Server Error');
      expect(String(logError.mock.calls[0]?.[0])).toContain(
        'SESSION_SECRET is not set, or is shorter',
      );
    },
  );

  it('serves the app from its bindings', async () => {
    const response = await worker.fetch(
      new Request('https://mezcla.test/'),
      buildEmptySecretsEnv(),
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<h1>Mezcla</h1>');
  });

  it('answers "not configured" for the secrets .dev.vars.example leaves empty', async () => {
    // The same router as the test above: a secret set to nothing is a secret that is not there.
    const response = await worker.fetch(
      new Request('https://mezcla.test/playlist/developer-token'),
      buildEmptySecretsEnv(),
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'not_configured' } });
  });

  // ---- Helpers ----

  function buildEmptySecretsEnv() {
    return {
      DB: testDatabase.database,
      SESSION_SECRET: 'test-secret-of-at-least-32-characters',
      ANTHROPIC_API_KEY: '',
      APPLE_TEAM_ID: ' ',
      APPLE_KEY_ID: '',
      APPLE_MUSIC_PRIVATE_KEY: '',
    };
  }
});
