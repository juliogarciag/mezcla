import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Claude Code takes a plugin's version from its manifest first, then from its marketplace entry,
// and only when neither names one from the commit it was installed at. A version written in either
// place stays the same from merge to merge, and `claude plugin update` then takes an install as
// current and leaves the old code in place (ADR 8).
describe('the two manifests', () => {
  it('name no version in the plugin manifest, so the commit is the version', async () => {
    const pluginManifest = await readManifest('.claude-plugin/plugin.json');

    expect(pluginManifest).not.toHaveProperty('version');
  });

  it('name no version in the marketplace entry', async () => {
    const marketplace = await readManifest('../.claude-plugin/marketplace.json');
    const entries = marketplace.plugins as Record<string, unknown>[];

    expect(entries).toHaveLength(1);
    for (const entry of entries) {
      expect(entry).not.toHaveProperty('version');
    }
  });

  // A rename breaks every install that exists (AGENTS.md, the skill's rules).
  it('keep the names a user typed to install the skill', async () => {
    const pluginManifest = await readManifest('.claude-plugin/plugin.json');
    const marketplace = await readManifest('../.claude-plugin/marketplace.json');
    const entries = marketplace.plugins as Record<string, unknown>[];

    expect(pluginManifest.name).toBe('mezcla');
    expect(marketplace.name).toBe('mezcla');
    expect(entries[0]).toMatchObject({ name: 'mezcla', source: './playlist-skill' });
  });
});

// ---- Helpers ----

async function readManifest(pathFromPluginFolder: string): Promise<Record<string, unknown>> {
  const manifestUrl = new URL(pathFromPluginFolder, import.meta.url);
  return JSON.parse(await readFile(fileURLToPath(manifestUrl), 'utf8')) as Record<string, unknown>;
}
