import { chmod, mkdtemp, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { getUserTokenPath, isUserToken, readUserToken, writeUserToken } from './user-token.mjs';

describe('writeUserToken', () => {
  it('stores the sign-in in a file only the user can read, in a folder only they can open', async () => {
    const configDirectory = join(await makeDirectory(), 'mezcla');

    const userTokenPath = await writeUserToken(configDirectory, SIGN_IN);

    expect(userTokenPath).toBe(getUserTokenPath(configDirectory));
    expect((await stat(userTokenPath)).mode & 0o777).toBe(0o600);
    expect((await stat(configDirectory)).mode & 0o777).toBe(0o700);
    expect(await readUserToken(configDirectory)).toEqual(SIGN_IN);
    expect(await readdir(configDirectory)).toEqual(['user-token.json']);
  });

  it('replaces a file anyone could read with one only the user can', async () => {
    const configDirectory = await makeDirectory();
    await writeFile(getUserTokenPath(configDirectory), 'old');
    await chmod(getUserTokenPath(configDirectory), 0o644);

    await writeUserToken(configDirectory, SIGN_IN);

    expect((await stat(getUserTokenPath(configDirectory))).mode & 0o777).toBe(0o600);
    expect(await readUserToken(configDirectory)).toEqual(SIGN_IN);
  });

  it('does not write through a link left where the token goes', async () => {
    const configDirectory = await makeDirectory();
    const elsewhere = join(await makeDirectory(), 'elsewhere.txt');
    await writeFile(elsewhere, 'untouched');
    await symlink(elsewhere, getUserTokenPath(configDirectory));

    await writeUserToken(configDirectory, SIGN_IN);

    expect(await readFile(elsewhere, 'utf8')).toBe('untouched');
    expect(await readUserToken(configDirectory)).toEqual(SIGN_IN);
  });
});

describe('readUserToken', () => {
  it('reads nothing where there is no sign-in, or a file that is not one', async () => {
    const configDirectory = await makeDirectory();
    expect(await readUserToken(configDirectory)).toBeNull();

    await writeFile(getUserTokenPath(configDirectory), 'not json');
    expect(await readUserToken(configDirectory)).toBeNull();

    await writeFile(getUserTokenPath(configDirectory), '{ "userToken": "a b", "connectedAt": 1 }');
    expect(await readUserToken(configDirectory)).toBeNull();

    await writeFile(getUserTokenPath(configDirectory), '{ "userToken": "abc" }');
    expect(await readUserToken(configDirectory)).toBeNull();
  });
});

describe('isUserToken', () => {
  it('takes one line of printable ASCII and nothing else', () => {
    expect(isUserToken('Abc+/=._-123')).toBe(true);
    expect(isUserToken('')).toBe(false);
    expect(isUserToken('a b')).toBe(false);
    expect(isUserToken('abc\n')).toBe(false);
    expect(isUserToken('a'.repeat(4097))).toBe(false);
    expect(isUserToken(12)).toBe(false);
  });
});

// ---- Helpers ----

const SIGN_IN = { userToken: 'user-token-stub', connectedAt: 1_700_000_000_000 };

function makeDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'mezcla-token-'));
}
