import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  __testing__,
  ConfigError,
  getConfigDirectory,
  readConfig,
  readPrivateKey,
  writeSetupFiles,
  readPreviewBrowser,
} from './config.mjs';

describe('getConfigDirectory', () => {
  it('is outside any repository, and MEZCLA_CONFIG_DIR moves it', () => {
    expect(getConfigDirectory({})).toMatch(/\/\.config\/mezcla$/);
    expect(getConfigDirectory({ MEZCLA_CONFIG_DIR: '/somewhere/else' })).toBe('/somewhere/else');
    expect(getConfigDirectory({ MEZCLA_CONFIG_DIR: '' })).toMatch(/\/\.config\/mezcla$/);
  });
});

describe('writeSetupFiles', () => {
  it('writes a commented config and an empty key file, for the user only', async () => {
    const configDirectory = join(await makeDirectory(), 'mezcla');

    const files = await writeSetupFiles(configDirectory);

    expect(files).toEqual({
      configPath: getConfigPath(configDirectory),
      privateKeyPath: getPrivateKeyPath(configDirectory),
    });
    expect((await stat(configDirectory)).mode & 0o777).toBe(0o700);
    expect((await stat(files.configPath)).mode & 0o777).toBe(0o600);
    expect((await stat(files.privateKeyPath)).mode & 0o777).toBe(0o600);
    expect(await readFile(files.configPath, 'utf8')).toContain('// 1. Your Team ID');
    expect(await readFile(files.privateKeyPath, 'utf8')).toBe('');
  });

  it('leaves what someone filled in as it is', async () => {
    const configDirectory = await makeDirectory();
    await writeFile(getConfigPath(configDirectory), 'filled in');
    await writeFile(getPrivateKeyPath(configDirectory), 'pasted key');

    await writeSetupFiles(configDirectory);

    expect(await readFile(getConfigPath(configDirectory), 'utf8')).toBe('filled in');
    expect(await readFile(getPrivateKeyPath(configDirectory), 'utf8')).toBe('pasted key');
  });
});

describe('readConfig', () => {
  it('reads the template once its two ids are pasted, with the key next to it', async () => {
    const configDirectory = await makeDirectory();
    const files = await writeSetupFiles(configDirectory);
    const template = await readFile(files.configPath, 'utf8');
    await writeFile(
      files.configPath,
      template.replace('PASTE_TEAM_ID', 'TEAM123456').replace('PASTE_KEY_ID', 'KEY1234567'),
    );

    expect(await readConfig(configDirectory)).toEqual({
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      privateKeyPath: files.privateKeyPath,
    });
  });

  it('reads comments, trailing commas and a key kept somewhere else', async () => {
    const configDirectory = await makeConfigDirectory(`{
      /* a block
         comment */
      "teamId": "TEAM123456", // not a comment inside a string: "//"
      "keyId": "KEY1234567",
      "privateKeyPath": "/keys/Auth//Key \\" }.p8",
    }`);

    expect(await readConfig(configDirectory)).toEqual({
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      privateKeyPath: '/keys/Auth//Key " }.p8',
    });
  });

  it('starts a key path that starts nowhere at the config folder, and ~ at home', async () => {
    const relative = await makeConfigDirectory(
      '{ "teamId": "TEAM123456", "keyId": "KEY1234567", "privateKeyPath": "keys/AuthKey.p8" }',
    );
    const home = await makeConfigDirectory(
      '{ "teamId": "TEAM123456", "keyId": "KEY1234567", "privateKeyPath": "~/AuthKey.p8" }',
    );

    expect((await readConfig(relative)).privateKeyPath).toBe(join(relative, 'keys/AuthKey.p8'));
    expect((await readConfig(home)).privateKeyPath).toBe(join(homedir(), 'AuthKey.p8'));
  });

  it('says the app is not set up only when there is no config', async () => {
    const configDirectory = await makeDirectory();
    const missing = await readFailure(readConfig(configDirectory));
    expect(missing.kind).toBe('missing');
    expect(missing.message).toContain(getConfigPath(configDirectory));

    // A folder where the file should be: there, and not a config.
    await mkdir(getConfigPath(configDirectory));
    const unreadable = await readFailure(readConfig(configDirectory));
    expect(unreadable.kind).toBe('malformed');
    expect(unreadable.message).toContain('could not be opened');
  });

  it('refuses a list, and reads past a byte-order mark', async () => {
    const list = await makeConfigDirectory('[]');
    expect((await readFailure(readConfig(list))).message).toContain('it is not a JSON object');

    const marked = await makeConfigDirectory(
      '\uFEFF{ "teamId": "TEAM123456", "keyId": "KEY1234567" }',
    );
    expect((await readConfig(marked)).teamId).toBe('TEAM123456');
  });

  it('says the template is not filled in yet', async () => {
    const configDirectory = await makeDirectory();
    await writeSetupFiles(configDirectory);

    const failure = await readFailure(readConfig(configDirectory));

    expect(failure.kind).toBe('malformed');
    expect(failure.message).toContain('"teamId" still holds the placeholder');
    expect(failure.message).toContain('"keyId" still holds the placeholder');
  });

  it('says which fields are wrong, without repeating what they hold', async () => {
    const configDirectory = await makeConfigDirectory(
      '{ "teamId": "secret-team", "keyId": 12, "privateKeyPath": 5 }',
    );

    const failure = await readFailure(readConfig(configDirectory));

    expect(failure.kind).toBe('malformed');
    expect(failure.message).toContain('"teamId" is not 10 capitals and digits');
    expect(failure.message).toContain('"keyId" is not 10 capitals and digits');
    expect(failure.message).toContain('"privateKeyPath" is not a path');
    expect(failure.message).not.toContain('secret-team');
  });

  it('refuses a file that is not JSON, without repeating it', async () => {
    const configDirectory = await makeConfigDirectory('teamId = SECRETTEAM');

    const failure = await readFailure(readConfig(configDirectory));

    expect(failure.message).toContain('cannot be read');
    expect(failure.message).not.toContain('SECRETTEAM');
  });
});

