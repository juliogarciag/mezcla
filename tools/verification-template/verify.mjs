/**
 * The checks of one ticket, run against the real app in a real browser. Start the app first
 * (`PORT=<n> pnpm dev`, on another port than the one left running for the human), then:
 *
 *   BASE_URL=http://localhost:<n> node verify.mjs
 *
 * The checks below only show that the harness reaches the app, its state and its database; they
 * hold whatever the app's pages are. In a copy, replace them with the ticket's checklist: one
 * check for each item, named the way the item reads.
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
    { name: 'the home page is served and its browser code runs', run: checkHomePage },
    { name: 'the local D1 has the sessions table', run: checkDatabase },
  ],
});

async function checkHomePage(page, baseUrl) {
  const response = await page.goto(baseUrl);
  assertEqual(response.status(), 200, 'status of the home page');
  // The debug handle is set once the page has hydrated: reading it proves the bundle ran.
  const state = await readAppState(page);
  assertEqual(typeof state, 'object', 'type of the app state');
  await takeScreenshot(page, 'home-page');
}

async function checkDatabase() {
  const tables = readDatabase("select name from sqlite_master where name = 'sessions'");
  assertEqual(tables, [{ name: 'sessions' }], 'tables named sessions');
}
