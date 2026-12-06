// Dry run for ticket 29: two playlists, two servers, as two sessions would run preview.mjs.
// Temporary MEZCLA_CONFIG_DIR and TMPDIR, --no-open --port 0, every server stopped at the end.
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(
  new URL('../../playlist-skill/skills/playlist/scripts/preview.mjs', import.meta.url),
);
const configDirectory = join(await mkdtemp(join(tmpdir(), 'mezcla-dry-config-')), 'mezcla');
const temporaryDirectory = await realpath(await mkdtemp(join(tmpdir(), 'mezcla-dry-tmp-')));
let failures = 0;

function run(args, input = '') {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [script, ...args],
      { env: { ...process.env, MEZCLA_CONFIG_DIR: configDirectory, TMPDIR: temporaryDirectory } },
      (error, stdout, stderr) => {
        const exitCode = error === null ? 0 : error.code;
        console.log(`$ preview.mjs ${args.join(' ')}${input === '' ? '' : '  < list'}`);
        console.log(`  exit ${exitCode}`);
        if (stdout !== '') console.log(`  stdout: ${stdout.trim().replaceAll('\n', '\n          ')}`);
        if (stderr !== '') console.log(`  stderr: ${stderr.trim()}`);
        resolve({ exitCode, stdout, stderr });
      },
    );
    child.stdin.end(input);
  });
}

function check(isTrue, what) {
  if (!isTrue) failures += 1;
  console.log(`${isTrue ? 'PASS' : 'FAIL'}  ${what}`);
}

async function swap(pageUrl, body) {
  const controller = new AbortController();
  const stream = await fetch(new URL('/events', pageUrl), { signal: controller.signal });
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  let ticket = null;
  while (ticket === null) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += chunk.value;
    const data = /event: ticket\ndata: (.*)\n\n/.exec(text)?.[1];
    ticket = data === undefined ? null : JSON.parse(data);
  }
  const response = await fetch(new URL('/swap', pageUrl), {
    method: 'POST',
    headers: {
      Origin: new URL(pageUrl).origin,
      'Content-Type': 'application/json',
      'X-Mezcla-Preview-Ticket': ticket ?? '',
    },
    body: JSON.stringify(body),
  });
  await response.text();
  controller.abort();
  await reader.cancel().catch(() => {});
  console.log(`(page ${pageUrl}) swap ${JSON.stringify(body)} -> ${response.status}`);
  return response.status;
}

const song = (id, title) => ({ title, artist: 'Somebody', match: { id, title, artist: 'Somebody' } });
const sunday = {
  name: 'Sunday, slowly',
  songs: [song('1', 'One'), song('2', 'Two')],
  mentions: [song('3', 'Three'), song('4', 'Four')],
};
const monday = {
  name: 'Monday, fast',
  songs: [song('11', 'Eleven'), song('12', 'Twelve')],
  mentions: [song('13', 'Thirteen'), song('14', 'Fourteen')],
};
const start = ['--no-open', '--port', '0', '--idle-seconds', '120'];

console.log('# Session A sends its first list, then session B its own\n');
const a = JSON.parse((await run(start, JSON.stringify(sunday))).stdout);
const b = JSON.parse((await run(start, JSON.stringify(monday))).stdout);
check(a.isStarted && b.isStarted, 'each first list started a server of its own');
check(a.pageUrl !== b.pageUrl, `two ports: ${a.pageUrl} and ${b.pageUrl}`);
check(a.page !== b.page, `two pages: ${a.page} and ${b.page}`);

console.log('\n# A swap on each page\n');
check((await swap(a.pageUrl, { revision: 1, songPosition: 1, mentionPosition: 1 })) === 204, 'swap on A taken');
check((await swap(b.pageUrl, { revision: 1, songPosition: 2, mentionPosition: 2 })) === 204, 'swap on B taken');

console.log('\n# Each session reads its own state\n');
const stateA = JSON.parse((await run(['--state', '--page', a.page])).stdout);
const stateB = JSON.parse((await run(['--state', '--page', b.page])).stdout);
check(stateA.name === 'Sunday, slowly' && stateA.trackIds.join() === '3,2', "A's state: its list, its swap (3 in for 1)");
check(stateB.name === 'Monday, fast' && stateB.trackIds.join() === '11,14', "B's state: its list, its swap (14 in for 12)");

console.log('\n# A revises with the revision it read; B is untouched\n');
const revised = await run(['--no-open', '--page', a.page], JSON.stringify({ ...sunday, name: 'Sunday, revised', revision: stateA.revision }));
check(revised.exitCode === 0 && JSON.parse(revised.stdout).isStarted === false, "A's revised list went to A's server, none started");
const stateB2 = (await run(['--state', '--page', b.page])).stdout;
check(stateB2 === JSON.stringify(stateB) + '\n', "B's state is exactly as before");

console.log('\n# B sends a list that would undo its unread swap: refused by B, A untouched\n');
const unread = await run(['--no-open', '--page', b.page], JSON.stringify(monday));
check(unread.exitCode === 1 && unread.stderr.includes('Songs were swapped on the page'), "B's list without revision refused in words");
const stateA2 = JSON.parse((await run(['--state', '--page', a.page])).stdout);
check(stateA2.name === 'Sunday, revised' && stateA2.revision === 3, "A's state is still its revised list");

console.log('\n# --state and --stop that name no page are refused and reach nothing\n');
const bareStop = await run(['--stop']);
const bareState = await run(['--state']);
check(bareStop.exitCode === 1 && bareStop.stderr.startsWith('--stop needs --page'), '--stop alone refused');
check(bareState.exitCode === 1 && bareState.stderr.startsWith('--state needs --page'), '--state alone refused');
const wrongId = `${a.page.slice(0, -8)}${a.page.endsWith('0') ? '1' : '0'}${a.page.slice(-8, -1)}`;
const wrong = await run(['--stop', '--page', wrongId]);
check(JSON.parse(wrong.stdout).isStopped === false, `a page of A's port with another id (${wrongId}) stops nothing`);
check((await fetch(a.pageUrl)).status === 200 && (await fetch(b.pageUrl)).status === 200, 'both servers still serve their page');

console.log('\n# A stops its server; B goes on; then B stops\n');
check(JSON.parse((await run(['--stop', '--page', a.page])).stdout).isStopped === true, "A's server stopped");
check(await fetch(a.pageUrl).then(() => false, () => true), "A's port answers nothing");
check((await fetch(b.pageUrl)).status === 200, "B's server still serves");
const gone = await run(['--no-open', '--page', a.page], JSON.stringify(sunday));
check(gone.exitCode === 1 && gone.stderr.includes('is no longer served'), "a list for A's stopped page is refused in words, nothing started");
check(JSON.parse((await run(['--state', '--page', a.page])).stdout).isRunning === false, "A's state: isRunning false");
check(JSON.parse((await run(['--stop', '--page', b.page])).stdout).isStopped === true, "B's server stopped");
check(await fetch(b.pageUrl).then(() => false, () => true), "B's port answers nothing");

const recordFolder = join(temporaryDirectory, (await readdir(temporaryDirectory))[0]);
const records = (await readdir(recordFolder)).sort();
console.log(`\nrecords left (names only): ${records.join(', ')}`);
check(records.length === 2 && records.every((name) => /^server-\d+\.json$/.test(name)), 'one record a port, two in all');
check(await readdir(join(configDirectory, '..')).then((names) => names.length === 0), 'the config folder was never made');
console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
