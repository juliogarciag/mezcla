import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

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

// The one script that needs no config: it writes a page from what it is given.
describe('preview.mjs', () => {
  it('writes the page under the temporary folder, prints where, and leaves the config folder alone', async () => {
    const configDirectory = join(await mkdtemp(join(tmpdir(), 'mezcla-run-')), 'mezcla');
    const clipUrl = 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview1/v4/halo.m4a';
    const input = JSON.stringify({
      name: 'Sunday, slowly',
      songs: [
        {
          title: 'Halo',
          artist: 'Beyoncé',
          match: { id: '1', title: 'Halo <b>', artist: 'Beyoncé', previewUrl: clipUrl },
        },
        { title: 'Missing', artist: 'Nobody', match: null },
      ],
    });

    const run = await runScriptFile('preview.mjs', {
      configDirectory,
      args: ['--no-open'],
      input,
    });

    expect(run.stderr).toBe('');
    expect(run.exitCode).toBe(0);
    const report = JSON.parse(run.stdout) as { pagePath: string };
    expect(report).toEqual({
      pagePath: report.pagePath,
      songCount: 2,
      clipCount: 1,
      isOpened: false,
    });
    expect(dirname(dirname(report.pagePath))).toBe(await realpath(tmpdir()));
    const page = await readFile(report.pagePath, 'utf8');
    expect(page).toContain('<h1>Sunday, slowly</h1>');
    expect(page).toContain('Halo &lt;b&gt;');
    expect(page).toContain(`src="${clipUrl}"`);
    await expect(stat(configDirectory)).rejects.toThrow('ENOENT');
  });

  it('checks its input with no stack, and opens no path given on its command line', async () => {
    const configDirectory = join(await mkdtemp(join(tmpdir(), 'mezcla-run-')), 'mezcla');

    const run = await runScriptFile('preview.mjs', {
      configDirectory,
      args: ['--no-open', fileURLToPath(import.meta.url)],
      input: '{ "name": "List", "songs": [] }',
    });

    expect(run).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'Give 1 to 300 "songs", each as search.mjs printed it.\n',
    });
  });
});

// ---- Helpers ----

interface ScriptRun {
  exitCode: number | string | null;
  stdout: string;
  stderr: string;
}

function runScriptFile(
  script: string,
  options: { configDirectory: string; args: string[]; input: string },
): Promise<ScriptRun> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [fileURLToPath(new URL(script, import.meta.url)), ...options.args],
      { env: { ...process.env, MEZCLA_CONFIG_DIR: options.configDirectory } },
      (error, stdout, stderr) => {
        resolve({ exitCode: error === null ? 0 : (error.code ?? null), stdout, stderr });
      },
    );
    child.stdin?.end(options.input);
  });
}
