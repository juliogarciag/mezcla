import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { readPreviewRecord } from './lib/preview-record.mjs';

// The scripts as a person or Claude runs them, up to the point where they would reach Apple: a
// config folder made for the test holds no key, so none of them gets that far.
describe('the scripts, run with no config', () => {
  it.each(['connect.mjs', 'check.mjs'])(
    '%s creates the files to fill in, says what goes in each and prints nothing else',
    async (script) => {
      const configDirectory = join(await mkdtemp(join(tmpdir(), 'mezcla-run-')), 'mezcla');

      const run = await runScriptFile(script, { configDirectory, args: ['--no-open'], input: '' });

      expect(run.exitCode).toBe(1);
      expect(run.stdout).toBe('');
      expect(run.stderr).toContain('Mezcla is not set up yet');
      expect(run.stderr).toContain(join(configDirectory, 'config.jsonc'));
      expect(run.stderr).toContain(join(configDirectory, 'private-key.p8'));
      expect(run.stderr).toContain('Paste your Team ID and your Key ID');
      expect((await readdir(configDirectory)).sort()).toEqual(['config.jsonc', 'private-key.p8']);
      expect((await stat(join(configDirectory, 'private-key.p8'))).mode & 0o777).toBe(0o600);

      const again = await runScriptFile(script, {
        configDirectory,
        args: ['--no-open'],
        input: '',
      });
      expect(again.exitCode).toBe(1);
      expect(again.stderr).toContain('is not filled in yet');
      expect(again.stderr).not.toContain('were created for you');
    },
  );

  it('search.mjs and save.mjs check their input before anything else, with no stack', async () => {
    const configDirectory = join(await mkdtemp(join(tmpdir(), 'mezcla-run-')), 'mezcla');

    const search = await runScriptFile('search.mjs', { configDirectory, args: [], input: 'nope' });
    const save = await runScriptFile('save.mjs', {
      configDirectory,
      args: [],
      input: '{ "name": "x", "trackIds": ["../a"] }',
    });

    expect(search).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'The songs are not valid JSON. Give an array of { "title", "artist" }.\n',
    });
    expect(save.exitCode).toBe(1);
    expect(save.stderr).toBe('Track 1 is not a catalog id: use the "id" search.mjs gave.\n');
  });

  it('add.mjs checks its input before anything else, with no stack, and opens no path', async () => {
    const configDirectory = join(await mkdtemp(join(tmpdir(), 'mezcla-run-')), 'mezcla');

    const unreadable = await runScriptFile('add.mjs', { configDirectory, args: [], input: 'nope' });
    const outside = await runScriptFile('add.mjs', {
      configDirectory,
      args: [],
      input: '{ "playlistId": "p.a/../../x", "trackIds": ["1"] }',
    });
    // A path on its command line is not its input: what is piped in is, and it is checked.
    const withPath = await runScriptFile('add.mjs', {
      configDirectory,
      args: [fileURLToPath(import.meta.url)],
      input: '{ "name": "Sunday", "trackIds": [] }',
    });
    expect(unreadable).toEqual({
      exitCode: 1,
      stdout: '',
      stderr:
        'The addition is not valid JSON. Give { "playlistId", "trackIds" } or { "name", "trackIds" }.\n',
    });
    expect(outside.stderr).toBe(
      '"playlistId" is not a playlist\'s id: use the "playlistId" save.mjs printed.\n',
    );
    expect(withPath.stderr).toBe('"trackIds" is a list of 1 to 300 catalog ids from search.mjs.\n');
    // Nothing was read or made for input that is wrong.
    await expect(stat(configDirectory)).rejects.toThrow('ENOENT');

    // Input that is right gets as far as the config, which a test's folder does not have.
    const unconfigured = await runScriptFile('add.mjs', {
      configDirectory,
      args: [],
      input: '{ "playlistId": "p.abc", "trackIds": ["1"] }',
    });

    expect(unconfigured.exitCode).toBe(1);
    expect(unconfigured.stdout).toBe('');
    expect(unconfigured.stderr).toContain('Mezcla is not set up yet');
  });

  it('a script takes no file to read: a path given to search.mjs is not opened', async () => {
    const configDirectory = join(await mkdtemp(join(tmpdir(), 'mezcla-run-')), 'mezcla');

    const run = await runScriptFile('search.mjs', {
      configDirectory,
      args: [fileURLToPath(import.meta.url)],
      input: '[]',
    });

    expect(run.stderr).toContain('Give an array of 1 to 100 songs');
  });
});

