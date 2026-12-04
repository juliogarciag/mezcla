/**
 * The visitor's own Anthropic API key, kept in this browser's local storage and nowhere else.
 * This module is the only code that touches it. Nothing here, and nothing that calls it, may put
 * the key in a request to Mezcla: not in a form field with a name, not in a URL, not in a fetch.
 */
const OWN_KEY_STORAGE_KEY = 'mezcla.anthropicApiKey';
// Every key Anthropic issues starts like this. It is the part of a key that is safe to show.
const OWN_KEY_PREFIX = 'sk-ant-';
// Shorter than any real key, long enough that the masked form never shows most of what was typed.
const OWN_KEY_MIN_LENGTH = 20;
const MASKED_END_LENGTH = 4;

/** The saved key, or null when there is none or the browser refuses access to its storage. */
export function readOwnKey(): string | null {
  try {
    return localStorage.getItem(OWN_KEY_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Saves the key. False when the browser refused: private browsing, or storage that is full. */
export function writeOwnKey(key: string): boolean {
  try {
    localStorage.setItem(OWN_KEY_STORAGE_KEY, key);
    return true;
  } catch {
    return false;
  }
}

export function removeOwnKey(): void {
  try {
    localStorage.removeItem(OWN_KEY_STORAGE_KEY);
  } catch {
    // Storage that cannot be reached holds no key to remove.
  }
}

/** Whether a value typed into the key field looks like an Anthropic API key. */
export function isOwnKey(value: string): boolean {
  const hasPrefix = value.startsWith(OWN_KEY_PREFIX);
  const hasSpace = /\s/.test(value);
  return hasPrefix && !hasSpace && value.length >= OWN_KEY_MIN_LENGTH;
}

/** The key as it may be shown: its public prefix and its last four characters. */
export function buildMaskedKey(key: string): string {
  if (!isOwnKey(key)) {
    // Something else wrote to the storage. Show nothing of it.
    return '…';
  }
  return `${OWN_KEY_PREFIX}…${key.slice(-MASKED_END_LENGTH)}`;
}
