#!/usr/bin/env node
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { getConfigDirectory } from './lib/config.mjs';
import { isPreviewKey, openRecordDirectory } from './lib/preview-record.mjs';
import { runPreviewServer } from './lib/preview-session.mjs';
import { readInput } from './lib/script.mjs';

/**
 * The preview page's server, as a process of its own. `preview.mjs` starts it and nobody else
 * runs it: it takes `{ key, port, idleSeconds }` on standard input, writes one line of JSON once
 * it listens (or once it has found a server already running), and goes on until no list has come
 * for `idleSeconds`, or until `preview.mjs --stop`. It reads no config and asks Apple nothing.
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
  const ready = await runPreviewServer({ start, recordDirectory, wait });
  console.log(JSON.stringify({ port: ready.port, isAlreadyRunning: ready.isAlreadyRunning }));
  if (ready.server !== null) {
    await ready.server.stopped;
  }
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
  const isStart =
    isPreviewKey(start?.key) &&
    Number.isInteger(start.port) &&
    Number.isInteger(start.idleSeconds) &&
    start.idleSeconds > 0;
  if (!isStart) {
    throw new Error(BY_HAND_PROBLEM);
  }
  return { key: start.key, port: start.port, idleSeconds: start.idleSeconds };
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
