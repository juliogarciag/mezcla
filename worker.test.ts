import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, type TestDatabase } from './app/test-database.ts';
import worker from './worker.ts';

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

  it('answers 500 and says why in the log when SESSION_SECRET is not set', async () => {
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await worker.fetch(new Request('https://mezcla.test/'), {
      DB: testDatabase.database,
      SESSION_SECRET: '',
    });

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('Internal Server Error');
    expect(String(logError.mock.calls[0]?.[0])).toContain('SESSION_SECRET is not set');
  });

  it('serves the app from its bindings', async () => {
    const response = await worker.fetch(new Request('https://mezcla.test/'), {
      DB: testDatabase.database,
      SESSION_SECRET: 'test-secret',
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<h1>Mezcla</h1>');
  });
});
