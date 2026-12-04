/**
 * Ticket 8's checks, against the real app in a real browser. Anthropic and Apple are never
 * called: the server's Anthropic is anthropic-stub.mjs (ANTHROPIC_BASE_URL), the browser's
 * requests to both are intercepted in harness.mjs. Apple's MusicKit script is the real one.
 *
 *   node setup.mjs                                  # test secrets, once
 *   node anthropic-stub.mjs                         # in another terminal
 *   PORT=5318 pnpm dev --env-file .scratch/8-playlist-builder/verification.env \
 *     --persist-to .scratch/8-playlist-builder/state
 *   BASE_URL=http://localhost:5318 node verify.mjs
 */
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  assertEqual,
  assertTrue,
  buildCatalogId,
  FAKE_USER_TOKEN,
  readAppState,
  readDatabase,
  runVerification,
  takeScreenshot,
  waitForState,
} from './harness.mjs';

const BASE_URL = process.env.BASE_URL;
if (BASE_URL === undefined) {
  throw new Error('Set BASE_URL to the running app: BASE_URL=http://localhost:<n> node verify.mjs');
}
const STUB_URL = `http://localhost:${process.env.STUB_PORT ?? 5319}`;
const OWNER_KEY = 'fake-owner-key-for-verification';
const OWN_KEY = 'sk-ant-api03-verification-0123456789-0123456789-WXYZ';
const CODE = '0123456789abcdef0123456789abcdef';
const PROMPT = 'rainy day jazz';

// The invite path's page, kept from one check to the next: review, then save.
let invitePage;

await runVerification({
  baseUrl: BASE_URL,
  checks: [
    {
      name: 'the developer token verifies against the test key, carries this origin and lasts an hour',
      run: checkDeveloperToken,
    },
    {
      name: 'a visitor with no invite and no key is told both ways in, before any sign-in',
      run: checkNoAccess,
    },
    {
      name: 'invite path: a prompt becomes a review list, "left today" goes down by one, and the request to mezcla carries no Anthropic key and no Music User Token',
      run: checkInvitePath,
    },
    {
      name: 'review: paging, renaming, preview, removing and replacing work; replacing leaves "left today" alone',
      run: checkReview,
    },
    {
      name: 'saving posts the playlist to Apple from the browser, into a mezcla folder it creates when missing, and reuses when there',
      run: checkSave,
    },
    {
      name: 'own-key path: the browser calls api.anthropic.com itself, no request to mezcla contains the key, no quota is used',
      run: checkOwnKeyPath,
    },
    {
      name: 'invite quota used up: says when the count starts again, and falls back to the own key once one is saved',
      run: checkQuotaUsedUp,
    },
    {
      name: 'invite used up behind the page: mezcla refuses, the browser falls back to the own key',
      run: checkQuotaRace,
    },
    {
      name: 'a failed Anthropic call on the invite path shows why and gives the playlist back',
      run: checkFailedGeneration,
    },
    {
      name: 'an answer Anthropic was paid for (a refusal) stays counted, and "left today" follows',
      run: checkBilledFailure,
    },
  ],
  expectedProblems: [
    // The browser logs every 4xx and 5xx answer: the refused generate, and the failed one.
    /console error: Failed to load resource: the server responded with a status of 429/,
    /console error: Failed to load resource: the server responded with a status of 502/,
    /console error: Failed to load resource: the server responded with a status of 502/,
  ],
});

async function checkDeveloperToken(session) {
  const response = await fetch(`${session.baseUrl}/playlist/developer-token`);
  assertEqual(response.status, 200, 'status of the developer token');
  const body = await response.json();
  await assertDeveloperToken(body.token, session.baseUrl);
  const claims = readTokenPart(body.token, 1);
  assertEqual(claims.exp - claims.iat, 3600, 'lifetime of the token in seconds');
  assertEqual(body.expiresAt, claims.exp * 1000, 'expiresAt of the answer');
  assertTrue(Math.abs(claims.iat * 1000 - Date.now()) < 60_000, 'the token is issued now');
}

