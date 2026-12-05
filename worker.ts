import type { D1Database } from '@cloudflare/workers-types';

import type { AppleMusicKey } from './app/actions/playlist/developer-token.ts';
import { createAppRouter } from './app/router.ts';

/** The Worker's bindings: `DB` from wrangler.jsonc, the rest from secrets (.dev.vars locally). */
interface Env {
  DB: D1Database;
  SESSION_SECRET?: string;
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_BASE_URL?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_MUSIC_PRIVATE_KEY?: string;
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
    anthropicApiKey: readOptionalSecret(env.ANTHROPIC_API_KEY),
    anthropicBaseUrl: readOptionalSecret(env.ANTHROPIC_BASE_URL),
    appleMusicKey: readAppleMusicKey(env),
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

/** A secret that is not set, or set to nothing (.dev.vars.example), is not there. */
function readOptionalSecret(value: string | undefined): string | undefined {
  const secret = value?.trim() ?? '';
  return secret === '' ? undefined : secret;
}

/** The MusicKit key, when all three of its parts are set. */
function readAppleMusicKey(env: Env): AppleMusicKey | undefined {
  const teamId = readOptionalSecret(env.APPLE_TEAM_ID);
  const keyId = readOptionalSecret(env.APPLE_KEY_ID);
  const privateKey = readOptionalSecret(env.APPLE_MUSIC_PRIVATE_KEY);
  const hasEveryPart = teamId !== undefined && keyId !== undefined && privateKey !== undefined;
  return hasEveryPart ? { teamId, keyId, privateKey } : undefined;
}
