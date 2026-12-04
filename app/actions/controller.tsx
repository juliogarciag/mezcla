import { getCspNonce } from 'remix/middleware/csp';
import { redirect } from 'remix/response/redirect';
import { createController } from 'remix/router';

import { incrementSessionCount, readSessionCount } from '../data/session-count.ts';
import { routes } from '../routes.ts';
import { HomePage } from './home-page.tsx';

export function createRootController() {
  return createController(routes, {
    actions: {
      home(context) {
        return context.render(
          <HomePage
            nonce={getCspNonce(context)}
            sessionCount={readSessionCount(context.session)}
          />,
        );
      },
      sessionCount(context) {
        incrementSessionCount(context.session);
        return redirect(routes.home.href());
      },
    },
  });
}