async function checkNoAccess(session) {
  resetDatabase();
  const { page, record } = await session.openPage();
  await page.goto(session.baseUrl, { waitUntil: 'networkidle' });
  await waitForState(page, 'playlistBuilder.appleMusicStatus', 'ready');
  await waitForState(page, 'ownKey.status', 'missing');

  await page.fill('[data-playlist-builder] textarea', PROMPT);
  await page.click('[data-create-playlist]');

  await waitForState(page, 'playlistBuilder.phase', 'input');
  const state = (await readAppState(page)).playlistBuilder;
  assertTrue(state.errorMessage.includes('Redeem an invite'), 'the message says to redeem');
  assertTrue(state.errorMessage.includes('API key of your own'), 'the message names the own key');
  assertEqual(await readVerification(page, 'authorizeCount'), 0, 'Apple sign-ins asked for');
  assertEqual(record.anthropic.length, 0, 'requests to Anthropic from the browser');
  assertEqual(await readStubRequests(), [], 'requests to Anthropic from the server');
  await takeScreenshot(page, '1-no-access');
  await page.context().close();
}

async function checkInvitePath(session) {
  resetDatabase();
  addInvite(20);
  const opened = await session.openPage();
  invitePage = opened;
  const { page, record } = opened;
  await redeemInvite(page, session.baseUrl);
  await waitForState(page, 'playlistBuilder.appleMusicStatus', 'ready');
  assertEqual((await readAppState(page)).inviteRemaining, { remainingToday: 20 }, 'left before');
  await takeScreenshot(page, '2-home-with-invite');

  await createPlaylist(page, PROMPT, '25');
  await waitForState(page, 'playlistBuilder.phase', 'review');

  const state = (await readAppState(page)).playlistBuilder;
  assertEqual(state.generationPath, 'invite', 'path the songs came by');
  assertEqual(state.playlistName, 'Owner Verification Mix', 'name of the playlist');
  assertEqual(state.songs.length, 25, 'songs in the review list');
  assertEqual(state.matchedCount, 24, 'songs found in the catalog');
  assertEqual(
    state.songs[2],
    { artist: 'Owner Artist 3', title: 'Owner Song 3', isMatched: false },
    'the song the catalog does not have',
  );
  assertEqual(state.songs[0].title, 'Owner Song 1 (Catalog)', "the catalog's spelling is taken");

  // "Left today" went down by one: in the builder, on the page without a reload, in the
  // database, and on a home page rendered afresh.
  assertEqual(state.inviteRemaining, 19, 'left today, as the builder knows it');
  assertEqual((await readAppState(page)).inviteRemaining, { remainingToday: 19 }, 'left today');
  assertEqual(await page.textContent('[data-invite-remaining]'), '19', 'left today on the page');
  assertEqual(readUsage(), [{ playlist_count: 1, replacement_count: 0 }], 'usage in D1');
  const freshPage = await page.context().newPage();
  await freshPage.goto(session.baseUrl, { waitUntil: 'networkidle' });
  assertEqual(await freshPage.textContent('[data-invite-remaining]'), '19', 'left on a new page');
  await freshPage.close();

  // The server asked Anthropic, once, on the owner's key; the browser did not.
  const stubRequests = await readStubRequests();
  assertEqual(stubRequests.length, 1, 'requests to Anthropic from the server');
  assertEqual(stubRequests[0].headers.authorization, `Bearer ${OWNER_KEY}`, 'key the server used');
  assertEqual(stubRequests[0].body.model, 'claude-sonnet-5-5', 'model');
  assertEqual(stubRequests[0].body.max_tokens, 400 + 40 * 25, 'max_tokens');
  assertEqual(record.anthropic.length, 0, 'requests to Anthropic from the browser');

  // What went to mezcla: the prompt and the count, and nothing of the visitor's.
  const generateRequests = record.mezcla.filter((request) =>
    request.url.endsWith('/playlist/generate'),
  );
  assertEqual(generateRequests.length, 1, 'generate requests to mezcla');
  assertEqual(JSON.parse(generateRequests[0].body), { prompt: PROMPT, songCount: 25 }, 'its body');
  assertNoSecrets(record.mezcla, 'requests to mezcla on the invite path');
  session.notes.push(
    `invite path: headers of POST /playlist/generate: ${Object.keys(generateRequests[0].headers).sort().join(', ')}`,
  );

  // Apple got both tokens, from the browser, and the developer token is the server's.
  assertEqual(await readVerification(page, 'authorizeCount'), 1, 'Apple sign-ins asked for');
  assertTrue(record.apple.length >= 26, 'the storefront and a search for each song went to Apple');
  for (const request of record.apple) {
    assertEqual(request.headers['music-user-token'], FAKE_USER_TOKEN, 'user token sent to Apple');
  }
  await assertDeveloperToken(
    record.apple[0].headers.authorization.replace('Bearer ', ''),
    session.baseUrl,
  );
  await takeScreenshot(page, '3-invite-review');
}

