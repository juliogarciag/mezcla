/**
 * Ticket 8's copy of tools/verification-template/harness.mjs. What it adds: every check opens
 * its own browser context, where Anthropic and Apple are intercepted (never called for real),
 * Apple's real MusicKit script is loaded with its sign-in replaced, and every request the page
 * makes is recorded. The local D1 is the verification server's own (--persist-to).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect, isDeepStrictEqual } from 'node:util';

import { chromium } from 'playwright';

import { buildAnswer } from './answers.mjs';

const PROOF_DIRECTORY = join(import.meta.dirname, 'proof');
const STATE_DIRECTORY = join(import.meta.dirname, 'state');

export const FAKE_USER_TOKEN = 'fake-music-user-token-for-verification';
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
};
// A 1x1 PNG, and half a second of silence as a WAV.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const WAV = buildSilentWav();

export async function runVerification(options) {
  mkdirSync(PROOF_DIRECTORY, { recursive: true });
  const browser = await chromium.launch();
  const problems = [];
  const notes = [];
  const session = {
    baseUrl: options.baseUrl,
    notes,
    openPage: (pageOptions) => openPage(browser, options.baseUrl, problems, pageOptions ?? {}),
  };
  const results = [];
  for (const check of options.checks) {
    results.push(await runCheck(check, session));
  }
  results.push(summarizePageProblems(problems, options.expectedProblems ?? []));
  await browser.close();

  const failedCount = results.filter((result) => !result.isPassed).length;
  const lines = [
    ...results.map(buildResultLine),
    '',
    `${results.length - failedCount} of ${results.length} checks passed against ${options.baseUrl}`,
    '',
    'Notes:',
    ...notes.map((note) => `  ${note}`),
  ];
  writeFileSync(join(PROOF_DIRECTORY, 'results.txt'), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
  process.exitCode = failedCount > 0 ? 1 : 0;
}

/**
 * A page in a browser context of its own (its own cookies and local storage), with Anthropic and
 * Apple intercepted. `record` holds what the page sent where.
 */
async function openPage(browser, baseUrl, problems, pageOptions) {
  const context = await browser.newContext();
  const record = {
    /** Requests to the app itself. */
    mezcla: [],
    /** Requests the browser made to api.anthropic.com (intercepted). */
    anthropic: [],
    /** Requests the browser made to api.music.apple.com (intercepted). */
    apple: [],
    /** Requests to any other host but the app and MusicKit's script (answered empty). */
    other: [],
    /** The visitor's library folders, as Apple's stub lists them. */
    folders: pageOptions.folders ?? [],
    createdPlaylists: [],
  };
  await context.addInitScript((userToken) => {
    window.__verification = { authorizeCount: 0, configureCount: 0, configureError: null };
    // Apple's real script runs and is configured for real; only signing in, which opens Apple's
    // window and needs a person, is replaced.
    document.addEventListener('musickitloaded', () => {
      const configure = window.MusicKit.configure.bind(window.MusicKit);
      window.MusicKit.configure = async (configuration) => {
        window.__verification.configureCount += 1;
        try {
          await configure(configuration);
        } catch (error) {
          window.__verification.configureError = String(error);
        }
        return {
          isAuthorized: false,
          musicUserToken: undefined,
          authorize: async () => {
            window.__verification.authorizeCount += 1;
            return userToken;
          },
          unauthorize: async () => {},
        };
      };
    });
  }, FAKE_USER_TOKEN);

  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const isApp = url.origin === new URL(baseUrl).origin;
    const isMusicKitScript = url.origin === 'https://js-cdn.music.apple.com';
    if (isApp || isMusicKitScript) {
      return route.continue();
    }
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: CORS_HEADERS });
    }
    const entry = {
      method: request.method(),
      url: request.url(),
      headers: await request.allHeaders(),
      body: request.postData(),
    };
    if (url.origin === 'https://api.anthropic.com') {
      record.anthropic.push(entry);
      return fulfillJson(route, 200, buildAnswer(JSON.parse(entry.body), 'OwnKey'));
    }
    if (url.origin === 'https://api.music.apple.com') {
      record.apple.push(entry);
      return answerApple(route, url, entry, record);
    }
    if (url.hostname.endsWith('.mzstatic.com')) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    }
    if (url.origin === 'https://audio-ssl.itunes.apple.com') {
      return route.fulfill({ status: 200, contentType: 'audio/wav', body: WAV });
    }
    record.other.push(entry);
    return fulfillJson(route, 200, {});
  });

  const page = await context.newPage();
  watchPageProblems(page, problems);
  page.on('request', async (request) => {
    if (request.url().startsWith(baseUrl)) {
      record.mezcla.push({
        method: request.method(),
        url: request.url(),
        headers: await request.allHeaders(),
        body: request.postData(),
      });
    }
  });
  return { page, context, record };
}

function fulfillJson(route, status, body) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    headers: CORS_HEADERS,
    body: JSON.stringify(body),
  });
}

