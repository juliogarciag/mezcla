/**
 * The checks of one ticket, run against the real app in a real browser. Start the app first
 * (`PORT=<n> pnpm dev`, on another port than the one left running for the human), then:
 *
 *   BASE_URL=http://localhost:<n> node verify.mjs
 *
 * The checks below are the skeleton's own and pass as they are. In a copy, replace them with the
 * ticket's checklist: one check for each item, named the way the item reads.
 */
import {
  assertEqual,
  readAppState,
  readDatabase,
  runVerification,
  takeScreenshot,
} from './harness.mjs';

const BASE_URL = process.env.BASE_URL;
if (BASE_URL === undefined) {
  throw new Error('Set BASE_URL to the running app: BASE_URL=http://localhost:<n> node verify.mjs');
}

await runVerification({
  baseUrl: BASE_URL,
  checks: [
    { name: 'the home page is served and its browser code hydrates', run: checkHomePage },
    { name: 'the click counter counts in the browser', run: checkClickCounter },
    { name: 'the session button writes one session row to the local D1', run: checkSessionRow },
    { name: 'the running Worker refuses a cross-site POST with 403', run: checkCrossSitePost },
  ],
});

async function checkCrossSitePost(page, baseUrl) {
  const rowsBefore = readDatabase('select count(*) as count from sessions');
  const response = await fetch(`${baseUrl}/session-count`, {
    method: 'POST',
    headers: { 'Sec-Fetch-Site': 'cross-site' },
    redirect: 'manual',
  });
  assertEqual(response.status, 403, 'status of a cross-site POST');
  const rowsAfter = readDatabase('select count(*) as count from sessions');
  assertEqual(rowsAfter[0].count, rowsBefore[0].count, 'session rows after the refused POST');
}

async function checkHomePage(page, baseUrl) {
  const response = await page.goto(baseUrl);
  assertEqual(response.status(), 200, 'status of the home page');
  const state = await readAppState(page);
  assertEqual(state.clickCounter, { count: 0 }, 'click counter state after hydration');
  await takeScreenshot(page, 'home-page');
}

async function checkClickCounter(page) {
  const button = page.getByRole('button', { name: 'Count in the browser' });
  await button.click();
  await button.click();
  await button.click();
  const state = await readAppState(page);
  assertEqual(state.clickCounter, { count: 3 }, 'click counter state after three clicks');
  // What the user sees is what the state says.
  assertEqual(await button.locator('output').textContent(), '3', 'count shown in the button');
  await takeScreenshot(page, 'click-counter-after-three-clicks');
}

async function checkSessionRow(page) {
  const rowsBefore = readDatabase('select count(*) as count from sessions');
  await page.getByRole('button', { name: 'Count in the session' }).click();
  await page.locator('output[data-session-count]', { hasText: '1' }).waitFor();
  const rowsAfter = readDatabase('select count(*) as count from sessions');
  assertEqual(rowsAfter[0].count, rowsBefore[0].count + 1, 'session rows after the first press');

  await page.getByRole('button', { name: 'Count in the session' }).click();
  await page.locator('output[data-session-count]', { hasText: '2' }).waitFor();
  const newestRows = readDatabase('select data from sessions order by updated_at desc limit 1');
  assertEqual(JSON.parse(newestRows[0].data)[0], { count: 2 }, 'data of the newest session row');
  const rowsAtEnd = readDatabase('select count(*) as count from sessions');
  assertEqual(rowsAtEnd[0].count, rowsAfter[0].count, 'session rows after the second press');
  assertEqual(
    await page.locator('output[data-session-count]').textContent(),
    '2',
    'session count shown on the page',
  );
  await takeScreenshot(page, 'session-count-after-two-presses');
}
