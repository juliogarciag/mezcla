import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const APP_DIRECTORY = import.meta.dirname;
// The first argument of a `clientEntry(...)` call, as it is written in the source.
const CLIENT_ENTRY_ARGUMENT = /clientEntry\(\s*([^,]+),/g;

describe('client entries', () => {
  it('are found by this test', () => {
    expect(findClientEntries().map((entry) => entry.module)).toContain(
      'app/actions/public/click-counter.tsx',
    );
  });

  // Nothing else ties the id to the file: a wrong one renders on the server and never hydrates.
  it('have for an id the URL their module is served at, then the name of an export', () => {
    for (const entry of findClientEntries()) {
      const servedUrl = `/assets/${entry.module.replace(/\.tsx?$/, '.js')}`;
      expect(entry.idSource, entry.module).toMatch(/^'[^'#]+#[A-Z][A-Za-z0-9]*'$/);
      expect(entry.idSource.slice(1).split('#')[0], entry.module).toBe(servedUrl);
    }
  });

  it('are declared in a public folder, the only code the browser is served', () => {
    for (const entry of findClientEntries()) {
      expect(entry.module).toMatch(/\/public\/[^/]+\.tsx?$/);
    }
  });
});

// ---- Helpers ----

interface ClientEntry {
  /** The module that declares the entry, relative to the repository root. */
  module: string;
  /** The first argument of its `clientEntry(...)` call, as written: quotes included. */
  idSource: string;
}

function findClientEntries(): ClientEntry[] {
  const modules = (readdirSync(APP_DIRECTORY, { recursive: true }) as string[]).filter(
    (path) => /\.tsx?$/.test(path) && !/\.test\.ts$/.test(path),
  );
  return modules.flatMap((path) => {
    const source = readFileSync(join(APP_DIRECTORY, path), 'utf8');
    return [...source.matchAll(CLIENT_ENTRY_ARGUMENT)].map((match) => ({
      module: `app/${path}`,
      idSource: (match[1] ?? '').trim(),
    }));
  });
}