async function checkReview() {
  const { page, record } = invitePage;

  // Paging: 25 songs, 10 to a page.
  assertEqual((await readAppState(page)).playlistBuilder.pageCount, 3, 'pages');
  assertEqual(await page.locator('[data-song]').count(), 10, 'songs shown on page 1');
  assertEqual(await page.locator('[data-song="not-found"]').count(), 1, 'songs marked not found');
  await page.click('[data-page-next]');
  await waitForState(page, 'playlistBuilder.page', 1);
  assertEqual((await page.textContent('[data-page-status]')).trim(), 'Page 2 of 3', 'page status');
  assertEqual(
    (await page.locator('[data-song-title]').first().textContent()).trim(),
    'Owner Song 11 (Catalog)',
    'first song of page 2',
  );
  await page.click('[data-page-next]');
  await waitForState(page, 'playlistBuilder.page', 2);
  assertEqual(await page.locator('[data-song]').count(), 5, 'songs shown on page 3');
  await page.click('[data-page-previous]');
  await page.click('[data-page-previous]');
  await waitForState(page, 'playlistBuilder.page', 0);

  // Renaming.
  await page.fill('[data-playlist-builder] input[type="text"]', 'Grey Afternoon');
  await waitForState(page, 'playlistBuilder.playlistName', 'Grey Afternoon');

  // Preview: plays the first song, and stops when asked again.
  await page.locator('[data-song-preview]').first().click();
  await waitForState(page, 'playlistBuilder.playingIndex', 0);
  await takeScreenshot(page, '4-review-preview-playing');
  await page.locator('[data-song-preview]').first().click();
  await waitForState(page, 'playlistBuilder.playingIndex', null);

  // Removing the first song.
  await page.locator('[data-song-remove]').first().click();
  await waitForState(page, 'playlistBuilder.songCount', 25);
  let state = (await readAppState(page)).playlistBuilder;
  assertEqual(state.songs.length, 24, 'songs after removing one');
  assertEqual(state.songs[0].title, 'Owner Song 2 (Catalog)', 'first song after removing one');

  // Replacing the first song: one request to mezcla, one from mezcla to Anthropic, no playlist
  // used.
  await page.locator('[data-song-replace]').first().click();
  await waitForState(page, 'playlistBuilder.songs.0.title', 'Owner Replacement Song (Catalog)');
  await waitForState(page, 'playlistBuilder.replacingIndex', null);
  state = (await readAppState(page)).playlistBuilder;
  assertEqual(state.songs.length, 24, 'songs after replacing one');
  assertEqual(state.songs[0].isMatched, true, 'the replacement was looked up in the catalog');
  assertEqual(state.inviteRemaining, 19, 'left today after replacing');
  assertEqual(await page.textContent('[data-invite-remaining]'), '19', 'left today on the page');
  assertEqual(readUsage(), [{ playlist_count: 1, replacement_count: 1 }], 'usage in D1');
  const stubRequests = await readStubRequests();
  assertEqual(stubRequests.length, 2, 'requests to Anthropic from the server');
  const replacementPrompt = stubRequests[1].body.messages[0].content;
  assertTrue(
    replacementPrompt.includes('They rejected this song: "Owner Artist 2 - Owner Song 2 (Catalog)"'),
    'the replacement names the rejected song',
  );
  assertEqual(stubRequests[1].body.max_tokens, 200, 'max_tokens of the replacement');
  const replaceRequests = record.mezcla.filter((request) =>
    request.url.endsWith('/playlist/replace-song'),
  );
  assertEqual(replaceRequests.length, 1, 'replace requests to mezcla');
  assertEqual(JSON.parse(replaceRequests[0].body).currentSongs.length, 24, 'songs it listed');
  assertNoSecrets(record.mezcla, 'requests to mezcla while reviewing');
  await takeScreenshot(page, '5-review-after-edits');
}

