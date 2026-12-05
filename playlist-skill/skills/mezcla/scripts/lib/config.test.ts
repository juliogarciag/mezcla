import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ConfigError,
  getConfigDirectory,
  getConfigPath,
  readConfig,
  readPrivateKey,
  writeConfigTemplate,
} from './config.mjs';

describe('getConfigDirectory', () => {
  it('is outside any repository, and MEZCLA_CONFIG_DIR moves it', () => {
    expect(getConfigDirectory({})).toMatch(/\/\.config\/mezcla$/);
    expect(getConfigDirectory({ MEZCLA_CONFIG_DIR: '/somewhere/else' })).toBe('/somewhere/else');
  });
});

describe('readConfig', () => {
  it('returns a filled-in config', async () => {
    const configDirectory = await makeConfigDirectory({
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      privateKeyPath: '/keys/AuthKey.p8',
    });

    expect(await readConfig(configDirectory)).toEqual({
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      privateKeyPath: '/keys/AuthKey.p8',
    });
  });

  it('says what to fill in when there is no config', async () => {
    const configDirectory = await mkdtemp(join(tmpdir(), 'mezcla-config-'));

    const failure = await readFailure(readConfig(configDirectory));

    expect(failure.kind).toBe('missing');
    expect(failure.message).toContain(getConfigPath(configDirectory));
    expect(failure.message).toContain('"teamId"');
    expect(failure.message).toContain('"keyId"');
    expect(failure.message).toContain('"privateKeyPath"');
  });

  it('says which fields are wrong, without repeating what they hold', async () => {
    const configDirectory = await makeConfigDirectory({ teamId: 'secret-team', keyId: 12 });

    const failure = await readFailure(readConfig(configDirectory));

    expect(failure.kind).toBe('malformed');
    expect(failure.message).toContain('"teamId" is not 10 capitals and digits');
    expect(failure.message).toContain('"keyId" is not 10 capitals and digits');
    expect(failure.message).toContain('"privateKeyPath" is missing');
    expect(failure.message).not.toContain('secret-team');
  });

  it('refuses a file that is not JSON, and the template nobody filled in', async () => {
    const configDirectory = await mkdtemp(join(tmpdir(), 'mezcla-config-'));
    await writeFile(getConfigPath(configDirectory), 'teamId = TEAM123456');
    expect((await readFailure(readConfig(configDirectory))).message).toContain('not valid JSON');

    const emptyDirectory = await mkdtemp(join(tmpdir(), 'mezcla-config-'));
    await writeConfigTemplate(emptyDirectory);
    const failure = await readFailure(readConfig(emptyDirectory));
    expect(failure.message).toContain('still holds the placeholders');
  });
});

describe('writeConfigTemplate', () => {
  it('writes a config only the user can read, and never over one that exists', async () => {
    const configDirectory = join(await mkdtemp(join(tmpdir(), 'mezcla-config-')), 'mezcla');

    const configPath = await writeConfigTemplate(configDirectory);

    expect((await stat(configPath)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(configPath, 'utf8'))).toHaveProperty('privateKeyPath');
    await expect(writeConfigTemplate(configDirectory)).rejects.toThrow();
  });
});

describe('readPrivateKey', () => {
  it('reads a PEM file', async () => {
    const privateKeyPath = join(await mkdtemp(join(tmpdir(), 'mezcla-key-')), 'AuthKey.p8');
    await writeFile(privateKeyPath, '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----');

    expect(await readPrivateKey({ privateKeyPath })).toContain('AAAA');
  });

  it('names a file that is missing or is not a key, and holds nothing of it', async () => {
    const privateKeyPath = join(await mkdtemp(join(tmpdir(), 'mezcla-key-')), 'AuthKey.p8');
    const missing = await readFailure(readPrivateKey({ privateKeyPath }));
    expect(missing.kind).toBe('key');
    expect(missing.message).toContain(privateKeyPath);

    await writeFile(privateKeyPath, 'what-this-file-holds');
    const wrong = await readFailure(readPrivateKey({ privateKeyPath }));
    expect(wrong.message).toContain('not a .p8 private key');
    expect(wrong.message).not.toContain('what-this-file-holds');
  });
});

// ---- Helpers ----

async function makeConfigDirectory(config: unknown): Promise<string> {
  const configDirectory = await mkdtemp(join(tmpdir(), 'mezcla-config-'));
  await writeFile(getConfigPath(configDirectory), JSON.stringify(config));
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
