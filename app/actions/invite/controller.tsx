import { getCspNonce } from 'remix/middleware/csp';
import { FormDataParseError, MultipartParseError } from 'remix/form-data-parser';
import { formData } from 'remix/middleware/form-data';
import { redirect } from 'remix/response/redirect';
import { createController, type Middleware } from 'remix/router';

import { readInviteCode } from '../../data/invite-code.ts';
import { findInviteIdByCode } from '../../data/invites.ts';
import { clearSessionInviteId, writeSessionInviteId } from '../../data/session-invite.ts';
import { routes } from '../../routes.ts';
import { InvitePage } from './invite-page.tsx';

// One message for a code that is malformed, unknown or revoked: which one is the owner's to know.
const REFUSED_CODE_MESSAGE = 'That invite code is not valid. Check it, or ask for a new one.';

// The redeem form posts one short text field. Anything bigger is not a code.
const REDEEM_FORM_LIMITS = { maxFiles: 0, maxParts: 4, maxTotalSize: 4096 };

/**
 * Answers a body that `formData()` could not parse, or that is over the limits above, with the
 * status of a bad request. Without it the error would leave the router as a server error.
 */
const refuseUnreadableForm: Middleware = async (_context, next) => {
  try {
    return await next();
  } catch (error) {
    const isUnreadableForm =
      error instanceof FormDataParseError || error instanceof MultipartParseError;
    if (!isUnreadableForm) {
      throw error;
    }
    return new Response(REFUSED_CODE_MESSAGE, { status: 400 });
  }
};

export function createInviteController() {
  return createController(routes.invite, {
    actions: {
      show(context) {
        return context.render(
          <InvitePage nonce={getCspNonce(context)} access={context.access} errorMessage="" />,
        );
      },
      redeem: {
        middleware: [refuseUnreadableForm, formData(REDEEM_FORM_LIMITS)],
        async handler(context) {
          const code = readInviteCode(context.formData.get('code'));
          const inviteId = code === null ? null : await findInviteIdByCode(context.database, code);
          if (inviteId === null) {
            return context.render(
              <InvitePage
                nonce={getCspNonce(context)}
                access={context.access}
                errorMessage={REFUSED_CODE_MESSAGE}
              />,
              { status: 400 },
            );
          }
          writeSessionInviteId(context.session, inviteId);
          return redirect(routes.home.href(), 303);
        },
      },
      leave(context) {
        clearSessionInviteId(context.session);
        return redirect(routes.home.href(), 303);
      },
    },
  });
}
