/**
 * Wrangler's build command (wrangler.jsonc): bundles the browser's code into dist/browser/,
 * which Cloudflare serves as static files.
 *
 * `MEZCLA_BUILD=development` (set by `pnpm dev`) builds the development bundle. Anything else
 * builds the production one, so a deploy cannot ship development code by forgetting a flag.
 */
import { join } from 'node:path';

import { buildBrowserBundle } from './browser-bundle.js';

const isDevelopment = process.env.MEZCLA_BUILD === 'development';
const modulePaths = await buildBrowserBundle({
  isDevelopment,
  outputDirectory: join(import.meta.dirname, '../dist/browser'),
});
const mode = isDevelopment ? 'development' : 'production';
console.log(`Built ${modulePaths.length} browser modules (${mode}) into dist/browser.`);