async function checkSave(session) {
  const { page, record } = invitePage;
  const songs = (await readAppState(page)).playlistBuilder.songs;
  const expectedTracks = songs
    .filter((song) => song.isMatched)
    .map((song) => ({ id: buildCatalogId(song.title), type: 'songs' }));
  assertEqual(expectedTracks.length, 23, 'songs to save');
  const appleCountBefore = record.apple.length;

  await page.click('[data-save-playlist]');
  await waitForState(page, 'playlistBuilder.phase', 'done');

  // No folder named mezcla: the browser lists the folders, creates one, and saves into it.
  const saveRequests = record.apple.slice(appleCountBefore);
  assertEqual(
    saveRequests.map((request) => `${request.method} ${new URL(request.url).pathname}`),
    [
      'GET /v1/me/library/playlist-folders',
      'POST /v1/me/library/playlist-folders',
      'POST /v1/me/library/playlists',
    ],
    'requests to Apple while saving',
  );
  assertEqual(JSON.parse(saveRequests[1].body), { attributes: { name: 'mezcla' } }, 'the folder');
  assertEqual(
    record.createdPlaylists[0],
    {
      attributes: { name: 'Grey Afternoon', description: '25 songs picked by the Owner stub.' },
      relationships: {
        tracks: { data: expectedTracks },
        parent: { data: [{ id: 'p.createdFolder', type: 'library-playlist-folders' }] },
      },
    },
    'the playlist posted to Apple',
  );
  for (const request of saveRequests) {
    assertEqual(request.headers['music-user-token'], FAKE_USER_TOKEN, 'user token sent to Apple');
  }
  assertEqual((await readAppState(page)).playlistBuilder.savedPlaylistId, 'p.savedPlaylist1', 'id');
  assertNoSecrets(record.mezcla, 'requests to mezcla while saving');
  await takeScreenshot(page, '6-saved');

  // A second playlist: the folder is there now (Apple's stub lists it), so none is created.
  await page.click('[data-start-over]');
  await waitForState(page, 'playlistBuilder.phase', 'input');
  await createPlaylist(page, 'songs for a road trip', '10');
  await waitForState(page, 'playlistBuilder.phase', 'review');
  assertEqual(await page.textContent('[data-invite-remaining]'), '18', 'left today on the page');
  const appleCountBeforeSecond = record.apple.length;
  await page.click('[data-save-playlist]');
  await waitForState(page, 'playlistBuilder.phase', 'done');
  assertEqual(
    record.apple
      .slice(appleCountBeforeSecond)
      .map((request) => `${request.method} ${new URL(request.url).pathname}`),
    ['GET /v1/me/library/playlist-folders', 'POST /v1/me/library/playlists'],
    'requests to Apple while saving into the folder that exists',
  );
  assertEqual(
    record.createdPlaylists[1].relationships.parent.data,
    [{ id: 'p.createdFolder', type: 'library-playlist-folders' }],
    'folder of the second playlist',
  );
  assertEqual(record.createdPlaylists[1].relationships.tracks.data.length, 9, 'its songs');
  assertEqual(await readVerification(page, 'authorizeCount'), 1, 'Apple sign-ins asked for');
  session.notes.push(
    `hosts the invite page reached besides the app, MusicKit's script, api.music.apple.com, *.mzstatic.com and audio-ssl.itunes.apple.com: ${listHosts(record.other)}`,
  );
  session.notes.push(
    `MusicKit.configure ran for real ${await readVerification(page, 'configureCount')} time(s); its error: ${await readVerification(page, 'configureError')}`,
  );
  await page.context().close();
}

