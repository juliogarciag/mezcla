import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { __testing__, buildBrowserBundle, getPublicUrl } from './browser-bundle.js';

describe('the browser bundle', () => {
  let outputDirectory: string;
  let productionDirectory: string;
  let developmentDirectory: string;

  beforeAll(async () => {
    outputDirectory = mkdtempSync(join(tmpdir(), 'mezcla-browser-bundle-'));
    productionDirectory = join(outputDirectory, 'production');
    developmentDirectory = join(outputDirectory, 'development');
    await buildBrowserBundle({ isDevelopment: false, outputDirectory: productionDirectory });
    await buildBrowserBundle({ isDevelopment: true, outputDirectory: developmentDirectory });
  });

  afterAll(() => {
    rmSync(outputDirectory, { recursive: true, force: true });
  });

  it('has the debug handle in development and not in production', () => {
    expect(readBundle(developmentDirectory)).toContain('__app');
    expect(readBundle(productionDirectory)).not.toContain('__app');
  });

  it('has source maps in development and not in production', () => {
    expect(findFiles(developmentDirectory).some((path) => path.endsWith('.map'))).toBe(true);
    expect(findFiles(productionDirectory).some((path) => path.endsWith('.map'))).toBe(false);
  });

  // The build throws on what this finds: a public module's imports are served to everyone.
  it('counts as private every module of the app outside public folders, but the route map', () => {
    const privatePaths = __testing__.findPrivateModules([
      'app/ui/public/entry.ts',
      'app/actions/invites/public/form.tsx',
      'app/routes.ts',
      'node_modules/.pnpm/remix@3.3.0/node_modules/remix/dist/component.js',
      'app/data/session-storage.ts',
      'app/actions/home-page.tsx',
      'app/actions/routes.ts',
      'app/publicity/thing.ts',
      'app/data/old_node_modules/thing.ts',
      'worker.ts',
    ]);

    expect(privatePaths).toEqual([
      'app/data/session-storage.ts',
      'app/actions/home-page.tsx',
      'app/actions/routes.ts',
      'app/publicity/thing.ts',
      'app/data/old_node_modules/thing.ts',
      'worker.ts',
    ]);
  });

  // A URL written by hand in the app (a client entry's id, the document's script) that the build
  // does not write renders on the server and never loads in the browser.
  it('holds a file for every /assets/ URL the app refers to', () => {
    const urls = findAssetUrls();
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(existsSync(join(productionDirectory, url)), url).toBe(true);
    }
  });

  it('serves a client entry at the URL in its id, under the export name in its id', () => {
    const clientEntries = findClientEntries();
    expect(clientEntries.length).toBeGreaterThan(0);
    for (const entry of clientEntries) {
      expect(entry.idSource, entry.modulePath).toMatch(/^'[^'#]+#[A-Z][A-Za-z0-9]*'$/);
      const [url, exportName] = entry.idSource.slice(1, -1).split('#');
      expect(url, entry.modulePath).toBe(getPublicUrl(entry.modulePath));
      expect(entry.source, entry.modulePath).toContain(`export const ${exportName} = clientEntry(`);
    }
  });
});

// ---- Helpers ----

const ROOT_DIRECTORY = join(import.meta.dirname, '..');
const ASSET_URL = /\/assets\/app\/[A-Za-z0-9_./-]+\.js/g;
// The first argument of a `clientEntry(...)` call that is exported, as written in the source.
const CLIENT_ENTRY_ARGUMENT = /= clientEntry\(\s*([^,]+),/g;

interface ClientEntry {
  /** The module that declares the entry, from the repository root. */
  modulePath: string;
  /** The first argument of its `clientEntry(...)` call, as written: quotes included. */
  idSource: string;
  /** The text of the module. */
  source: string;
}

interface AppModule {
  modulePath: string;
  source: string;
}

/** Every module of the app that is not a test, with its text. */
function readAppModules(): AppModule[] {
  const paths = readdirSync(join(ROOT_DIRECTORY, 'app'), { recursive: true }) as string[];
  return paths
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.ts$/.test(path))
    .map((path) => ({
      modulePath: `app/${path}`,
      source: readFileSync(join(ROOT_DIRECTORY, 'app', path), 'utf8'),
    }));
}

function findAssetUrls(): string[] {
  return readAppModules().flatMap((module) => module.source.match(ASSET_URL) ?? []);
}

function findClientEntries(): ClientEntry[] {
  return readAppModules().flatMap((module) =>
    [...module.source.matchAll(CLIENT_ENTRY_ARGUMENT)].map((match) => ({
      modulePath: module.modulePath,
      idSource: (match[1] ?? '').trim(),
      source: module.source,
    })),
  );
}

function findFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true }) as string[];
}

/** The text of every JavaScript file of a bundle. */
function readBundle(directory: string): string {
  return findFiles(directory)
    .filter((path) => path.endsWith('.js'))
    .map((path) => readFileSync(join(directory, path), 'utf8'))
    .join('\n');
}
