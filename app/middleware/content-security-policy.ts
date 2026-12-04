import { csp, type CspPolicyFactory } from 'remix/middleware/csp';

/**
 * What a page may load, sent as the `Content-Security-Policy` header of every HTML response.
 * Scripts and styles run only when they carry the request's nonce: `render()` stamps the tags it
 * generates, and a tag written by hand takes `nonce={getCspNonce(context)}`. A script that
 * someone managed to inject has no nonce, so the browser refuses it. The modules a script with
 * the nonce imports are allowed with it, which is how the browser's code under /assets/ loads.
 */
const buildPolicy = ((input) => ({
  defaultSrc: ["'self'"],
  scriptSrc: [`'nonce-${input.nonce}'`],
  styleSrc: [`'nonce-${input.nonce}'`],
  objectSrc: ["'none'"],
  baseUri: ["'self'"],
  formAction: ["'self'"],
  // No other site may show the app in a frame.
  frameAncestors: ["'none'"],
})) satisfies CspPolicyFactory;

export function loadContentSecurityPolicy() {
  return csp({ policy: buildPolicy });
}
