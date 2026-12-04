import { describe, expect, it } from 'vitest';

import { hashInviteCode, makeInviteCode, readInviteCode } from './invite-code.ts';

describe('an invite code', () => {
  it('is 32 hexadecimal digits, different every time', () => {
    const codes = Array.from({ length: 100 }, makeInviteCode);

    expect(codes.every((code) => /^[0-9a-f]{32}$/.test(code))).toBe(true);
    expect(new Set(codes).size).toBe(100);
  });

  it('is read from what was typed, forgiving spaces around it and capital letters', () => {
    expect(readInviteCode(CODE)).toBe(CODE);
    expect(readInviteCode(`  ${CODE.toUpperCase()}\n`)).toBe(CODE);
  });

  it.each([
    ['empty', ''],
    ['too short', CODE.slice(1)],
    ['too long', `${CODE}0`],
    ['not hexadecimal', `${CODE.slice(1)}g`],
    ['a code with a space inside', `${CODE.slice(0, 16)} ${CODE.slice(16)}`],
    ['two codes on two lines', `${CODE}\n${CODE}`],
    ['no text: nothing was posted', null],
    ['no text: a number', 123],
    ['no text: a file', new Blob([CODE])],
  ])('is not read from a value that is %s', (_name, value) => {
    expect(readInviteCode(value)).toBeNull();
  });

  it('is stored as its SHA-256 in hex', async () => {
    // The digest of the empty text, a published test vector.
    expect(await hashInviteCode('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(await hashInviteCode(CODE)).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashInviteCode(CODE)).not.toBe(await hashInviteCode(CODE.replace('0', '1')));
  });
});

// ---- Helpers ----

const CODE = '0123456789abcdef0123456789abcdef';
