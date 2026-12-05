import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  isPreviewKey,
  makePreviewKey,
  openRecordDirectory,
  readPreviewRecord,
  writePreviewRecord,
} from './preview-record.mjs';

describe('openRecordDirectory', () => {
  it('makes a folder of its own under the temporary folder, readable by the user only', async () => {
    const temporaryDirectory = await makeTemporaryDirectory();

    const directory = await openRecordDirectory({ ...OWN, temporaryDirectory });
    const again = await openRecordDirectory({ ...OWN, temporaryDirectory });

    expect(directory).toBe(join(temporaryDirectory, `mezcla-preview-${USER_ID}`));
    expect(again).toBe(directory);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
  });

  it('refuses a folder of that name that others can read, that is a link or that is a file', async () => {
    const refusal = 'is not a folder of yours that only you can read';
    const open = await makeTemporaryDirectory();
    await mkdir(join(open, `mezcla-preview-${USER_ID}`), { mode: 0o755 });
    await chmod(join(open, `mezcla-preview-${USER_ID}`), 0o755);
    const linked = await makeTemporaryDirectory();
    await symlink(await makeTemporaryDirectory(), join(linked, `mezcla-preview-${USER_ID}`));
    const filed = await makeTemporaryDirectory();
    await writeFile(join(filed, `mezcla-preview-${USER_ID}`), '');

    await expect(openRecordDirectory({ ...OWN, temporaryDirectory: open })).rejects.toThrow(
      refusal,
    );
    await expect(openRecordDirectory({ ...OWN, temporaryDirectory: linked })).rejects.toThrow(
      refusal,
    );
    await expect(openRecordDirectory({ ...OWN, temporaryDirectory: filed })).rejects.toThrow(
      refusal,
    );
  });

  it('refuses a folder that is another user’s', async () => {
    const temporaryDirectory = await makeTemporaryDirectory();
    const otherUserId = USER_ID + 1;
    await mkdir(join(temporaryDirectory, `mezcla-preview-${otherUserId}`), { mode: 0o700 });

    await expect(
      openRecordDirectory({ ...OWN, temporaryDirectory, userId: otherUserId }),
    ).rejects.toThrow('is not a folder of yours that only you can read');
  });

  it('refuses a temporary folder inside a folder the preview is kept out of, and writes nothing', async () => {
    const configDirectory = await makeTemporaryDirectory();
    const temporaryDirectory = join(configDirectory, 'tmp');
    await mkdir(temporaryDirectory);
    const keptOutDirectories = [configDirectory];

    await expect(
      openRecordDirectory({ ...OWN, temporaryDirectory, keptOutDirectories }),
    ).rejects.toThrow('Set TMPDIR to another folder');
    await expect(
      openRecordDirectory({ ...OWN, temporaryDirectory: configDirectory, keptOutDirectories }),
    ).rejects.toThrow('Set TMPDIR to another folder');
    expect(await readdir(temporaryDirectory)).toEqual([]);
    expect(await readdir(configDirectory)).toEqual(['tmp']);
  });

  it('refuses it by whatever link either folder is reached, and a folder not there yet', async () => {
    const root = await makeTemporaryDirectory();
    const configDirectory = join(root, 'config');
    const temporaryDirectory = join(configDirectory, 'tmp');
    await mkdir(temporaryDirectory, { recursive: true });
    await symlink(configDirectory, join(root, 'config-link'));
    await symlink(temporaryDirectory, join(root, 'tmp-link'));
    await symlink(root, join(root, 'root-link'));
    const refusal = 'Set TMPDIR to another folder';

    // The config folder named through a link, the temporary folder by its real path.
    await expect(
      openRecordDirectory({
        ...OWN,
        temporaryDirectory,
        keptOutDirectories: [join(root, 'config-link')],
      }),
    ).rejects.toThrow(refusal);
    // The other way round.
    await expect(
      openRecordDirectory({
        ...OWN,
        temporaryDirectory: join(root, 'tmp-link'),
        keptOutDirectories: [configDirectory],
      }),
    ).rejects.toThrow(refusal);
    // A link above a config folder that does not exist yet.
    await mkdir(join(root, 'later'));
    await expect(
      openRecordDirectory({
        ...OWN,
        temporaryDirectory: join(root, 'later'),
        keptOutDirectories: [join(root, 'root-link', 'later', 'mezcla')],
      }),
    ).resolves.toContain(join(root, 'later'));
    await expect(
      openRecordDirectory({
        ...OWN,
        temporaryDirectory: join(root, 'later'),
        keptOutDirectories: [join(root, 'root-link', 'later')],
      }),
    ).rejects.toThrow(refusal);
    expect(await readdir(temporaryDirectory)).toEqual([]);
  });

  it('refuses a folder inside whose name starts with dots, and takes one next door', async () => {
    const root = await makeTemporaryDirectory();
    const configDirectory = join(root, 'config');
    await mkdir(join(configDirectory, '..tmp'), { recursive: true });
    await mkdir(join(root, 'config-other'));

    await expect(
      openRecordDirectory({
        ...OWN,
        temporaryDirectory: join(configDirectory, '..tmp'),
        keptOutDirectories: [configDirectory],
      }),
    ).rejects.toThrow('Set TMPDIR to another folder');
    await expect(
      openRecordDirectory({
        ...OWN,
        temporaryDirectory: join(root, 'config-other'),
        keptOutDirectories: [configDirectory],
      }),
    ).resolves.toContain('config-other');
  });

  it('says in words that a temporary folder is not there', async () => {
    const root = await makeTemporaryDirectory();

    await expect(
      openRecordDirectory({ ...OWN, temporaryDirectory: join(root, 'nowhere') }),
    ).rejects.toThrow(
      `The temporary folder ${join(root, 'nowhere')} cannot be found. Set TMPDIR to another folder.`,
    );
  });
});