// The one script that needs no config: it shows what it is given on a page its own server serves.
// Each run here is the real thing but for the browser: a server process of its own, on a port
// the system picks, found again through the record under a temporary folder made for the test.
describe('preview.mjs', () => {
  afterEach(async () => {
    for (const run of previewRuns.splice(0)) {
      await runScriptFile('preview.mjs', { ...run, args: ['--stop'], input: '' });
    }
  });

  it('starts the server, sends the list, prints where the page is, and leaves the config folder alone', async () => {
    const run = await makePreviewRun();

    const first = await runScriptFile('preview.mjs', { ...run, input: PREVIEW_INPUT });

    expect(first.stderr).toBe('');
    expect(first.exitCode).toBe(0);
    const report = JSON.parse(first.stdout) as { pageUrl: string };
    expect(report).toEqual({
      pageUrl: report.pageUrl,
      songCount: 2,
      clipCount: 1,
      mentionCount: 2,
      revision: 1,
      isStarted: true,
      openPageCount: 0,
      isOpened: false,
    });
    expect(report.pageUrl).toMatch(/^http:\/\/localhost:\d+\/$/);
    // The server outlived the command that started it, and serves the page and the list.
    const page = await fetch(report.pageUrl);
    expect(await page.text()).toContain('<script src="/preview.js"></script>');
    const list = await readFirstList(report.pageUrl);
    expect(list).toContain('"name":"Sunday, slowly"');
    expect(list).toContain('"title":"Halo <b>"');
    expect(list).toContain(`"clipUrl":"${CLIP_URL}"`);
    await expect(stat(run.configDirectory)).rejects.toThrow('ENOENT');
    // Where the server is, is on record under the temporary folder, for the user only.
    const recordDirectory = await findRecordDirectory(run);
    expect((await stat(recordDirectory)).mode & 0o777).toBe(0o700);
    expect(await readdir(recordDirectory)).toEqual(['server.json']);
    const record = await readPreviewRecord(recordDirectory);
    expect(first.stdout).not.toContain(record?.key);
  });

  it('sends the next list to the server that runs, and stops it when asked', async () => {
    const run = await makePreviewRun();
    const first = await runScriptFile('preview.mjs', { ...run, input: PREVIEW_INPUT });
    const pageUrl = (JSON.parse(first.stdout) as { pageUrl: string }).pageUrl;

    const second = await runScriptFile('preview.mjs', {
      ...run,
      input: JSON.stringify({
        name: 'Revised',
        songs: [{ title: 'One', artist: 'Two' }],
        mentions: [
          { title: 'Three', artist: 'Four', match: { id: '9', title: 'Three', artist: 'Four' } },
        ],
      }),
    });
    const list = await readFirstList(pageUrl);
    const stop = await runScriptFile('preview.mjs', { ...run, args: ['--stop'], input: '' });
    const again = await runScriptFile('preview.mjs', { ...run, args: ['--stop'], input: '' });

    expect(second.stderr).toBe('');
    expect(JSON.parse(second.stdout)).toEqual({
      pageUrl,
      songCount: 1,
      clipCount: 0,
      mentionCount: 1,
      revision: 2,
      isStarted: false,
      openPageCount: 0,
      isOpened: false,
    });
    expect(list).toContain('"name":"Revised"');
    expect(stop).toEqual({ exitCode: 0, stdout: '{\n  "isStopped": true\n}\n', stderr: '' });
    expect(again).toEqual({ exitCode: 0, stdout: '{\n  "isStopped": false\n}\n', stderr: '' });
    await expect(fetch(pageUrl)).rejects.toThrow();
  });

  it('shows a list with no mentions, as search.mjs alone gives one', async () => {
    const run = await makePreviewRun();

    const result = await runScriptFile('preview.mjs', {
      ...run,
      input: JSON.stringify({ name: 'Sunday, slowly', songs: SONGS }),
    });

    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      songCount: 2,
      clipCount: 1,
      mentionCount: 0,
      revision: 1,
      isStarted: true,
    });
  });

  it('starts the server again after it stopped, and says so', async () => {
    const run = await makePreviewRun();
    await runScriptFile('preview.mjs', { ...run, input: PREVIEW_INPUT });
    await runScriptFile('preview.mjs', { ...run, args: ['--stop'], input: '' });

    const next = await runScriptFile('preview.mjs', { ...run, input: PREVIEW_INPUT });

    expect(next.stderr).toBe('');
    expect(JSON.parse(next.stdout)).toMatchObject({ isStarted: true, songCount: 2 });
  });

  it('takes nothing on its command line but its options: a path given to it is not opened', async () => {
    const run = await makePreviewRun();
    const refused = [
      ['--no-open', fileURLToPath(import.meta.url)],
      ['--port'],
      ['--port', '70000'],
      ['--port', '-1'],
      // Not a port only an administrator may take, and not the sign-in's.
      ['--port', '1023'],
      ['--port', '8791'],
      ['--idle-seconds', '0'],
      ['--idle-seconds', '1e3'],
      // Shorter than the 30 minutes, never longer.
      ['--idle-seconds', '1801'],
      ['--open'],
    ];

    for (const args of refused) {
      const result = await runScriptFile('preview.mjs', { ...run, args, input: PREVIEW_INPUT });
      expect([args, result]).toEqual([args, { exitCode: 1, stdout: '', stderr: USAGE }]);
    }
    expect(await readdir(run.temporaryDirectory)).toEqual([]);
  });

  it('takes --state or --stop alone: with another option or a path it is refused, and the path is not opened', async () => {
    const run = await makePreviewRun();
    const refused = [
      ['--state', '--stop'],
      ['--stop', '--state'],
      ['--state', '--no-open'],
      ['--no-open', '--state'],
      ['--stop', '--port', '0'],
      ['--state', '--state'],
      ['--state', fileURLToPath(import.meta.url)],
      ['--stop', fileURLToPath(import.meta.url)],
    ];

    for (const args of refused) {
      const result = await runScriptFile('preview.mjs', { ...run, args, input: PREVIEW_INPUT });
      expect([args, result]).toEqual([args, { exitCode: 1, stdout: '', stderr: USAGE }]);
    }
    // Nothing was looked for, started or stopped: not even the record's folder was made.
    expect(await readdir(run.temporaryDirectory)).toEqual([]);
  });

  it('--state says no server runs when none does, and starts none', async () => {
    const run = await makePreviewRun();

    const state = await runScriptFile('preview.mjs', { ...run, args: ['--state'], input: '' });
    const stop = await runScriptFile('preview.mjs', { ...run, args: ['--stop'], input: '' });

    expect(state).toEqual({ exitCode: 0, stdout: '{"isRunning":false}\n', stderr: '' });
    expect(stop).toEqual({ exitCode: 0, stdout: '{\n  "isStopped": false\n}\n', stderr: '' });
    // The folder a record would be in is there, with no record in it.
    expect(await readdir(await findRecordDirectory(run))).toEqual([]);
    await expect(stat(run.configDirectory)).rejects.toThrow('ENOENT');
  });

  it('--state prints the list as the page shows it on one line, and the next list names its revision once songs were swapped', async () => {
    const run = await makePreviewRun();
    const first = await runScriptFile('preview.mjs', { ...run, input: PREVIEW_INPUT });
    const pageUrl = (JSON.parse(first.stdout) as { pageUrl: string }).pageUrl;

    const sent = await runScriptFile('preview.mjs', { ...run, args: ['--state'], input: '' });
    const swapStatus = await sendSwap(pageUrl, {
      revision: 1,
      songPosition: 2,
      mentionPosition: 1,
    });
    const swapped = await runScriptFile('preview.mjs', { ...run, args: ['--state'], input: '' });
    const unread = await runScriptFile('preview.mjs', { ...run, input: PREVIEW_INPUT });
    const stale = await runScriptFile('preview.mjs', {
      ...run,
      input: JSON.stringify({ ...PREVIEW, revision: 1 }),
    });
    const revised = await runScriptFile('preview.mjs', {
      ...run,
      input: JSON.stringify({ ...PREVIEW, revision: 2 }),
    });
    const resent = await runScriptFile('preview.mjs', { ...run, args: ['--state'], input: '' });

    expect(sent.stderr).toBe('');
    expect(sent.exitCode).toBe(0);
    // One line, however long the list.
    expect(sent.stdout).toMatch(/^\{.*\}\n$/);
    expect(JSON.parse(sent.stdout)).toEqual({ isRunning: true, ...CURRENT_LIST });
    expect(swapStatus).toBe(204);
    expect(swapped.stderr).toBe('');
    expect(swapped.stdout).toMatch(/^\{.*\}\n$/);
    expect(JSON.parse(swapped.stdout)).toEqual({
      isRunning: true,
      revision: 2,
      name: 'Sunday, slowly',
      trackIds: ['1', '7'],
      songs: [
        {
          title: 'Halo <b>',
          artist: 'Beyoncé',
          id: '1',
          asked: 'Asked for: Halo by Beyoncé',
          replaced: null,
        },
        {
          title: 'Crazy in Love',
          artist: 'Beyoncé',
          id: '7',
          asked: null,
          replaced: { title: 'Missing', artist: 'Nobody', id: null, asked: null },
        },
      ],
      mentions: [
        { title: 'Missing', artist: 'Nobody', id: null, asked: null, wasInPlaylist: true },
        { title: 'Sweet Dreams', artist: 'Beyoncé', id: '8', asked: null, wasInPlaylist: false },
      ],
    });
    // In words, with no stack, and the swap is not undone.
    expect(unread).toEqual({
      exitCode: 1,
      stdout: '',
      stderr:
        'Songs were swapped on the page since the last list was sent. Run preview.mjs --state, revise the list it prints, and send it with the "revision" it prints.\n',
    });
    expect(stale).toEqual({
      exitCode: 1,
      stdout: '',
      stderr:
        'The list on the page is no longer the one of revision 1: it changed since it was read. Run preview.mjs --state again and revise the list it prints.\n',
    });
    expect(revised.stderr).toBe('');
    expect(JSON.parse(revised.stdout)).toEqual({
      pageUrl,
      songCount: 2,
      clipCount: 1,
      mentionCount: 2,
      revision: 3,
      // The same server took it: none was started for the lists it refused.
      isStarted: false,
      openPageCount: 0,
      isOpened: false,
    });
    expect(JSON.parse(resent.stdout)).toEqual({ isRunning: true, ...CURRENT_LIST, revision: 3 });
  });

  it('--state reads nothing from standard input and prints no key', async () => {
    const idle = await makePreviewRun();
    const run = await makePreviewRun();
    await runScriptFile('preview.mjs', { ...run, input: PREVIEW_INPUT });
    const unreadInput = JSON.stringify({ ...PREVIEW, name: 'Never read' });

    const withNoServer = await runScriptFile('preview.mjs', {
      ...idle,
      args: ['--state'],
      input: unreadInput,
    });
    const withServer = await runScriptFile('preview.mjs', {
      ...run,
      args: ['--state'],
      input: unreadInput,
    });
    const afterwards = await runScriptFile('preview.mjs', { ...run, args: ['--state'], input: '' });

    // A list on standard input starts no server and is not sent to the one that runs.
    expect(withNoServer).toEqual({ exitCode: 0, stdout: '{"isRunning":false}\n', stderr: '' });
    expect(await readdir(await findRecordDirectory(idle))).toEqual([]);
    expect(withServer.stderr).toBe('');
    expect(JSON.parse(withServer.stdout)).toEqual({ isRunning: true, ...CURRENT_LIST });
    expect(withServer.stdout).not.toContain('Never read');
    expect(afterwards.stdout).toBe(withServer.stdout);
    const record = await readPreviewRecord(await findRecordDirectory(run));
    expect(record?.key).toHaveLength(43);
    expect(withServer.stdout).not.toContain(record?.key);
  });

  it('checks its input with no stack, and starts no server for a list it cannot read', async () => {
    const run = await makePreviewRun();

    const result = await runScriptFile('preview.mjs', {
      ...run,
      input: '{ "name": "List", "songs": [] }',
    });
    const stop = await runScriptFile('preview.mjs', { ...run, args: ['--stop'], input: '' });

    expect(result).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'Give 1 to 300 "songs", each as search.mjs printed it.\n',
    });
    expect(JSON.parse(stop.stdout)).toEqual({ isStopped: false });
  });

  it('refuses a temporary folder inside the config folder, and writes nothing there', async () => {
    const configDirectory = await realpath(await mkdtemp(join(tmpdir(), 'mezcla-run-')));
    const temporaryDirectory = join(configDirectory, 'tmp');
    await mkdir(temporaryDirectory);

    const run = await runScriptFile('preview.mjs', {
      configDirectory,
      args: ['--no-open', '--port', '0'],
      input: PREVIEW_INPUT,
      environment: { TMPDIR: temporaryDirectory },
    });

    expect(run.exitCode).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('Set TMPDIR to another folder');
    expect(await readdir(temporaryDirectory)).toEqual([]);
    expect(await readdir(configDirectory)).toEqual(['tmp']);
  });
});

