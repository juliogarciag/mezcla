/**
 * What every verification script needs: a real browser on the running app, a record of what went
 * wrong in the page, the app's state, the local database, and a results file. A ticket's checks
 * go in verify.mjs; this file changes only when checks need something new from it.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect, isDeepStrictEqual } from 'node:util';

import { chromium } from 'playwright';

const PROOF_DIRECTORY = join(import.meta.dirname, 'proof');

/**
 * Runs each check in `options.checks` in order against the app at `options.baseUrl`, on one page
 * of one browser. A check is `{ name, run }`: `run(page, baseUrl)` throws when the app is wrong.
 * Writes proof/results.txt, prints it, and exits with 1 when a check failed.
 *
 * `options.expectedProblems` lists, as regular expressions, what the page will report as wrong
 * because a check asks for it: the browser logs an error for every response with a 4xx status,
 * so a check that posts a refused form names that line here. Each one must be reported once.
 */
export async function runVerification(options) {
  mkdirSync(PROOF_DIRECTORY, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const problems = watchPageProblems(page);
  const results = [];
  for (const check of options.checks) {
    results.push(await runCheck(check, page, options.baseUrl));
  }
  // What the page logged counts as a check of its own: no check passes over a refused script.
  results.push(summarizePageProblems(problems, options.expectedProblems ?? []));
  await browser.close();

  const failedCount = results.filter((result) => !result.isPassed).length;
  const lines = [
    ...results.map(buildResultLine),
    '',
    `${results.length - failedCount} of ${results.length} checks passed against ${options.baseUrl}`,
  ];
  writeFileSync(join(PROOF_DIRECTORY, 'results.txt'), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
  process.exitCode = failedCount > 0 ? 1 : 0;
}

/**
 * The app's state, through the debug handle of development builds (app/ui/public/entry.ts).
 * Assert on this, never on what the page happens to look like.
 */
export async function readAppState(page) {
  await page.waitForFunction(() => window.__app !== undefined);
  return page.evaluate(() => window.__app.readState());
}

/** The rows a SQL query returns from the local D1, the one `pnpm dev` runs on. */
export function readDatabase(sql) {
  const output = execFileSync(
    'pnpm',
    ['wrangler', 'd1', 'execute', 'mezcla', '--local', '--json', `--command=${sql}`],
    { cwd: findRepositoryRoot(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  return JSON.parse(output)[0].results;
}

/** Saves what the page shows to proof/<name>.png. */
export async function takeScreenshot(page, name) {
  await page.screenshot({ path: join(PROOF_DIRECTORY, `${name}.png`), fullPage: true });
}

export function assertEqual(actual, expected, label) {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(`${label}: expected ${inspect(expected)}, got ${inspect(actual)}`);
  }
}

async function runCheck(check, page, baseUrl) {
  try {
    await check.run(page, baseUrl);
    return { name: check.name, isPassed: true, detail: '' };
  } catch (error) {
    return { name: check.name, isPassed: false, detail: String(error) };
  }
}

/**
 * Collects what a page reports as wrong while the checks run: errors logged to the console (the
 * browser logs every script or style the content security policy refuses), uncaught exceptions,
 * and requests that failed.
 */
function watchPageProblems(page) {
  const problems = [];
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
  return problems;
}

function summarizePageProblems(problems, expectedProblems) {
  const unexpected = [...problems];
  const missing = [];
  for (const expected of expectedProblems) {
    const index = unexpected.findIndex((problem) => expected.test(problem));
    const isReported = index !== -1;
    if (isReported) {
      unexpected.splice(index, 1);
    } else {
      missing.push(`expected and not reported: ${expected}`);
    }
  }
  const suffix =
    expectedProblems.length === 0 ? '' : ` but the ${expectedProblems.length} expected`;
  return {
    name: `the page logged no errors, no content security policy violations, no failed requests${suffix}`,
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

/** The script runs from tools/verification-template/ or from a copy under .scratch/. */
function findRepositoryRoot() {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: import.meta.dirname,
    encoding: 'utf8',
  }).trim();
}
