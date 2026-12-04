import type { D1Database } from '@cloudflare/workers-types';
import { createCookie } from 'remix/cookie';
import { cop } from 'remix/middleware/cop';
import { render } from 'remix/middleware/render';
import { session } from 'remix/middleware/session';
import { createRouter, type RouterContext } from 'remix/router';

import { createRootController } from './actions/controller.tsx';
import { createInviteController } from './actions/invite/controller.tsx';
import { createDatabaseSessionStorage, SESSION_MAX_AGE_SECONDS } from './data/session-storage.ts';
import { loadAccess } from './middleware/access.ts';
import { loadContentSecurityPolicy } from './middleware/content-security-policy.ts';
import { loadDatabase } from './middleware/database.ts';
import { routes } from './routes.ts';

/** Everything the app takes from the platform. The Worker entry reads it from its bindings. */
export interface AppRouterOptions {
  database: D1Database;
  /** Signs the session cookie. */
  sessionSecret: string;
}

type AppContext = RouterContext<ReturnType<typeof createAppRouter>>;

declare module 'remix' {
  interface RouterTypes {
    context: AppContext;
  }
}

export function createAppRouter(options: AppRouterOptions) {
  // session() adds `Secure` to the cookie whenever the request came over HTTPS.
  const sessionCookie = createCookie('mezcla_session', {
    secrets: [options.sessionSecret],
    httpOnly: true,
    sameSite: 'Lax',
    maxAge: SESSION_MAX_AGE_SECONDS,
    path: '/',
  });

  const router = createRouter({
    middleware: [
      // Refuses a POST that another site's page sent from the user's browser.
      cop(),
      session(sessionCookie, createDatabaseSessionStorage(options.database)),
      loadDatabase(options.database),
      // After session(): asks the database whether the session's invite still gives access.
      loadAccess(options.database),
      // Before render(), which puts the policy's nonce on the tags it generates.
      loadContentSecurityPolicy(),
      // No asset server: a client entry's id is already the URL the browser loads it from.
      render(),
    ],
  });

  router.map(routes, createRootController());
  router.map(routes.invite, createInviteController());

  return router;
}
