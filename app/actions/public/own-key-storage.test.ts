import { describe, expect, it } from 'vitest';

import { buildMaskedKey, isOwnKey } from './own-key-storage.ts';

describe("the visitor's own key", () => {
  it('is shown as its public prefix and its last four characters, nothing between', () => {
    const maskedKey = buildMaskedKey(KEY);

    expect(maskedKey).toBe('sk-ant-…WXYZ');
    expect(maskedKey).not.toContain('secret');
  });

  it('shows nothing of a stored value that is not a key', () => {
    expect(buildMaskedKey('hunter2-is-my-password-everywhere')).toBe('…');
    expect(buildMaskedKey('')).toBe('…');
  });

  it.each([
    ['has another prefix', 'sk-proj-0123456789-0123456789-0123456789'],
    ['is too short to be a key', 'sk-ant-short'],
    ['has a space in it', 'sk-ant-api03 secret-0123456789-WXYZ'],
    ['has a line break in it', 'sk-ant-api03-secret-0123456789\nWXYZ'],
    ['is empty', ''],
  ])('is refused when it %s', (_name, value) => {
    expect(isOwnKey(value)).toBe(false);
  });

  it('is accepted when it looks like an Anthropic API key', () => {
    expect(isOwnKey(KEY)).toBe(true);
  });
});

// ---- Helpers ----

const KEY = 'sk-ant-api03-secret-0123456789-0123456789-WXYZ';
