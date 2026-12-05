import {
  API_URL,
  fetchStorefront,
  readAppleErrors,
  requestAppleMusic,
} from './apple-music-api.mjs';
import { searchSongs } from './catalog-search.mjs';
import { findFolderId } from './library.mjs';

/**
 * Whether Apple accepts the key and the stored sign-in from a script. Every line it reports is
 * safe to paste anywhere: counts, dates and Apple's own error text, never a token.
 */

const MILLISECONDS_IN_DAY = 24 * 60 * 60 * 1000;
const TIMEOUT_MILLISECONDS = 30 * 1000;

/**
 * Whether Apple accepts the developer token by itself, on a request that needs no sign-in.
 * `isRefused` is Apple saying no to the token: the Team ID, the Key ID or the key is not one it
 * takes for MusicKit. Any other failure says nothing about the key.
 * @param {{ developerToken: string, fetchApple: typeof fetch }} options
 * @returns {Promise<{ isAccepted: boolean, isRefused: boolean, line: string }>}
 */
export async function checkDeveloperToken(options) {
  const name = 'The developer token alone (GET /v1/storefronts/us)';
  let response;
  try {
    response = await options.fetchApple(new URL('/v1/storefronts/us', API_URL), {
      headers: { Authorization: `Bearer ${options.developerToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
    });
  } catch {
    return { isAccepted: false, isRefused: false, line: `${name}: Apple could not be reached.` };
  }
  const errors = response.ok ? '' : await readAppleErrors(response);
  const errorText = errors === '' ? '' : ` (${errors})`;
  return {
    isAccepted: response.ok,
    isRefused: response.status === 401 || response.status === 403,
    line: `${name}: status ${response.status}${errorText}`,
  };
}

/**
 * Tries what the skill does with a sign-in, reading only: the storefront, a catalog search, the
 * library and its folders.
 * @param {object} options
 * @param {import('./apple-music-api.mjs').AppleMusicSession} options.session
 * @param {number} options.connectedAt When the sign-in was stored, in milliseconds.
 * @param {number} options.timestamp Now, in milliseconds.
 * @returns {Promise<{ isWorking: boolean, lines: string[] }>}
 */
export async function checkSignIn(options) {
  const session = options.session;
  const days = (options.timestamp - options.connectedAt) / MILLISECONDS_IN_DAY;
  // Apple gives a sign-in no end date, so its age is what there is to go by.
  const lines = [
    `Signed in ${days.toFixed(1)} days ago (${new Date(options.connectedAt).toISOString()}).`,
  ];

  const storefront = await runStep({
    lines,
    name: 'Your storefront',
    runWork: () => fetchStorefront(session),
    summarizeAnswer: (id) => id,
  });
  if (storefront === undefined) {
    lines.push('The sign-in does not work from a script.');
    return { isWorking: false, lines };
  }
  const search = await runStep({
    lines,
    name: 'A catalog search',
    runWork: async () => {
      const song = { title: 'Billie Jean', artist: 'Michael Jackson' };
      const [result] = await searchSongs(session, storefront, [song]);
      if (result?.problem !== undefined) {
        throw new Error(result.problem);
      }
      return result?.match ?? null;
    },
    summarizeAnswer: (match) =>
      match === null ? 'answered, with no song' : `found ${match.title} by ${match.artist}`,
  });
  const library = await runStep({
    lines,
    name: 'Your library',
    runWork: () => requestAppleMusic(session, '/v1/me/library/playlists?limit=1'),
    summarizeAnswer: () => 'answered',
  });
  const folder = await runStep({
    lines,
    name: 'The mezcla folder',
    runWork: () => findFolderId(session),
    summarizeAnswer: (id) => (id === null ? 'not there yet: the first save creates it' : 'found'),
  });

  const isWorking = [search, library, folder].every((answer) => answer !== undefined);
  lines.push(
    isWorking
      ? 'The sign-in works from a script: Apple answered the catalog and the library.'
      : 'The sign-in does not fully work from a script: see the lines above.',
  );
  return { isWorking, lines };
}

/**
 * Runs one step and adds the line that reports it. Returns the step's answer, or undefined when
 * it failed.
 * @template Answer
 * @param {object} step
 * @param {string[]} step.lines
 * @param {string} step.name
 * @param {() => Promise<Answer>} step.runWork
 * @param {(answer: Answer) => string} step.summarizeAnswer
 * @returns {Promise<Answer | undefined>}
 */
async function runStep(step) {
  try {
    const answer = await step.runWork();
    step.lines.push(`${step.name}: ${step.summarizeAnswer(answer)}.`);
    return answer;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'It failed.';
    step.lines.push(`${step.name}: failed. ${reason}`);
    return undefined;
  }
}