async function checkOwnKeyPath(session) {
  resetDatabase();
  await resetStub();
  const { page, record } = await session.openPage();
  await page.goto(session.baseUrl, { waitUntil: 'networkidle' });
  await saveOwnKey(page);
  await waitForState(page, 'playlistBuilder.appleMusicStatus', 'ready');

  await createPlaylist(page, PROMPT, '10');
  await waitForState(page, 'playlistBuilder.phase', 'review');

  let state = (await readAppState(page)).playlistBuilder;
  assertEqual(state.generationPath, 'ownKey', 'path the songs came by');
  assertEqual(state.playlistName, 'OwnKey Verification Mix', 'name of the playlist');
  assertEqual(state.songs.length, 10, 'songs in the review list');
  assertEqual(state.inviteRemaining, null, 'there is no invite');

  // The browser asked Anthropic itself, with the visitor's key.
  assertEqual(record.anthropic.length, 1, 'requests to Anthropic from the browser');
  assertEqual(record.anthropic[0].url, 'https://api.anthropic.com/v1/messages', 'address');
  assertEqual(record.anthropic[0].headers.authorization, `Bearer ${OWN_KEY}`, 'key it carried');
  const body = JSON.parse(record.anthropic[0].body);
  assertEqual(body.model, 'claude-sonnet-5-5', 'model');
  assertEqual(body.max_tokens, 400 + 40 * 10, 'max_tokens');

  // Replacing goes the same way.
  await page.locator('[data-song-replace]').first().click();
  await waitForState(page, 'playlistBuilder.songs.0.title', 'OwnKey Replacement Song (Catalog)');
  assertEqual(record.anthropic.length, 2, 'requests to Anthropic from the browser');

  // Mezcla saw neither request, nor the key anywhere, and counted nothing.
  const playlistRequests = record.mezcla.filter((request) => request.method === 'POST');
  assertEqual(playlistRequests, [], 'POST requests to mezcla');
  assertNoSecrets(record.mezcla, 'requests to mezcla on the own-key path');
  assertEqual(await readStubRequests(), [], 'requests to Anthropic from the server');
  assertEqual(readUsage(), [], 'usage in D1');
  assertEqual(readDatabase('select count(*) as count from sessions'), [{ count: 0 }], 'sessions');
  state = (await readAppState(page)).ownKey;
  assertEqual(state.status, 'saved', 'own key panel');
  session.notes.push(
    `own-key path: requests to mezcla: ${record.mezcla.map((request) => `${request.method} ${new URL(request.url).pathname}`).join(', ')}`,
  );
  await takeScreenshot(page, '7-own-key-review');
  await page.context().close();
}

async function checkQuotaUsedUp(session) {
  resetDatabase();
  await resetStub();
  const inviteId = addInvite(2);
  const { page, record } = await session.openPage();
  await redeemInvite(page, session.baseUrl);
  setPlaylistCount(inviteId, 2);
  await page.reload({ waitUntil: 'networkidle' });
  await waitForState(page, 'playlistBuilder.appleMusicStatus', 'ready');
  assertEqual((await readAppState(page)).playlistBuilder.inviteRemaining, 0, 'left today');

  // No key saved: the page says when the count starts again, and asks nobody.
  await createPlaylist(page, PROMPT, '10');
  await waitForState(page, 'playlistBuilder.phase', 'input');
  let state = (await readAppState(page)).playlistBuilder;
  assertTrue(
    /^Your invite has built all its playlists for today\. The count starts again at midnight UTC, in about \d+ hours?\./.test(
      state.errorMessage,
    ),
    `the message says when the count starts again (${state.errorMessage})`,
  );
  assertEqual(await readVerification(page, 'authorizeCount'), 0, 'Apple sign-ins asked for');
  assertEqual(
    record.mezcla.filter((request) => request.method === 'POST' && !request.url.endsWith('/invite')),
    [],
    'requests to build a playlist',
  );
  await takeScreenshot(page, '8-quota-used-up');

  // A key saved: the same click now builds the playlist on it.
  await saveOwnKey(page);
  await page.click('[data-create-playlist]');
  await waitForState(page, 'playlistBuilder.phase', 'review');
  state = (await readAppState(page)).playlistBuilder;
  assertEqual(state.generationPath, 'ownKey', 'path the songs came by');
  assertEqual(state.inviteRemaining, 0, 'left today');
  assertEqual(record.anthropic.length, 1, 'requests to Anthropic from the browser');
  assertEqual(await readStubRequests(), [], 'requests to Anthropic from the server');
  assertEqual(readUsage(), [{ playlist_count: 2, replacement_count: 0 }], 'usage in D1');
  assertNoSecrets(record.mezcla, 'requests to mezcla with the quota used up');
  await takeScreenshot(page, '9-quota-used-up-own-key');
  await page.context().close();
}

