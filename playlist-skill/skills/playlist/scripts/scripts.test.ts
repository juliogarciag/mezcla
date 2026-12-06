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
    const recordDirectory = join(
      run.temporaryDirectory,
      (await readdir(run.temporaryDirectory))[0] ?? '',
    );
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
      input: JSON.stringify({ name: 'Revised', songs: [{ title: 'One', artist: 'Two' }] }),
    });
    const list = await readFirstList(pageUrl);
    const stop = await runScriptFile('preview.mjs', { ...run, args: ['--stop'], input: '' });
    const again = await runScriptFile('preview.mjs', { ...run, args: ['--stop'], input: '' });

    expect(second.stderr).toBe('');
    expect(JSON.parse(second.stdout)).toEqual({
      pageUrl,
      songCount: 1,
      clipCount: 0,
      isStarted: false,
      openPageCount: 0,
      isOpened: false,
    });
    expect(list).toContain('"name":"Revised"');
    expect(stop).toEqual({ exitCode: 0, stdout: '{\n  "isStopped": true\n}\n', stderr: '' });
    expect(again).toEqual({ exitCode: 0, stdout: '{\n  "isStopped": false\n}\n', stderr: '' });
    await expect(fetch(pageUrl)).rejects.toThrow();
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
    const usage =
      'preview.mjs takes --no-open, --stop, --port <n> and --idle-seconds <n>: the list goes on standard input.\n';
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
      expect([args, result]).toEqual([args, { exitCode: 1, stdout: '', stderr: usage }]);
    }
    expect(await readdir(run.temporaryDirectory)).toEqual([]);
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

const PREVIEW_INPUT = JSON.stringify({
  name: 'Sunday, slowly',
  songs: [
    {
      title: 'Halo',
      artist: 'Beyoncé',
      match: { id: '1', title: 'Halo <b>', artist: 'Beyoncé', previewUrl: CLIP_URL },
    },
    { title: 'Missing', artist: 'Nobody', match: null },
  ],
});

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
