# 1. Browser code is bundled at build time and served as static assets

Status: accepted (2026-12-04, ticket #1)

## Context

Mezcla needs JavaScript in the browser from the start: a visitor with their own Anthropic API key calls Anthropic from the browser, so the playlist builder cannot be server-rendered forms alone.

Remix 3 hydrates components marked with `clientEntry(id, component)` once a browser entry module calls `run()`. Its own way to get that code to the browser is `remix/assets`: a fetch handler that compiles each source file when the browser asks for it, reading it from disk, with `render({ assets })` turning a `file:` entry id into a URL, an import map and preloads.

A Cloudflare Worker has no file system at request time and cannot run a compiler, so `remix/assets` cannot run inside it. What a Worker does have is Workers Static Assets: a directory uploaded with the deploy, which Cloudflare serves itself without running the Worker.

## Decision

- **esbuild bundles the browser code before Wrangler runs.** `tools/build-browser.js` is Wrangler's `build.command`, so `wrangler dev` runs it (again whenever a file under `app/` changes) and so does `wrangler deploy`. There is no separate build step to remember.
- **The browser is served only `public/` folders.** Every module directly inside a `public/` folder under `app/` is an entry point. Whether the browser can load a file is readable from its path, the convention Remix's guides use for `remix/assets`.
- **The URL of a module is its path.** `app/ui/public/entry.ts` is written to `dist/browser/assets/app/ui/public/entry.js` and served at `/assets/app/ui/public/entry.js`. There is no manifest: the server knows the URL of a module without reading the build's output, so tests and typecheck never need a build.
- **A client entry's id is its public URL**: `clientEntry('/assets/app/actions/public/click-counter.js#ClickCounter', ...)`. `render()` takes no asset server and uses the id as the module URL. The id is written by hand, so `app/client-entries.test.ts` fails when one does not match its file.
- **Code that entry points share goes into chunks** (`splitting`), so the page runs one copy of `remix/component`, the one that `run()` started. Chunk names carry a content hash. Entry modules keep stable names and are served with Cloudflare's default `must-revalidate` caching.
- **No import map.** npm packages are bundled, so the browser never resolves a bare specifier, and `remix/multiple-import-maps-polyfill` is not needed.
- **The content security policy stays nonce-only.** The document's one `<script type="module">` carries the request's nonce; the modules it imports, statically or with `import()`, are allowed with it. The policy needs no `'self'` and no `'strict-dynamic'` in `script-src`.
- **Development builds differ by one variable.** `pnpm dev` sets `MEZCLA_BUILD=development`: no minification, source maps, and each `*.dev.ts` module is built in place of the module it is named after. `app/ui/public/entry.dev.ts` replaces `entry.ts` and sets `window.__app`. Without the variable the build is the production one, so a deploy can never ship the debug handle by forgetting a flag. The Worker's own code is the same in both.

## Consequences

- Browser code is ordinary TypeScript and TSX under `app/`, typechecked and linted with the rest. A component is server-rendered and hydrated from the same module.
- A module in a `public/` folder, and everything it imports, is public. Importing server code from one publishes that code, so lint keeps their relative imports inside `public/` folders, with `app/routes.ts` the one exception.
- Modules that only a component imports (like `debug-state.ts`) are also built as entry points, because the build does not know which modules the document or a client entry will ask for. The cost is a few small files nobody requests.
- `recordDebugState` stays in production bundles (a `Map` nothing reads). Only the handle, `window.__app`, is absent.
- Styles and images are not covered. The first stylesheet needs its own decision: `<style nonce>` in the document, or a file under `dist/browser` with `style-src 'self'`.
- No hot module replacement: a change rebuilds the bundle and the page is reloaded by hand, losing browser state.
- An entry module's URL does not change when its content does, so a browser revalidates it on every page load (a `304` each). Hashing entry names needs a manifest the Worker imports; do it when the measurements ask for it.
- If Remix ships a way to run `remix/assets` ahead of time, or the app outgrows one hand-kept id per client entry, this decision is the one to supersede.

## Alternatives considered

- **`remix/assets` inside the Worker.** Impossible: it reads source from disk and compiles on request.
- **Running `remix/assets` at build time and saving its output.** It keeps Remix's unbundled modules and import maps, but needs a crawler for the module graph and a manifest of script entries for the Worker, all hand-written against an API meant to answer requests.
- **Vite with the Cloudflare plugin.** A second bundler and dev server for the Worker itself, replacing Wrangler's, to bundle one entry module.
- **A build-time constant (`define`) for development code** instead of `*.dev.ts` modules. Server-rendered components are bundled twice, by esbuild for the browser and by Wrangler for the Worker, and run in Vitest too: the constant would have to be defined identically in all three.
