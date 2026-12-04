/**
 * Ticket #6, the invite gate, checked against the real app in a real browser.
 *
 *   PORT=5266 pnpm dev > .scratch/6-invite-gate/server.log 2>&1      (in the worktree)
 *   BASE_URL=http://localhost:5266 SERVER_LOG=.scratch/6-invite-gate/server.log \
 *     node .scratch/6-invite-gate/verify.mjs
 *
 * One check for each item of the ticket's checklist that needs the real app. The quota and the
 * cross-site refusals are tests in the suite.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import {
  assertEqual,
  readAppState,
  readDatabase,
  runVerification,
  takeScreenshot,
} from './harness.mjs';

const BASE_URL = process.env.BASE_URL;
const SERVER_LOG = process.env.SERVER_LOG;
if (BASE_URL === undefined || SERVER_LOG === undefined) {
  throw new Error('Set BASE_URL to the running app and SERVER_LOG to the file its output goes to.');
}

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  cwd: import.meta.dirname,
  encoding: 'utf8',
}).trim();
const OWN_KEY = 'sk-ant-api03-verification-key-not-real-0123456789-WXYZ';
const WRONG_CODE = 'ffffffffffffffffffffffffffffffff';

// Every request the page makes, to check what left the browser.
const requests = [];
let invite;

await runVerification({
  baseUrl: BASE_URL,
  // The two wrong codes: the browser logs the 400 each one is answered with.
  expectedProblems: [/status of 400/, /status of 400/],
  checks: [
    { name: 'a visitor with no invite and no key sees "no access", with no cookie', run: checkNoAccess },
    { name: 'a wrong code in an invite link, opened on the invite page, is refused with a message and no session change', run: checkWrongLink },
    { name: 'a wrong code pasted by hand is refused with a message and no session change', run: checkWrongPaste },
    { name: 'the script creates an invite; opening its link from another page redeems it: label and 20 left today', run: checkRedeemLink },
    { name: 'the code is gone from the address bar and the history, and was in no request URL or header', run: checkCodeNotInUrls },
    { name: 'the code is absent from the server request log, which did log the POST', run: checkServerLog },
    { name: 'the database holds the hash of the code and the session holds the invite id, never the code', run: checkDatabase },
    { name: 'saving an own key shows it masked, and still masked after a reload', run: checkSaveOwnKey },
    { name: 'with both, the page says the invite is used', run: checkBoth },
    { name: 'an invite link opened in a session that has an invite is not redeemed by itself', run: checkLinkHeld },
    { name: 'a fragment that is not shaped like a code is left alone and nothing is posted', run: checkOtherFragment },
    { name: 'revoking the invite with the script makes the next request show no invite, and ends the session', run: checkRevoke },
    { name: 'with the invite gone and a key saved, the page says the own key is used', run: checkOwnKeyOnly },
    { name: 'a value that is not a key is refused and nothing is stored', run: checkInvalidKey },
    { name: 'removing the key clears local storage', run: checkRemoveOwnKey },
    { name: 'no request the page made contains the key', run: checkKeyNotInRequests },
    { name: 'a code pasted by hand redeems; "stop using this invite" ends it', run: checkPasteAndLeave },
  ],
});

async function checkNoAccess(page, baseUrl) {
  page.on('request', (request) => {
    requests.push({
      url: request.url(),
      method: request.method(),
      headers: JSON.stringify(request.headers()),
      body: request.postData() ?? '',
    });
  });
  await page.goto(baseUrl);
  const state = await readAppState(page);
  assertEqual(state.ownKey, { status: 'missing', maskedKey: '', errorMessage: '' }, 'own key state');
  // The key's field is in no form and has no name: nothing can post it.
  const field = await page
    .getByLabel('Anthropic API key')
    .evaluate((input) => ({ isInForm: input.form !== null, name: input.name, type: input.type }));
  assertEqual(field, { isInForm: false, name: '', type: 'password' }, 'the key field');
  assertEqual(await page.locator('form').count(), 0, 'forms on the page');
  assertEqual(await page.locator('[data-access="none"]').count(), 1, 'no-access paragraphs');
  assertEqual(await page.locator('[data-access="invite"]').count(), 0, 'invite sections');
  assertEqual(await page.context().cookies(), [], 'cookies');
  assertEqual(countSessions(), 0, 'session rows');
  await takeScreenshot(page, '1-no-access');
}

async function checkWrongLink(page, baseUrl) {
  // The link is opened while the invite page is showing: the fragment changes, nothing loads.
  await page.goto(`${baseUrl}/invite`);
  await readAppState(page);
  await page.goto(`${baseUrl}/invite#${WRONG_CODE}`);
  await page.getByRole('alert').waitFor();
  const state = await readAppState(page);
  assertEqual(
    state.redeemInviteForm.errorMessage,
    'That invite code is not valid. Check it, or ask for a new one.',
    'message',
  );
  assertEqual(new URL(page.url()).pathname, '/invite', 'path after the refusal');
  assertEqual(new URL(page.url()).hash, '', 'fragment after the refusal');
  assertEqual(await page.context().cookies(), [], 'cookies');
  assertEqual(countSessions(), 0, 'session rows');
  await takeScreenshot(page, '2-wrong-code');
}

async function checkWrongPaste(page, baseUrl) {
  await page.goto(`${baseUrl}/invite`);
  await readAppState(page);
  await page.getByLabel('Invite code').fill('not a code');
  await page.getByRole('button', { name: 'Redeem' }).click();
  await page.getByRole('alert').waitFor();
  assertEqual(await page.context().cookies(), [], 'cookies');
  assertEqual(countSessions(), 0, 'session rows');
}

async function checkRedeemLink(page, baseUrl) {
  invite = createInvite('Verification friend');
  // The link is opened from another page, the way a link in a message is: a full page load.
  // The script prints it for the default port; the app under test is on another.
  await page.goto(baseUrl);
  await readAppState(page);
  await page.goto(`${baseUrl}/invite#${invite.code}`);
  await page.locator('[data-access="invite"]').waitFor();
  // The address changes when the navigation that redeemed the code has finished.
  await page.waitForURL(`${baseUrl}/`);
  assertEqual(new URL(page.url()).pathname, '/', 'path after redeeming');
  assertEqual(await page.locator('[data-invite-label]').innerText(), 'Verification friend', 'label');
  assertEqual(await page.locator('[data-invite-remaining]').innerText(), '20', 'left today');
  const state = await readAppState(page);
  assertEqual(state.ownKey.status, 'missing', 'own key status');
  const cookies = await page.context().cookies();
  assertEqual(
    cookies.map((cookie) => [cookie.name, cookie.httpOnly, cookie.sameSite]),
    [['mezcla_session', true, 'Lax']],
    'cookies',
  );
  await takeScreenshot(page, '3-invite-redeemed');
}

async function checkCodeNotInUrls(page) {
  assertEqual(page.url().includes(invite.code), false, 'code in the address bar');
  const withCode = requests.filter(
    (request) => request.url.includes(invite.code) || request.headers.includes(invite.code),
  );
  assertEqual(withCode, [], 'requests with the code in the URL or a header');
  const posts = requests.filter((request) => request.body.includes(invite.code));
  assertEqual(
    posts.map((request) => [request.method, new URL(request.url).pathname]),
    [['POST', '/invite']],
    'requests with the code in the body',
  );
  // Every entry of the tab's history, read from the browser without leaving the page.
  const urls = await page.evaluate(() => window.navigation.entries().map((entry) => entry.url));
  assertEqual(urls.length >= 3, true, `history entries read (${urls.length})`);
  assertEqual(
    urls.filter((url) => url.includes(invite.code) || url.includes('#')),
    [],
    'history entries with the code or any fragment',
  );
}

async function checkServerLog() {
  const log = readFileSync(SERVER_LOG, 'utf8');
  assertEqual(log.includes(invite.code), false, 'code in the server log');
  assertEqual(log.includes(WRONG_CODE), false, 'wrong code in the server log');
  assertEqual(/POST \/invite 303/.test(log), true, 'the log has the redeeming POST');
  assertEqual(/POST \/invite 400/.test(log), true, 'the log has the refused POST');
}

async function checkDatabase() {
  const invites = readDatabase(`select id, code_hash, label from invites where id = ${invite.id}`);
  assertEqual(invites.length, 1, 'invite rows');
  assertEqual(/^[0-9a-f]{64}$/.test(invites[0].code_hash), true, 'the stored hash is a SHA-256');
  const sessions = readDatabase('select data from sessions');
  assertEqual(
    sessions.map((session) => JSON.parse(session.data)[0]),
    [{ inviteId: invite.id }],
    'session data',
  );
  const everything = JSON.stringify([readDatabase('select * from invites'), sessions]);
  assertEqual(everything.includes(invite.code), false, 'code anywhere in the database');
}

async function checkSaveOwnKey(page, baseUrl) {
  await page.goto(baseUrl);
  await readAppState(page);
  await page.getByLabel('Anthropic API key').fill(OWN_KEY);
  await page.getByRole('button', { name: 'Save the key in this browser' }).click();
  await page.locator('[data-own-key="saved"]').waitFor();
  const expected = { status: 'saved', maskedKey: 'sk-ant-…WXYZ', errorMessage: '' };
  assertEqual((await readAppState(page)).ownKey, expected, 'own key state after saving');
  await page.reload();
  assertEqual((await readAppState(page)).ownKey, expected, 'own key state after a reload');
  assertEqual(await page.locator('[data-own-key-masked]').innerText(), 'sk-ant-…WXYZ', 'shown key');
  assertEqual((await page.content()).includes(OWN_KEY), false, 'the key in the page');
  assertEqual(
    await page.evaluate(() => window.localStorage.getItem('mezcla.anthropicApiKey')),
    OWN_KEY,
    'local storage',
  );
}

async function checkBoth(page) {
  const text = await page.locator('[data-own-key="saved"]').innerText();
  assertEqual(text.includes('the invite is used while it is active'), true, 'says invite is used');
  assertEqual(await page.locator('[data-access="invite"]').count(), 1, 'invite sections');
  await takeScreenshot(page, '4-invite-and-own-key');
}

async function checkLinkHeld(page, baseUrl) {
  const other = createInvite('Someone else');
  const postsBefore = requests.filter((request) => request.method === 'POST').length;
  await page.goto(`${baseUrl}/invite#${other.code}`);
  await page.waitForFunction(() => window.__app?.readState().redeemInviteForm?.hasHeldLinkCode);
  const state = (await readAppState(page)).redeemInviteForm;
  assertEqual(state.hasPostedLinkCode, false, 'posted by itself');
  assertEqual(await page.getByLabel('Invite code').inputValue(), other.code, 'code in the field');
  assertEqual(new URL(page.url()).hash, '', 'fragment in the address bar');
  assertEqual(
    await page.locator('[data-current-invite]').innerText(),
    'You are already using the invite for Verification friend. Redeeming another code replaces it.',
    'notice',
  );
  await takeScreenshot(page, '4b-link-held-with-an-invite');
  await page.goto(baseUrl);
  await readAppState(page);
  assertEqual(await page.locator('[data-invite-label]').innerText(), 'Verification friend', 'label');
  const postsAfter = requests.filter((request) => request.method === 'POST').length;
  assertEqual(postsAfter, postsBefore, 'POST requests made');
}

async function checkOtherFragment(page, baseUrl) {
  const postsBefore = requests.filter((request) => request.method === 'POST').length;
  await page.goto(`${baseUrl}/invite#top`);
  await readAppState(page);
  assertEqual(new URL(page.url()).hash, '#top', 'the fragment is left alone');
  assertEqual(await page.getByRole('alert').count(), 0, 'alerts');
  assertEqual(
    requests.filter((request) => request.method === 'POST').length,
    postsBefore,
    'POST requests made',
  );
  await page.goto(baseUrl);
  await readAppState(page);
}

async function checkRevoke(page) {
  execFileSync('pnpm', ['-s', 'invite:revoke', String(invite.id)], { cwd: ROOT, encoding: 'utf8' });
  await page.reload();
  await readAppState(page);
  assertEqual(await page.locator('[data-access="invite"]').count(), 0, 'invite sections');
  assertEqual(countSessions(), 0, 'session rows after the revocation');
  // A destroyed session leaves its cookie with no value: it names no row.
  const cookies = await page.context().cookies();
  assertEqual(
    cookies.map((cookie) => [cookie.name, cookie.value]),
    [['mezcla_session', '']],
    'cookies after the revocation',
  );
}

async function checkOwnKeyOnly(page) {
  const text = await page.locator('[data-own-key="saved"]').innerText();
  assertEqual(text.includes('You are using your own Anthropic API key'), true, 'says own key');
  await takeScreenshot(page, '5-own-key-after-revocation');
}

async function checkInvalidKey(page) {
  await page.getByRole('button', { name: 'Remove the key from this browser' }).click();
  await page.locator('[data-own-key="missing"]').waitFor();
  await page.getByLabel('Anthropic API key').fill('hunter2');
  await page.getByRole('button', { name: 'Save the key in this browser' }).click();
  await page.getByRole('alert').waitFor();
  assertEqual((await readAppState(page)).ownKey.status, 'missing', 'status');
  assertEqual(
    await page.evaluate(() => window.localStorage.length),
    0,
    'local storage entries',
  );
  await page.getByLabel('Anthropic API key').fill(OWN_KEY);
  await page.getByRole('button', { name: 'Save the key in this browser' }).click();
  await page.locator('[data-own-key="saved"]').waitFor();
}

async function checkRemoveOwnKey(page) {
  await page.getByRole('button', { name: 'Remove the key from this browser' }).click();
  await page.locator('[data-own-key="missing"]').waitFor();
  assertEqual(
    (await readAppState(page)).ownKey,
    { status: 'missing', maskedKey: '', errorMessage: '' },
    'own key state',
  );
  assertEqual(await page.evaluate(() => window.localStorage.length), 0, 'local storage entries');
  await page.reload();
  assertEqual((await readAppState(page)).ownKey.status, 'missing', 'status after a reload');
  assertEqual(await page.locator('[data-access="none"]').count(), 1, 'no-access paragraphs');
  await takeScreenshot(page, '6-no-access-after-revocation-and-removal');
}

async function checkKeyNotInRequests() {
  assertEqual(requests.length > 10, true, 'requests were recorded');
  const needles = [OWN_KEY, encodeURIComponent(OWN_KEY), OWN_KEY.slice(7, 30), 'hunter2'];
  const withKey = requests.filter((request) =>
    needles.some(
      (needle) =>
        request.url.includes(needle) ||
        request.headers.includes(needle) ||
        request.body.includes(needle),
    ),
  );
  assertEqual(withKey, [], `requests with the key, of ${requests.length}`);
  const log = readFileSync(SERVER_LOG, 'utf8');
  assertEqual(log.includes(OWN_KEY.slice(7, 30)), false, 'key in the server log');
  const origins = [...new Set(requests.map((request) => new URL(request.url).origin))];
  assertEqual(origins, [new URL(BASE_URL).origin], 'origins the page talked to');
}

async function checkPasteAndLeave(page, baseUrl) {
  const second = createInvite('Second friend', ['--quota', '3']);
  await page.goto(`${baseUrl}/invite`);
  await readAppState(page);
  await page.getByLabel('Invite code').fill(second.code);
  await page.getByRole('button', { name: 'Redeem' }).click();
  await page.locator('[data-access="invite"]').waitFor();
  assertEqual(await page.locator('[data-invite-label]').innerText(), 'Second friend', 'label');
  assertEqual(await page.locator('[data-invite-remaining]').innerText(), '3', 'left today');
  await page.getByRole('button', { name: 'Stop using this invite' }).click();
  await page.locator('[data-access="none"]').waitFor();
  assertEqual(await page.locator('[data-access="invite"]').count(), 0, 'invite sections');
  assertEqual(countSessions(), 0, 'session rows after leaving');
  // A destroyed session leaves its cookie with no value: it names no row.
  const cookies = await page.context().cookies();
  assertEqual(
    cookies.map((cookie) => [cookie.name, cookie.value]),
    [['mezcla_session', '']],
    'cookies after leaving',
  );
  // Leaving is not revoking: the invite still stands.
  const rows = readDatabase(`select revoked_at from invites where id = ${second.id}`);
  assertEqual(rows, [{ revoked_at: null }], 'the invite after leaving');
}

/** Runs `pnpm invite:create` the way the owner does and reads what it printed. */
function createInvite(label, extra = []) {
  const output = execFileSync('pnpm', ['-s', 'invite:create', label, ...extra], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const id = /^Invite (\d+) for/m.exec(output)?.[1];
  const code = /\/invite#([0-9a-f]{32})$/m.exec(output)?.[1];
  if (id === undefined || code === undefined) {
    throw new Error(`invite:create printed no id or link:\n${output}`);
  }
  return { id: Number(id), code };
}

function countSessions() {
  return readDatabase('select count(*) as count from sessions')[0].count;
}
