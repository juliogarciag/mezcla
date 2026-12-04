/**
 * Bundles the code that runs in the browser (docs/decisions/0001). tools/build-browser.js runs it
 * for Wrangler; tools/browser-bundle.test.ts runs it to check what it writes.
 *
 * Every module directly inside a `public/` folder under app/ is an entry point, written to the
 * same path with `.js` for its extension: app/ui/public/entry.ts is served at
 * /assets/app/ui/public/entry.js. What entry points share (remix/component, for one) goes into
 * chunks they import, so a page runs one copy of it.
 */
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { build } from 'esbuild';

const ROOT_DIRECTORY = join(import.meta.dirname, '..');
const PUBLIC_MODULE = /^app\/(.+\/)?public\/[^/]+\.tsx?$/;
const TEST_MODULE = /\.test\.tsx?$/;
// The one module outside a `public/` folder that browser code may import: links are built from it.
const ROUTES_MODULE = 'app/routes.ts';

/** The URL a module in a `public/` folder is served at: its path, with `.js` for its extension. */
export function getPublicUrl(modulePath) {
  return `/assets/${modulePath.replace(/\.tsx?$/, '.js')}`;
}

/**
 * Writes the bundle under `options.outputDirectory` and returns the entry points it built, as
 * paths from the repository root.
 *
 * `options.isDevelopment` builds the development bundle: `isDevelopmentBuild` is true in the
 * code, source maps are written and nothing is minified. Otherwise it is the production bundle,
 * where the code under `if (isDevelopmentBuild)` is removed.
 *
 * It throws when the bundle would hold a module of the app that is not public: whatever a public
 * module imports is served to everyone.
 */
export async function buildBrowserBundle(options) {
  rmSync(options.outputDirectory, { recursive: true, force: true });
  const modulePaths = findPublicModules();
  const result = await build({
    absWorkingDir: ROOT_DIRECTORY,
    // Output path, without its extension, to source module.
    entryPoints: Object.fromEntries(
      modulePaths.map((modulePath) => [
        getPublicUrl(modulePath).replace(/^\//, '').replace(/\.js$/, ''),
        modulePath,
      ]),
    ),
    outdir: options.outputDirectory,
    chunkNames: 'assets/chunks/[name]-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: ['chrome109', 'firefox115', 'safari16'],
    jsx: 'automatic',
    jsxImportSource: 'remix/component',
    define: { isDevelopmentBuild: String(options.isDevelopment) },
    minify: !options.isDevelopment,
    sourcemap: options.isDevelopment,
    metafile: true,
    logLevel: 'warning',
  });
  const privatePaths = findPrivateModules(Object.keys(result.metafile.inputs));
  if (privatePaths.length > 0) {
    rmSync(options.outputDirectory, { recursive: true, force: true });
    throw new Error(
      `Browser code imports modules that are not public, which would serve them to everyone: ${privatePaths.join(', ')}. A module in a public/ folder imports only packages, public/ folders and ${ROUTES_MODULE}.`,
    );
  }
  return modulePaths;
}

function findPublicModules() {
  return readdirSync(join(ROOT_DIRECTORY, 'app'), { recursive: true })
    .map((path) => join('app', path))
    .filter(isPublicModule)
    .sort();
}

function isPublicModule(modulePath) {
  return PUBLIC_MODULE.test(modulePath) && !TEST_MODULE.test(modulePath);
}

/**
 * Of the modules esbuild put in the bundle (paths from the repository root), the ones of the app
 * that the browser must not be served.
 */
function findPrivateModules(bundledPaths) {
  return bundledPaths.filter((path) => {
    const isAppModule = !path.startsWith('node_modules/');
    const isPublic = /^app\/(.+\/)?public\//.test(path) || path === ROUTES_MODULE;
    return isAppModule && !isPublic;
  });
}

export const __testing__ = { findPrivateModules };
