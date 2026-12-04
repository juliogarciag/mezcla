import { getCspNonce } from 'remix/middleware/csp';
import { createController } from 'remix/router';

import { routes } from '../routes.ts';
import { HomePage } from './home-page.tsx';

export function createRootController() {
  return createController(routes, {
    actions: {
      home(context) {
        return context.render(<HomePage nonce={getCspNonce(context)} access={context.access} />);
      },
    },
  });
}
