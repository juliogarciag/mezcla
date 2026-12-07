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
  buildPageName,
  findPageRecord,
  isPreviewKey,
  isServerId,
  makePreviewKey,
  makeServerId,
  openRecordDirectory,
  readPageName,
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
  it('is written whole to a file of its port that only the user can read, and read back', async () => {
    const directory = await makeTemporaryDirectory();
    const record = { port: 8792, key: makePreviewKey(), id: makeServerId() };
    const next = { port: 8792, key: makePreviewKey(), id: makeServerId() };

    await writePreviewRecord(directory, record);
    const first = await readPreviewRecord(directory, 8792);
    // The next server on that port: its record takes the place of the one that is gone.
    await writePreviewRecord(directory, next);

    expect(first).toEqual(record);
    expect(await readPreviewRecord(directory, 8792)).toEqual(next);
    expect(await readdir(directory)).toEqual(['server-8792.json']);
    expect((await stat(join(directory, 'server-8792.json'))).mode & 0o777).toBe(0o600);
  });

  it('is one a port: each server has its own, with its own key, and one is read without the other', async () => {
    const directory = await makeTemporaryDirectory();
    const first = { port: 8792, key: makePreviewKey(), id: makeServerId() };
    const second = { port: 8793, key: makePreviewKey(), id: makeServerId() };

    await writePreviewRecord(directory, first);
    await writePreviewRecord(directory, second);

    expect(await readPreviewRecord(directory, 8792)).toEqual(first);
    expect(await readPreviewRecord(directory, 8793)).toEqual(second);
    expect(await readPreviewRecord(directory, 8794)).toBeNull();
    expect((await readdir(directory)).sort()).toEqual(['server-8792.json', 'server-8793.json']);
  });

  it('is nothing when the file is missing, is not JSON, holds no key and id, or names another port', async () => {
    const directory = await makeTemporaryDirectory();
    const key = makePreviewKey();
    const id = makeServerId();
    const unusable = ['nope', 'null', '{}', JSON.stringify({ port: 8792, key })];
    unusable.push(JSON.stringify({ port: 8792, key: 'short', id }));
    unusable.push(JSON.stringify({ port: '8792', key, id }));
    unusable.push(JSON.stringify({ port: 8792, key, id: 'ABCDEF12' }));
    // The record of another port, under this one's name.
    unusable.push(JSON.stringify({ port: 8793, key, id }));

    expect(await readPreviewRecord(directory, 8792)).toBeNull();
    for (const text of unusable) {
      await writeFile(join(directory, 'server-8792.json'), text);
      expect([text, await readPreviewRecord(directory, 8792)]).toEqual([text, null]);
    }
  });

  it('is read and written for a port a program may take, and no other: nothing else names its file', async () => {
    const directory = await makeTemporaryDirectory();
    const key = makePreviewKey();
    const id = makeServerId();
    const notPorts = [0, 80, 1023, 65536, 8792.5, Number.NaN, '8792', '../8792'] as number[];

    for (const port of notPorts) {
      expect([port, await readPreviewRecord(directory, port)]).toEqual([port, null]);
      await expect(writePreviewRecord(directory, { port, key, id })).rejects.toThrow(
        'A preview server is recorded by the port it listens on.',
      );
    }
    expect(await readdir(directory)).toEqual([]);
  });
});

describe('a page', () => {
  it('is named by its port and its server’s id, and read back from that name', () => {
    const record = { port: 8792, key: makePreviewKey(), id: '3fa9c1d2' };

    const name = buildPageName(record);

    expect(name).toBe('8792-3fa9c1d2');
    expect(readPageName(name)).toEqual({ port: 8792, id: '3fa9c1d2' });
    // The key is no part of it.
    expect(name).not.toContain(record.key);
  });

  it('is not read from anything else: a path, another port, other characters', () => {
    const unreadable = [
      undefined,
      '',
      '8792',
      '3fa9c1d2',
      '8792-3fa9c1d',
      '8792-3fa9c1d2a',
      '8792-3FA9C1D2',
      '0-3fa9c1d2',
      '1023-3fa9c1d2',
      '08792-3fa9c1d2',
      '65536-3fa9c1d2',
      '../8792-3fa9c1d2',
      '8792-3fa9c1d2/..',
      '8792-3fa9c1d2\n',
      ' 8792-3fa9c1d2',
    ];

    for (const text of unreadable) {
      expect([text, readPageName(text)]).toEqual([text, null]);
    }
  });

  it('finds its record while its server has the port, and none once another server has it', async () => {
    const directory = await makeTemporaryDirectory();
    const record = { port: 8792, key: makePreviewKey(), id: '3fa9c1d2' };
    const page = { port: 8792, id: '3fa9c1d2' };

    const before = await findPageRecord(directory, page);
    await writePreviewRecord(directory, record);
    const found = await findPageRecord(directory, page);
    const onOtherPort = await findPageRecord(directory, { port: 8793, id: '3fa9c1d2' });
    // Another playlist's server took the port after this one stopped.
    await writePreviewRecord(directory, { port: 8792, key: makePreviewKey(), id: '00000000' });
    const afterwards = await findPageRecord(directory, page);

    expect(before).toBeNull();
    expect(found).toEqual(record);
    expect(onOtherPort).toBeNull();
    expect(afterwards).toBeNull();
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

describe('makeServerId', () => {
  it('makes eight characters that are no key', () => {
    const ids = Array.from({ length: 20 }, () => makeServerId());

    expect(ids.every((id) => /^[0-9a-f]{8}$/.test(id))).toBe(true);
    expect(ids.every((id) => isServerId(id))).toBe(true);
    expect(new Set(ids).size).toBeGreaterThan(1);
    expect(isServerId('3fa9c1d')).toBe(false);
    expect(isServerId('3FA9C1D2')).toBe(false);
    expect(isServerId(null)).toBe(false);
    expect(isPreviewKey(ids[0])).toBe(false);
  });
});

// ---- Helpers ----

const USER_ID = process.getuid?.() ?? 0;

const OWN = { keptOutDirectories: [] as string[], userId: USER_ID };

// As the system spells it: on a Mac the temporary folder is reached through a link.
async function makeTemporaryDirectory(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), 'mezcla-preview-test-')));
}
