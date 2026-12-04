/**
 * One more check, against the server left running for the owner, which has no secrets yet
 * (.dev.vars copied from .dev.vars.example): a missing secret gives a clear "not configured".
 *
 *   BASE_URL=http://localhost:5208 node verify-not-configured.mjs
 */
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

import { chromium } from 'playwright';

const BASE_URL = process.env.BASE_URL;
const lines = [];

function record(isPassed, name, detail = '') {
  lines.push(`${isPassed ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `\n      ${detail}`}`);
  if (!isPassed) {
    process.exitCode = 1;
  }
}

const tokenResponse = await fetch(`${BASE_URL}/playlist/developer-token`);
const tokenBody = await tokenResponse.json();
record(
  tokenResponse.status === 503 && tokenBody.error?.code === 'not_configured',
  'without the MusicKit secrets, the developer token route answers 503 not_configured',
  JSON.stringify(tokenBody),
);

const generateResponse = await fetch(`${BASE_URL}/playlist/generate`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
  body: JSON.stringify({ prompt: 'jazz', songCount: 10 }),
});
const generateBody = await generateResponse.json();
record(
  generateResponse.status === 403 && generateBody.error?.code === 'no_invite',
  'without an invite, the generate route answers 403 no_invite',
  JSON.stringify(generateBody),
);

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(BASE_URL, { waitUntil: 'networkidle' });
await page.waitForFunction(
  () => window.__app?.readState().playlistBuilder?.appleMusicStatus === 'unavailable',
);
const notice = await page.textContent('[data-apple-music-notice]');
await page.fill('[data-playlist-builder] textarea', 'rainy day jazz');
const isCreateDisabled = await page.isDisabled('[data-create-playlist]');
record(
  notice.includes('Apple Music is not set up on this server yet') && isCreateDisabled,
  'the home page says Apple Music is not set up, and Create is disabled',
  notice,
);
await page.screenshot({
  path: join(import.meta.dirname, 'proof', '12-not-configured.png'),
  fullPage: true,
});
await browser.close();

const text = `\nAgainst ${BASE_URL} (no secrets set):\n${lines.join('\n')}\n`;
appendFileSync(join(import.meta.dirname, 'proof', 'results.txt'), text);
console.log(text);