async function checkQuotaRace(session) {
  resetDatabase();
  await resetStub();
  const inviteId = addInvite(2);
  const { page, record } = await session.openPage();
  await redeemInvite(page, session.baseUrl);
  await saveOwnKey(page);
  await waitForState(page, 'playlistBuilder.appleMusicStatus', 'ready');
  assertEqual((await readAppState(page)).playlistBuilder.inviteRemaining, 2, 'left, as rendered');
  // Another browser on the same invite uses it up while this page is open.
  setPlaylistCount(inviteId, 2);

  await createPlaylist(page, PROMPT, '10');
  await waitForState(page, 'playlistBuilder.phase', 'review');

  const state = (await readAppState(page)).playlistBuilder;
  assertEqual(state.generationPath, 'ownKey', 'path the songs came by');
  assertEqual(state.inviteRemaining, 0, 'left today, as mezcla said');
  assertEqual(await page.textContent('[data-invite-remaining]'), '0', 'left today on the page');
  assertEqual(
    record.mezcla.filter((request) => request.url.endsWith('/playlist/generate')).length,
    1,
    'generate requests to mezcla',
  );
  assertEqual(record.anthropic.length, 1, 'requests to Anthropic from the browser');
  assertEqual(await readStubRequests(), [], 'requests to Anthropic from the server');
  assertEqual(readUsage(), [{ playlist_count: 2, replacement_count: 0 }], 'usage in D1');
  assertNoSecrets(record.mezcla, 'requests to mezcla');
  await page.context().close();
}

async function checkFailedGeneration(session) {
  resetDatabase();
  await resetStub();
  addInvite(20);
  const { page, record } = await session.openPage();
  await redeemInvite(page, session.baseUrl);
  await waitForState(page, 'playlistBuilder.appleMusicStatus', 'ready');
  await fetch(`${STUB_URL}/__fail`, { method: 'POST' });

  await createPlaylist(page, PROMPT, '10');
  await waitForState(page, 'playlistBuilder.phase', 'input');

  const state = (await readAppState(page)).playlistBuilder;
  assertEqual(
    state.errorMessage,
    'Claude could not be asked just now. Nothing was counted against your invite: try again.',
    'what the visitor is told',
  );
  assertEqual(state.inviteRemaining, 20, 'left today');
  assertEqual((await readStubRequests()).length, 1, 'requests to Anthropic from the server');
  assertEqual(record.anthropic.length, 0, 'requests to Anthropic from the browser');
  assertEqual(readUsage(), [{ playlist_count: 0, replacement_count: 0 }], 'usage in D1');
  await page.reload({ waitUntil: 'networkidle' });
  assertEqual(await page.textContent('[data-invite-remaining]'), '20', 'left today on the page');
  await takeScreenshot(page, '10-failed-generation');
  await resetStub();
  await page.context().close();
}

async function checkBilledFailure(session) {
  resetDatabase();
  await resetStub();
  addInvite(20);
  const { page } = await session.openPage();
  await redeemInvite(page, session.baseUrl);
  await waitForState(page, 'playlistBuilder.appleMusicStatus', 'ready');
  await fetch(`${STUB_URL}/__refuse`, { method: 'POST' });

  await createPlaylist(page, PROMPT, '10');
  await waitForState(page, 'playlistBuilder.inviteRemaining', 19);

  const state = (await readAppState(page)).playlistBuilder;
  assertEqual(state.phase, 'input', 'phase');
  assertEqual(
    state.errorMessage,
    'Claude declined to answer this prompt, which still counted against your invite. Try describing the playlist another way.',
    'what the visitor is told',
  );
  assertEqual(await page.textContent('[data-invite-remaining]'), '19', 'left today on the page');
  assertEqual((await readStubRequests()).length, 1, 'requests to Anthropic from the server');
  assertEqual(readUsage(), [{ playlist_count: 1, replacement_count: 0 }], 'usage in D1');
  await takeScreenshot(page, '11-billed-failure');
  await resetStub();
  await page.context().close();
}