// The server's own process: preview.mjs starts it, with the key on its standard input.
describe('preview-server.mjs', () => {
  it('is not run by hand: without what preview.mjs gives it, or with a path, it says so in one line and ends', async () => {
    const run = await makePreviewRun();

    const byHand = await runScriptFile('preview-server.mjs', { ...run, args: [], input: '' });
    const withPath = await runScriptFile('preview-server.mjs', {
      ...run,
      args: [fileURLToPath(import.meta.url)],
      // All a server needs to start: it is the path that keeps it from starting.
      input: JSON.stringify({ key: 'k'.repeat(43), port: 0, idleSeconds: 5 }),
    });

    const problem = '{"problem":"preview-server.mjs is started by preview.mjs, not by hand."}\n';
    expect(byHand).toEqual({ exitCode: 1, stdout: problem, stderr: '' });
    expect(withPath).toEqual({ exitCode: 1, stdout: problem, stderr: '' });
    expect(await readdir(run.temporaryDirectory)).toEqual([]);
  });
});

// ---- Helpers ----

const CLIP_URL = 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview1/v4/halo.m4a';

const USAGE =
  'preview.mjs takes --no-open, --state, --stop, --port <n> and --idle-seconds <n>, and --state or --stop alone: the list goes on standard input.\n';

