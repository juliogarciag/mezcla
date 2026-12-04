/**
 * Invite codes: what the owner hands out and a visitor redeems. A code is 128 random bits as 32
 * hexadecimal digits. Only its SHA-256 is stored, and a plain hash is enough: there is nothing
 * to guess in 128 random bits, so the slow salted hashing that passwords need would add nothing.
 * `tools/invite.ts` makes codes with this module too, so the script and the app cannot disagree.
 */
const INVITE_CODE_BYTE_COUNT = 16;
const INVITE_CODE_PATTERN = /^[0-9a-f]{32}$/;

export function makeInviteCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(INVITE_CODE_BYTE_COUNT));
  return convertBytesToHex(bytes);
}

/**
 * The code in a value that came from outside (a form field, a command line), or null when the
 * value cannot be a code. Spaces around it and capital letters are forgiven: codes get pasted.
 */
export function readInviteCode(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const code = value.trim().toLowerCase();
  if (!INVITE_CODE_PATTERN.test(code)) {
    return null;
  }
  return code;
}

/** What the `invites` table stores in place of the code: its SHA-256, in hex. */
export async function hashInviteCode(code: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  return convertBytesToHex(new Uint8Array(digest));
}

function convertBytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
