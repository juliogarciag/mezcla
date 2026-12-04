import type { D1Database } from '@cloudflare/workers-types';

import { createAppRouter } from './app/router.ts';

/** The Worker's bindings: `DB` from wrangler.jsonc, the rest from secrets (.dev.vars locally). */
interface Env {
  DB: D1Database;
  SESSION_SECRET?: string;
}

type AppRouter = ReturnType<typeof createAppRouter>;

// Built on the first request, which is the first time the bindings can be read.
let router: AppRouter | undefined;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await getRouter(env).fetch(request);
    } catch (error) {
      console.error(error);
      return new Response('Internal Server Error', { status: 500 });
    }
  },
};

function getRouter(env: Env): AppRouter {
  router ??= createAppRouter({
    database: env.DB,
    sessionSecret: readSessionSecret(env),
  });
  return router;
}

function readSessionSecret(env: Env): string {
  const hasNoSecret = env.SESSION_SECRET === undefined || env.SESSION_SECRET === '';
  if (hasNoSecret) {
    throw new Error('SESSION_SECRET is not set. See .dev.vars.example.');
  }
  return env.SESSION_SECRET as string;
}
