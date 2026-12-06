#!/usr/bin/env node
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { getConfigDirectory } from './lib/config.mjs';
import {
  isPreviewKey,
  isPreviewPort,
  isServerId,
  openRecordDirectory,
} from './lib/preview-record.mjs';
import { runPreviewServer } from './lib/preview-session.mjs';
import { readInput } from './lib/script.mjs';

/**
 * A preview page's server, as a process of its own, one a playlist. `preview.mjs` starts it and
 * nobody else runs it: it takes `{ key, id, port, idleSeconds }` on standard input, writes one
 * line of JSON once it listens, and goes on until no list and no swap has come for `idleSeconds`,
 * or until `preview.mjs --stop --page <page>`. It reads no config and asks Apple nothing.
 */

const BY_HAND_PROBLEM = 'preview-server.mjs is started by preview.mjs, not by hand.';

async function runServer() {
  // Nothing on its command line: what it is started with comes on standard input only.
  const hasArguments = process.argv.length > 2;
  if (hasArguments) {
    throw new Error(BY_HAND_PROBLEM);
  }
  const start = readStart(await readInput());
  const recordDirectory = await openRecordDirectory({
    temporaryDirectory: tmpdir(),
    keptOutDirectories: [getConfigDirectory(), fileURLToPath(new URL('../../..', import.meta.url))],
    userId: process.getuid?.() ?? null,
  });
  const ready = await runPreviewServer({ start, recordDirectory });
  console.log(JSON.stringify({ port: ready.port, hasEarlierRecord: ready.hasEarlierRecord }));
  await ready.server.stopped;
}

/**
 * @param {string} text
 * @returns {import('./lib/preview-session.mjs').ServerStart}
 */
function readStart(text) {
  let start;
  try {
    start = JSON.parse(text);
  } catch {
    start = null;
  }
  // The ports preview.mjs may ask for: any free one, or one a program may take.
  const isPortAllowed = start?.port === 0 || isPreviewPort(start?.port);
  const isStart =
    isPreviewKey(start?.key) &&
    isServerId(start.id) &&
    isPortAllowed &&
    Number.isInteger(start.idleSeconds) &&
    start.idleSeconds > 0;
  if (!isStart) {
    throw new Error(BY_HAND_PROBLEM);
  }
  return { key: start.key, id: start.id, port: start.port, idleSeconds: start.idleSeconds };
}

try {
  await runServer();
  process.exit(0);
} catch (error) {
  // Its one reader is preview.mjs, which reads this line and says it in its own words.
  const problem = error instanceof Error ? error.message : 'The preview server failed.';
  console.log(JSON.stringify({ problem }));
  process.exit(1);
}