describe('readPreviewBrowser', () => {
  it('is Safari unless the config says the default browser, with the template uncommented', async () => {
    const configDirectory = join(await makeDirectory(), 'mezcla');
    const files = await writeSetupFiles(configDirectory);
    const template = await readFile(files.configPath, 'utf8');

    const untouched = await readPreviewBrowser(configDirectory);
    await writeFile(
      files.configPath,
      template.replace('// , "previewBrowser": "default"', ', "previewBrowser": "default"'),
    );
    const chosen = await readPreviewBrowser(configDirectory);

    expect(template).toContain('// , "previewBrowser": "default"');
    expect(untouched).toBe('safari');
    expect(chosen).toBe('default');
  });

  it('is Safari, with no failure and nothing written, when there is no config or it cannot be read', async () => {
    const missing = join(await makeDirectory(), 'mezcla');
    const configDirectory = await makeDirectory();
    const unreadable = ['{ "previewBrowser": ', 'null', '[]', '{ "previewBrowser": "chrome" }'];
    unreadable.push('{ "previewBrowser": ["default"] }');

    expect(await readPreviewBrowser(missing)).toBe('safari');
    await expect(stat(missing)).rejects.toThrow('ENOENT');
    for (const text of unreadable) {
      await writeFile(getConfigPath(configDirectory), text);
      expect(await readPreviewBrowser(configDirectory)).toBe('safari');
    }
  });

  it('does not open the key file', async () => {
    const configDirectory = await makeDirectory();
    await writeFile(
      getConfigPath(configDirectory),
      '{ "privateKeyPath": "nowhere/key.p8", "previewBrowser": "default" }',
    );

    expect(await readPreviewBrowser(configDirectory)).toBe('default');
  });
});

describe('readPrivateKey', () => {
  it('reads a PEM file', async () => {
    const privateKeyPath = join(await makeDirectory(), 'AuthKey.p8');
    await writeFile(privateKeyPath, '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----');

    expect(await readPrivateKey({ privateKeyPath })).toContain('AAAA');
  });

  it('names a file that is missing, empty or not a key, and holds nothing of it', async () => {
    const privateKeyPath = join(await makeDirectory(), 'AuthKey.p8');
    const missing = await readFailure(readPrivateKey({ privateKeyPath }));
    expect(missing.kind).toBe('key');
    expect(missing.message).toContain(privateKeyPath);

    await writeFile(privateKeyPath, '\n');
    const empty = await readFailure(readPrivateKey({ privateKeyPath }));
    expect(empty.message).toContain('is still empty: paste');

    await writeFile(privateKeyPath, 'what-this-file-holds');
    const wrong = await readFailure(readPrivateKey({ privateKeyPath }));
    expect(wrong.message).toContain('not a .p8 private key');
    expect(wrong.message).not.toContain('what-this-file-holds');
  });
});

// ---- Helpers ----

const { getConfigPath, getPrivateKeyPath } = __testing__;

function makeDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'mezcla-config-'));
}

async function makeConfigDirectory(configText: string): Promise<string> {
  const configDirectory = await makeDirectory();
  await writeFile(getConfigPath(configDirectory), configText);
  return configDirectory;
}

async function readFailure(work: Promise<unknown>): Promise<ConfigError> {
  const failure = await work.then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(ConfigError);
  return failure as ConfigError;
}
