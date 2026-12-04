/**
 * Against `wrangler dev` WITHOUT MEZCLA_BUILD=development, which serves the production browser
 * bundle: the page still hydrates, and the debug handle does not exist.
 */
import { assertEqual, runVerification, takeScreenshot } from './harness.mjs';

await runVerification({
  baseUrl: process.env.BASE_URL,
  checks: [
    { name: 'the production bundle hydrates the click counter', run: checkHydration },
    { name: 'window.__app does not exist in the production bundle', run: checkNoDebugHandle },
  ],
});

async function checkHydration(page, baseUrl) {
  await page.goto(baseUrl);
  const button = page.getByRole('button', { name: 'Count in the browser' });
  await button.click();
  await button.click();
  // No debug handle here, so the page is all there is to read.
  await page.waitForFunction(
    () => document.querySelector('output[data-click-count]').textContent === '2',
  );
  await takeScreenshot(page, 'production-bundle-after-two-clicks');
}

async function checkNoDebugHandle(page) {
  assertEqual(await page.evaluate(() => typeof window.__app), 'undefined', 'typeof window.__app');
}
