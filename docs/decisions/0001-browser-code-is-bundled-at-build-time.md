# 1. Browser code is bundled at build time and served as static assets

Status: accepted (2026-12-04, ticket #1)

## Context

Mezcla needs JavaScript in the browser from the start: a visitor with their own Anthropic API key calls Anthropic from the browser, so the playlist builder cannot be server-rendered forms alone.

Remix 3 hydrates components marked with `clientEntry(id, component)` once a browser entry module calls `run()`. Its own way to get that code to the browser is `remix/assets`: a fetch handler that compiles each source file when the browser asks for it, reading it from disk, with `render({ assets })` turning a `file:` entry id into a URL, an import map and preloads.

A Cloudflare Worker has no file system at request time and cannot run a compiler, so `remix/assets` cannot run inside it. What a Worker does have is Workers Static Assets: a directory uploaded with the deploy, which Cloudflare serves itself without running the Worker.

## Decision

- **esbuild bundles the browser code before Wrangler runs.** `tools/build-browser.js` (which calls `tools/browser-bundle.js`) is Wrangler's `build.command`, so `wrangler dev` runs it (again whenever a file under `app/` changes) and so does `wrangler deploy`. There is no separate build step to remember.
- **The browser is served only `public/` folders.** Every module directly inside a `public/` folder under `app/` is an entry point. Whether the browser can load a file is readable from its path, the convention Remix's guides use for `remix/assets`.
- **The URL of a module is its path.** `app/ui/public/entry.ts` is written to `dist/browser/assets/app/ui/public/entry.js` and served at `/assets/app/ui/public/entry.js`. There is no manifest: the server knows the URL of a module without reading the build's output, so tests and typecheck never need a build.
- **A client entry's id is its public URL**: `clientEntry('/assets/app/actions/public/click-counter.js#ClickCounter', ...)`. `render()` takes no asset server and uses the id as the module URL. The id is written by hand, so `tools/browser-bundle.test.ts` builds the bundle and fails when an id, or any other `/assets/` URL written in `app/`, is not a file the build wrote.
- **Code that entry points share goes into chunks** (`splitting`), so the page runs one copy of `remix/component`, the one that `run()` started. Chunk names carry a content hash. Entry modules keep stable names and are served with Cloudflare's default `must-revalidate` caching.
- **No import map.** npm packages are bundled, so the browser never resolves a bare specifier, and `remix/multiple-import-maps-polyfill` is not needed.
- **The content security policy stays nonce-only.** The document's one `<script type="module">` carries the request's nonce; the modules it imports, statically or with `import()`, are allowed with it. The policy needs no `'self'` and no `'strict-dynamic'` in `script-src`.
- **The build refuses to publish server code.** After bundling, it reads the list of modules esbuild put in the bundle and throws when one of the app's is neither in a `public/` folder nor `app/routes.ts`. Lint flags such an import earlier, but the build is where it cannot be missed: it also sees dynamic imports and what `app/routes.ts` imports.
- **The entry module refuses to load a component from anywhere but `/assets/app/` on its own origin.** The module URL of a client entry is read from the page, and a module imported by a script with the nonce is allowed by the policy whatever its origin.
- **Development builds differ by one constant.** `pnpm dev` sets `MEZCLA_BUILD=development`, and the build then defines `isDevelopmentBuild` as true, writes source maps and minifies nothing. `app/ui/public/entry.ts` sets `window.__app` under `if (isDevelopmentBuild)`. Any other value builds the production bundle, where the constant is false and minification removes the branch, so a deploy cannot ship the debug handle by forgetting a flag (`pnpm release` also sets `MEZCLA_BUILD=production`). The constant exists in the browser build only: code under it belongs in a module the Worker never renders and Vitest never imports, like the entry module.

## Consequences

- Browser code is ordinary TypeScript and TSX under `app/`, typechecked and linted with the rest. A component is server-rendered and hydrated from the same module.
- A module in a `public/` folder, and everything it imports, is public. Importing server code from one publishes that code, so lint keeps their relative imports inside `public/` folders, with `app/routes.ts` the one exception.
- Modules that only another public module imports (like `debug-state.ts`) are also built as entry points, because the build does not know which modules the document or a client entry will ask for. The cost is a few small files nobody requests.
- `recordDebugState` stays in production bundles (a `Map` nothing reads), because components that the Worker also renders call it. Only the handle, `window.__app`, is absent.
- Styles and images are not covered. The first stylesheet needs its own decision: `<style nonce>` in the document, or a file under `dist/browser` with `style-src 'self'`.
- No hot module replacement: a change rebuilds the bundle and the page is reloaded by hand, losing browser state.
- An entry module's URL does not change when its content does, so a browser revalidates it on every page load (a `304` each). Hashing entry names needs a manifest the Worker imports; do it when the measurements ask for it.
- If Remix ships a way to run `remix/assets` ahead of time, or the app outgrows one hand-kept id per client entry, this decision is the one to supersede.

## Alternatives considered

- **`remix/assets` inside the Worker.** Impossible: it reads source from disk and compiles on request.
- **`clientEntry(import.meta.url, ...)`, as Remix's guides write it, with our own resolver.** Wrangler bundles the Worker into one module, so on the server `import.meta.url` is the same for every component and no longer names its source file.
- **Running `remix/assets` at build time and saving its output.** It keeps Remix's unbundled modules and import maps, but needs a crawler for the module graph and a manifest of script entries for the Worker, all hand-written against an API meant to answer requests.
- **Vite with the Cloudflare plugin.** It would bring a manifest, hashed names, CSS and hot module replacement, three of which are listed above as gaps. It would also replace Wrangler as the Worker's bundler and dev server and put a second configuration between Remix and the platform, for what is today one entry module and one component. It is the first thing to reconsider when those gaps start to cost.
- **`*.dev.ts` modules built in place of their namesake** (the first version of this ticket). Swapping an entry point's output does not change what other modules import, so it was only sound for the entry module, and a `*.dev.tsx` slipped past it into production.
- **A constant defined for every bundle**, so that server-rendered components could have development-only code too. It would have to be defined identically for esbuild, Wrangler and Vitest; nothing needs it yet.