/** Apple's API, as far as the app uses it. "Song 3" is the one song the catalog does not have. */
function answerApple(route, url, entry, record) {
  const path = url.pathname;
  if (path === '/v1/me/storefront') {
    return fulfillJson(route, 200, { data: [{ id: 'us', type: 'storefronts' }] });
  }
  if (path === '/v1/catalog/us/search') {
    const term = url.searchParams.get('term');
    const parts = /^(.*Song(?: \d+)?) (.*Artist(?: \d+)?)$/.exec(term);
    const isMissing = /Song 3( |$)/.test(term);
    if (parts === null || isMissing) {
      return fulfillJson(route, 200, { results: {} });
    }
    return fulfillJson(route, 200, {
      results: {
        songs: {
          data: [
            {
              id: buildCatalogId(`${parts[1]} (Catalog)`),
              type: 'songs',
              attributes: {
                // The catalog's own spelling, which the review list takes.
                name: `${parts[1]} (Catalog)`,
                artistName: parts[2],
                artwork: { url: 'https://is1-ssl.mzstatic.com/image/thumb/test/{w}x{h}bb.jpg' },
                previews: [
                  { url: 'https://audio-ssl.itunes.apple.com/itunes-assets/test/preview.m4a' },
                ],
              },
            },
          ],
        },
      },
    });
  }
  if (path === '/v1/me/library/playlist-folders') {
    if (entry.method === 'POST') {
      const folder = { id: 'p.createdFolder', name: JSON.parse(entry.body).attributes.name };
      record.folders.push(folder);
      return fulfillJson(route, 201, { data: [{ id: folder.id }] });
    }
    return fulfillJson(route, 200, {
      data: record.folders.map((folder) => ({
        id: folder.id,
        type: 'library-playlist-folders',
        attributes: { name: folder.name },
      })),
    });
  }
  if (path === '/v1/me/library/playlists') {
    record.createdPlaylists.push(JSON.parse(entry.body));
    return fulfillJson(route, 201, {
      data: [{ id: `p.savedPlaylist${record.createdPlaylists.length}` }],
    });
  }
  return fulfillJson(route, 404, { errors: [{ title: `No stub for ${path}` }] });
}

/** The id Apple's stub gives a song, from its title in the catalog's spelling. */
export function buildCatalogId(title) {
  return `am.${title.replace(/[^A-Za-z0-9]+/g, '-')}`;
}

export async function readAppState(page) {
  await page.waitForFunction(() => window.__app !== undefined);
  return page.evaluate(() => window.__app.readState());
}

/** Waits until the app's state has `value` at `path` ("playlistBuilder.phase"). */
export async function waitForState(page, path, value) {
  try {
    await page.waitForFunction(
      (expected) => {
        const state = window.__app?.readState();
        const actual = expected.path.split('.').reduce((part, key) => part?.[key], state);
        return JSON.stringify(actual) === JSON.stringify(expected.value);
      },
      { path, value },
      { timeout: 15_000 },
    );
  } catch {
    const state = await readAppState(page);
    throw new Error(`${path} never became ${inspect(value)}. State: ${inspect(state, { depth: 4 })}`);
  }
}

/** The rows a SQL query returns from the verification server's local D1. */
export function readDatabase(sql) {
  const output = execFileSync(
    'pnpm',
    [
      'wrangler',
      'd1',
      'execute',
      'mezcla',
      '--local',
      '--persist-to',
      STATE_DIRECTORY,
      '--json',
      `--command=${sql}`,
    ],
    { cwd: findRepositoryRoot(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  return JSON.parse(output)[0].results;
}

export async function takeScreenshot(page, name) {
  await page.screenshot({ path: join(PROOF_DIRECTORY, `${name}.png`), fullPage: true });
}

export function assertEqual(actual, expected, label) {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(`${label}: expected ${inspect(expected)}, got ${inspect(actual)}`);
  }
}

export function assertTrue(value, label) {
  if (value !== true) {
    throw new Error(`${label}: expected true, got ${inspect(value)}`);
  }
}

async function runCheck(check, session) {
  try {
    await check.run(session);
    return { name: check.name, isPassed: true, detail: '' };
  } catch (error) {
    return { name: check.name, isPassed: false, detail: String(error) };
  }
}

function watchPageProblems(page, problems) {
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.push(`console error: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => {
    problems.push(`uncaught exception: ${String(error)}`);
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? 'no reason given';
    problems.push(`failed request: ${request.method()} ${request.url()} (${reason})`);
  });
}

function summarizePageProblems(problems, expectedProblems) {
  const unexpected = [...problems];
  const missing = [];
  for (const expected of expectedProblems) {
    const index = unexpected.findIndex((problem) => expected.test(problem));
    if (index === -1) {
      missing.push(`expected and not reported: ${expected}`);
    } else {
      unexpected.splice(index, 1);
    }
  }
  const suffix =
    expectedProblems.length === 0 ? '' : ` but the ${expectedProblems.length} expected`;
  return {
    name: `no page logged an error, a content security policy violation or a failed request${suffix}, through every check above, with MusicKit's real script loaded`,
    isPassed: unexpected.length === 0 && missing.length === 0,
    detail: [...unexpected, ...missing].join('; '),
  };
}

function buildResultLine(result) {
  if (result.isPassed) {
    return `PASS  ${result.name}`;
  }
  return `FAIL  ${result.name}\n      ${result.detail}`;
}

function buildSilentWav() {
  const sampleCount = 4000;
  const buffer = Buffer.alloc(44 + sampleCount * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + sampleCount * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24);
  buffer.writeUInt32LE(16000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(sampleCount * 2, 40);
  return buffer;
}

function findRepositoryRoot() {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: import.meta.dirname,
    encoding: 'utf8',
  }).trim();
}