// ---- Helpers ----

async function createPlaylist(page, prompt, songCount) {
  await page.fill('[data-playlist-builder] textarea', prompt);
  await page.selectOption('[data-playlist-builder] select', songCount);
  await page.click('[data-create-playlist]');
}

async function redeemInvite(page, baseUrl) {
  await page.goto(`${baseUrl}/invite`);
  await page.fill('form[action="/invite"] input[type="text"]', CODE);
  await page.click('form[action="/invite"] button[type="submit"]');
  await page.waitForURL(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-access="invite"]');
}

async function saveOwnKey(page) {
  await waitForState(page, 'ownKey.status', 'missing');
  await page.fill('[data-own-key="missing"] input[type="password"]', OWN_KEY);
  await page.click('[data-own-key="missing"] button');
  await waitForState(page, 'ownKey.status', 'saved');
}

function readVerification(page, field) {
  return page.evaluate((name) => window.__verification[name], field);
}

/** Fails when anything sent to mezcla holds a key or the Music User Token. */
function assertNoSecrets(requests, label) {
  assertTrue(requests.length > 0, `${label}: some were recorded`);
  const text = JSON.stringify(requests);
  for (const secret of [OWN_KEY, OWNER_KEY, FAKE_USER_TOKEN, 'sk-ant-']) {
    assertEqual(text.includes(secret), false, `${label} contain ${secret}`);
  }
  for (const request of requests) {
    assertEqual(request.headers['music-user-token'], undefined, `${label}: Music-User-Token`);
    assertEqual(request.headers['x-api-key'], undefined, `${label}: x-api-key`);
    assertEqual(request.headers.authorization, undefined, `${label}: Authorization`);
  }
}

async function assertDeveloperToken(token, baseUrl) {
  const jwk = JSON.parse(readFileSync(join(import.meta.dirname, 'test-public-key.json'), 'utf8'));
  const publicKey = await webcrypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const parts = token.split('.');
  const isValid = await webcrypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    publicKey,
    Buffer.from(parts[2], 'base64url'),
    Buffer.from(`${parts[0]}.${parts[1]}`),
  );
  assertTrue(isValid, 'the signature verifies against the test key');
  assertEqual(readTokenPart(token, 0), { alg: 'ES256', kid: 'TESTKEY001', typ: 'JWT' }, 'header');
  const claims = readTokenPart(token, 1);
  assertEqual(claims.iss, 'TESTTEAM01', 'issuer');
  assertEqual(claims.origin, [new URL(baseUrl).origin], 'origin claim');
}

function readTokenPart(token, index) {
  return JSON.parse(Buffer.from(token.split('.')[index], 'base64url').toString('utf8'));
}

function listHosts(requests) {
  const hosts = [...new Set(requests.map((request) => new URL(request.url).host))];
  return hosts.length === 0 ? 'none' : hosts.join(', ');
}

async function readStubRequests() {
  const response = await fetch(`${STUB_URL}/__requests`);
  return response.json();
}

async function resetStub() {
  await fetch(`${STUB_URL}/__reset`, { method: 'POST' });
}

function resetDatabase() {
  readDatabase('delete from sessions; delete from invite_usage; delete from invites;');
}

/** Adds the invite whose code is CODE, and returns its id. */
function addInvite(dailyQuota) {
  const hash = createHash('sha256').update(CODE).digest('hex');
  const rows = readDatabase(
    `insert into invites (code_hash, label, daily_quota, created_at)
     values ('${hash}', 'Verification', ${dailyQuota}, ${Date.now()}) returning id`,
  );
  return rows[0].id;
}

function setPlaylistCount(inviteId, playlistCount) {
  const usageDay = new Date().toISOString().slice(0, 10);
  readDatabase(
    `insert into invite_usage (invite_id, usage_day, playlist_count)
     values (${inviteId}, '${usageDay}', ${playlistCount})
     on conflict (invite_id, usage_day) do update set playlist_count = ${playlistCount}`,
  );
}

function readUsage() {
  return readDatabase('select playlist_count, replacement_count from invite_usage');
}
