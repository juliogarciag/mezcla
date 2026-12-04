import type { D1Database } from '@cloudflare/workers-types';

import { createAppRouter } from './app/router.ts';

/** The Worker's bindings: `DB` from wrangler.jsonc, the rest from secrets (.dev.vars locally). */
interface Env {
  DB: D1Database;
  SESSION_SECRET?: string;
}

// A secret someone could guess lets them sign session cookies.
const MIN_SESSION_SECRET_LENGTH = 32;

type AppRouter = ReturnType<typeof createAppRouter>;

// Built on the first request, which is the first time the bindings can be read.
let router: AppRouter | undefined;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await loadRouter(env).fetch(request);
    } catch (error) {
      console.error(error);
      return new Response('Internal Server Error', { status: 500 });
    }
  },
};

function loadRouter(env: Env): AppRouter {
  router ??= createAppRouter({
    database: env.DB,
    sessionSecret: readSessionSecret(env),
  });
  return router;
}

function readSessionSecret(env: Env): string {
  const secret = env.SESSION_SECRET ?? '';
  if (secret.length < MIN_SESSION_SECRET_LENGTH) {
    throw new Error(
      `SESSION_SECRET is not set, or is shorter than ${MIN_SESSION_SECRET_LENGTH} characters. See .dev.vars.example.`,
    );
  }
  return secret;
}
