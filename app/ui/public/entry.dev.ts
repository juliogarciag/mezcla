import './entry.ts';

import { readDebugState } from './debug-state.ts';

/**
 * The debug handle of development builds: a script that drives the real app reads the app's state
 * through it instead of scraping the page. `window.__app.readState()` returns one field for each
 * `recordDebugState` call.
 */
interface DebugHandle {
  readState: () => Record<string, unknown>;
}

declare global {
  interface Window {
    __app?: DebugHandle;
  }
}

// tools/build-browser.ts builds this module in place of entry.ts in development builds only, so
// the handle does not exist in production. It is set once the page has hydrated.
window.__app = { readState: readDebugState };
