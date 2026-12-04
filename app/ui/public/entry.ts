import { run } from 'remix/component';

import { readDebugState } from './debug-state.ts';

/**
 * The debug handle of development builds: a script that drives the real app reads the app's state
 * through it instead of scraping the page. `window.__app.readState()` returns one field for each
 * `recordDebugState` call that is live.
 */
interface DebugHandle {
  readState: () => Record<string, unknown>;
}

declare global {
  interface Window {
    __app?: DebugHandle;
  }
}

// Set by tools/browser-bundle.js: true in the bundle `pnpm dev` builds, false in every other one.
declare const isDevelopmentBuild: boolean;

/**
 * The browser's entry module, loaded by every page (app/ui/document.tsx). It hydrates each client
 * entry the server rendered, loading the entry's module from the URL in its id.
 */
const app = run({
  async loadModule(moduleUrl, exportName) {
    // The URL comes from the page. Only the app's own bundle is imported, so markup that
    // someone managed to inject cannot name a script of theirs and have it run.
    const url = new URL(moduleUrl, location.origin);
    const isOwnModule = url.origin === location.origin && url.pathname.startsWith('/assets/app/');
    if (!isOwnModule) {
      throw new Error(`Refused to load a component from ${moduleUrl}`);
    }
    const module: Record<string, unknown> = await import(url.href);
    const component = module[exportName];
    if (typeof component !== 'function') {
      throw new Error(`Unknown component: ${moduleUrl}#${exportName}`);
    }
    return component as (...parameters: unknown[]) => unknown;
  },
});

app.addEventListener('error', (event) => {
  console.error('Component error:', event.error);
});

await app.ready();

// The production bundle does not have this branch: the build removes it with the constant.
if (isDevelopmentBuild) {
  window.__app = { readState: readDebugState };
}