describe('the record', () => {
  it('is written whole to a file only the user can read, and read back', async () => {
    const directory = await makeTemporaryDirectory();
    const record = { port: 8792, key: makePreviewKey() };

    await writePreviewRecord(directory, record);
    await writePreviewRecord(directory, { ...record, port: 8793 });

    expect(await readPreviewRecord(directory)).toEqual({ ...record, port: 8793 });
    expect(await readdir(directory)).toEqual(['server.json']);
    expect((await stat(join(directory, 'server.json'))).mode & 0o777).toBe(0o600);
  });

  it('is nothing when the file is missing, is not JSON or holds no port and key', async () => {
    const directory = await makeTemporaryDirectory();
    const key = makePreviewKey();
    const unusable = ['nope', 'null', '{}', JSON.stringify({ port: 0, key })];
    unusable.push(JSON.stringify({ port: 8792, key: 'short' }));
    unusable.push(JSON.stringify({ port: '8792', key }));

    expect(await readPreviewRecord(directory)).toBeNull();
    for (const text of unusable) {
      await writeFile(join(directory, 'server.json'), text);
      expect(await readPreviewRecord(directory)).toBeNull();
    }
  });
});

describe('makePreviewKey', () => {
  it('makes a new value of 32 random bytes every time', () => {
    const keys = Array.from({ length: 20 }, () => makePreviewKey());

    expect(new Set(keys).size).toBe(20);
    expect(keys.every((key) => isPreviewKey(key))).toBe(true);
    expect(Buffer.from(keys[0] ?? '', 'base64url')).toHaveLength(32);
    expect(isPreviewKey('a'.repeat(42))).toBe(false);
    expect(isPreviewKey(`${'a'.repeat(42)}/`)).toBe(false);
    expect(isPreviewKey(null)).toBe(false);
  });
});

// ---- Helpers ----

const USER_ID = process.getuid?.() ?? 0;

const OWN = { keptOutDirectories: [] as string[], userId: USER_ID };

// As the system spells it: on a Mac the temporary folder is reached through a link.
async function makeTemporaryDirectory(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), 'mezcla-preview-test-')));
}
