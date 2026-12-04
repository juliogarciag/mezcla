/**
 * Bundles the code that runs in the browser into dist/browser/assets/, which Cloudflare serves as
 * static files (wrangler.jsonc, `assets`). Wrangler runs it as its build command.
 *
 * Every module directly inside a `public/` folder under app/ is an entry point, written to the
 * same path with `.js` for its extension: app/ui/public/entry.ts is served at
 * /assets/app/ui/public/entry.js. What entry points share (remix/component, for one) goes into
 * chunks they import, so a page runs one copy of it.
 *
 * `MEZCLA_BUILD=development` (set by `pnpm dev`) builds the development bundle: a `*.dev.ts`
 * module takes the place of the module it is named after, source maps are written and nothing is
 * minified. Anything else builds the production bundle, which `*.dev.ts` modules are not part of.
 */
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { build } from 'esbuild';

const ROOT_DIRECTORY = join(import.meta.dirname, '..');
const OUTPUT_DIRECTORY = join(ROOT_DIRECTORY, 'dist/browser');
const PUBLIC_MODULE = /(^|\/)public\/[^/]+\.tsx?$/;
const TEST_MODULE = /\.test\.tsx?$/;
const DEV_MODULE = /\.dev\.ts$/;

const isDevelopment = process.env.MEZCLA_BUILD === 'development';

rmSync(OUTPUT_DIRECTORY, { recursive: true, force: true });
const entryPoints = findEntryPoints(isDevelopment);
await build({
  absWorkingDir: ROOT_DIRECTORY,
  entryPoints,
  outdir: OUTPUT_DIRECTORY,
  chunkNames: 'assets/chunks/[name]-[hash]',
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome109', 'firefox115', 'safari16'],
  jsx: 'automatic',
  jsxImportSource: 'remix/component',
  minify: !isDevelopment,
  sourcemap: isDevelopment,
  logLevel: 'warning',
});
const mode = isDevelopment ? 'development' : 'production';
console.log(`Built ${entryPoints.length} browser modules (${mode}) into dist/browser.`);

/**
 * One `{ in, out }` for each module to build: `in` is the source, relative to the repository
 * root, and `out` is where it is written under dist/browser, without its extension.
 */
function findEntryPoints(isDevelopmentBuild) {
  const modules = readdirSync(join(ROOT_DIRECTORY, 'app'), { recursive: true })
    .map((path) => join('app', path))
    .filter((path) => PUBLIC_MODULE.test(path) && !TEST_MODULE.test(path))
    .sort();
  if (!isDevelopmentBuild) {
    return modules
      .filter((module) => !DEV_MODULE.test(module))
      .map((module) => ({ in: module, out: getOutputPath(module) }));
  }
  const devModules = modules.filter((module) => DEV_MODULE.test(module));
  const replacedModules = new Set(devModules.map(getReplacedModule));
  return modules
    .filter((module) => !replacedModules.has(module))
    .map((module) => ({ in: module, out: getOutputPath(getReplacedModule(module)) }));
}

/** `entry.dev.ts` replaces `entry.ts`. A module that is not a dev module replaces only itself. */
function getReplacedModule(module) {
  return module.replace(DEV_MODULE, '.ts');
}

function getOutputPath(module) {
  return join('assets', module.replace(/\.tsx?$/, ''));
}