const SONGS = [
  {
    title: 'Halo',
    artist: 'Beyoncé',
    match: { id: '1', title: 'Halo <b>', artist: 'Beyoncé', previewUrl: CLIP_URL },
  },
  { title: 'Missing', artist: 'Nobody', match: null },
];
const PREVIEW = {
  name: 'Sunday, slowly',
  songs: SONGS,
  // As many as the songs, each with a match: what the page may swap in.
  mentions: [
    {
      title: 'Crazy in Love',
      artist: 'Beyoncé',
      match: { id: '7', title: 'Crazy in Love', artist: 'Beyoncé' },
    },
    {
      title: 'Sweet Dreams',
      artist: 'Beyoncé',
      match: { id: '8', title: 'Sweet Dreams', artist: 'Beyoncé', previewUrl: CLIP_URL },
    },
  ],
};
const PREVIEW_INPUT = JSON.stringify(PREVIEW);
// What `preview.mjs --state` prints of that list as it was sent first, with nothing swapped.
const CURRENT_LIST = {
  revision: 1,
  name: 'Sunday, slowly',
  trackIds: ['1'],
  songs: [
    {
      title: 'Halo <b>',
      artist: 'Beyoncé',
      id: '1',
      asked: 'Asked for: Halo by Beyoncé',
      replaced: null,
    },
    { title: 'Missing', artist: 'Nobody', id: null, asked: null, replaced: null },
  ],
  mentions: [
    { title: 'Crazy in Love', artist: 'Beyoncé', id: '7', asked: null, wasInPlaylist: false },
    { title: 'Sweet Dreams', artist: 'Beyoncé', id: '8', asked: null, wasInPlaylist: false },
  ],
};

