import { run } from 'remix/component';

/**
 * The browser's entry module, loaded by every page (app/ui/document.tsx). It hydrates each client
 * entry the server rendered, loading the entry's module from the URL in its id.
 */
const app = run({
  async loadModule(moduleUrl, exportName) {
    const module: Record<string, unknown> = await import(moduleUrl);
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
