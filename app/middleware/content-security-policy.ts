import { csp, type CspPolicyFactory } from 'remix/middleware/csp';

/*
 * What the playlist builder loads from other origins, and nothing wider (docs/decisions/0003):
 * - Apple's MusicKit script, which signs the visitor in to Apple Music. It is added to the page
 *   by the builder, so it is allowed by its host, not by the nonce.
 * - Requests from the page to Apple Music's API (the catalog, the visitor's library) and to
 *   Anthropic's API (a visitor's own key).
 * - Album artwork and 30-second previews, from the hosts Apple's catalog answers with.
 * Signing in to Apple Music opens a window of Apple's, which this policy does not govern.
 */
const MUSICKIT_SCRIPT_ORIGIN = 'https://js-cdn.music.apple.com';
const APPLE_MUSIC_API_ORIGIN = 'https://api.music.apple.com';
const ANTHROPIC_API_ORIGIN = 'https://api.anthropic.com';
const APPLE_ARTWORK_ORIGINS = 'https://*.mzstatic.com';
const APPLE_PREVIEW_ORIGIN = 'https://audio-ssl.itunes.apple.com';

/**
 * What a page may load, sent as the `Content-Security-Policy` header of every HTML response.
 * Scripts and styles run only when they carry the request's nonce: `render()` stamps the tags it
 * generates, and a tag written by hand takes `nonce={getCspNonce(context)}`. A script that
 * someone managed to inject has no nonce, so the browser refuses it. The modules a script with
 * the nonce imports are allowed with it, which is how the browser's code under /assets/ loads.
 */
const buildPolicy = ((input) => ({
  defaultSrc: ["'self'"],
  scriptSrc: [`'nonce-${input.nonce}'`, MUSICKIT_SCRIPT_ORIGIN],
  styleSrc: [`'nonce-${input.nonce}'`],
  connectSrc: ["'self'", APPLE_MUSIC_API_ORIGIN, ANTHROPIC_API_ORIGIN],
  imgSrc: ["'self'", APPLE_ARTWORK_ORIGINS],
  mediaSrc: [APPLE_PREVIEW_ORIGIN],
  objectSrc: ["'none'"],
  baseUri: ["'self'"],
  formAction: ["'self'"],
  // No other site may show the app in a frame.
  frameAncestors: ["'none'"],
})) satisfies CspPolicyFactory;

export function loadContentSecurityPolicy() {
  return csp({ policy: buildPolicy });
}