interface PreviewRun {
  configDirectory: string;
  temporaryDirectory: string;
  args: string[];
  environment: Record<string, string>;
}

// Every run that may have left a server: each is stopped when its test ends.
const previewRuns: PreviewRun[] = [];

// What a preview.mjs run takes to be on its own: a config folder that is never made, and a
// temporary folder for its record. No browser, and any free port.
async function makePreviewRun(): Promise<PreviewRun> {
  const configDirectory = join(await mkdtemp(join(tmpdir(), 'mezcla-run-')), 'mezcla');
  const temporaryDirectory = await realpath(await mkdtemp(join(tmpdir(), 'mezcla-run-tmp-')));
  const run = {
    configDirectory,
    temporaryDirectory,
    // A server a stopped test run left behind is gone in a minute.
    args: ['--no-open', '--port', '0', '--idle-seconds', '60'],
    environment: { TMPDIR: temporaryDirectory },
  };
  previewRuns.push(run);
  return run;
}

// Where a run's record is: the one folder preview.mjs made under the run's temporary folder.
async function findRecordDirectory(run: PreviewRun): Promise<string> {
  return join(run.temporaryDirectory, (await readdir(run.temporaryDirectory))[0] ?? '');
}

// A swap made as the page makes one: it opens the stream, reads the ticket the server gives its
// page there, and sends the three numbers with it, from the server's own origin. The status the
// server answered.
async function sendSwap(
  pageUrl: string,
  swap: { revision: number; songPosition: number; mentionPosition: number },
): Promise<number> {
  const controller = new AbortController();
  const stream = await fetch(new URL('/events', pageUrl), { signal: controller.signal });
  const reader = stream.body?.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  let ticket: string | null = null;
  while (reader !== undefined && ticket === null) {
    const chunk = await reader.read();
    if (chunk.done) {
      break;
    }
    text += chunk.value;
    const data = /event: ticket\ndata: (.*)\n\n/.exec(text)?.[1];
    ticket = data === undefined ? null : (JSON.parse(data) as string);
  }
  const response = await fetch(new URL('/swap', pageUrl), {
    method: 'POST',
    headers: {
      Origin: new URL(pageUrl).origin,
      'Content-Type': 'application/json',
      'X-Mezcla-Preview-Ticket': ticket ?? '',
    },
    body: JSON.stringify(swap),
  });
  await response.text();
  controller.abort();
  await reader?.cancel().catch(() => {});
  return response.status;
}

// The list a page gets when it opens: the first event of the server's stream.
async function readFirstList(pageUrl: string): Promise<string> {
  const controller = new AbortController();
  const response = await fetch(new URL('/events', pageUrl), { signal: controller.signal });
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  while (reader !== undefined && !/event: list\n.*\n\n/.test(text)) {
    const chunk = await reader.read();
    if (chunk.done) {
      break;
    }
    text += chunk.value;
  }
  controller.abort();
  await reader?.cancel().catch(() => {});
  return text;
}

interface ScriptRun {
  exitCode: number | string | null;
  stdout: string;
  stderr: string;
}

function runScriptFile(
  script: string,
  options: {
    configDirectory: string;
    args: string[];
    input: string;
    environment?: Record<string, string>;
  },
): Promise<ScriptRun> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [fileURLToPath(new URL(script, import.meta.url)), ...options.args],
      {
        env: {
          ...process.env,
          ...options.environment,
          MEZCLA_CONFIG_DIR: options.configDirectory,
        },
      },
      (error, stdout, stderr) => {
        resolve({ exitCode: error === null ? 0 : (error.code ?? null), stdout, stderr });
      },
    );
    child.stdin?.end(options.input);
  });
}
