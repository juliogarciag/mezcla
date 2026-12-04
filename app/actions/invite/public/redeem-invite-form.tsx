import { clientEntry, ref, type Handle } from 'remix/component';

import { routes } from '../../../routes.ts';
import { recordDebugState } from '../../../ui/public/debug-state.ts';

interface RedeemInviteFormProps {
  /** Why the code that was just posted was refused, or '' when none was. */
  errorMessage: string;
  /** Whether the session already has an invite, which redeeming another code replaces. */
  isInviteActive: boolean;
}

// What a code looks like (app/data/invite-code.ts). Whether it is one is the server's to say.
const CODE_SHAPE = /^[0-9a-f]{32}$/i;

/**
 * The form that posts an invite code. It works without JavaScript for a code pasted by hand.
 *
 * An invite link carries its code in the URL fragment (/invite#<code>), which a browser never
 * sends to a server, so the code stays out of request logs. In the browser this component takes
 * the code out of the fragment, removes it from the address bar and from the history entry, and
 * posts the form with it.
 *
 * It does not post by itself when the session already has an invite: any site can send a visitor
 * to a link, and a link must not be able to swap the visitor's invite for another unseen. The
 * code is put in the field and the visitor decides.
 */
export const RedeemInviteForm = clientEntry(
  '/assets/app/actions/invite/public/redeem-invite-form.js#RedeemInviteForm',
  function RedeemInviteForm(handle: Handle<RedeemInviteFormProps>) {
    let form: HTMLFormElement | undefined;
    let codeField: HTMLInputElement | undefined;
    let hasPostedLinkCode = false;
    // A link's code that waits in the field for the visitor, because it would replace an invite.
    let hasHeldLinkCode = false;
    const signal = handle.signal;

    // A queued task runs in the browser only, once the component is in the page.
    handle.queueTask(() => {
      recordDebugState({
        name: 'redeemInviteForm',
        readState: () => ({
          hasPostedLinkCode,
          hasHeldLinkCode,
          errorMessage: handle.props.errorMessage,
        }),
        signal,
      });
      sendFragmentCode();
      // An invite link opened while this page is showing changes the fragment and loads nothing.
      window.addEventListener('hashchange', sendFragmentCode, { signal });
    });

    function sendFragmentCode(): void {
      const code = takeFragmentCode();
      const canFill = code !== '' && form !== undefined && codeField !== undefined;
      if (!canFill) {
        return;
      }
      codeField!.value = code;
      if (handle.props.isInviteActive) {
        hasHeldLinkCode = true;
        return;
      }
      hasPostedLinkCode = true;
      form!.requestSubmit();
    }

    return () => {
      const errorMessage = handle.props.errorMessage;
      return (
        <form method="post" action={routes.invite.redeem.href()} mix={ref((node) => (form = node))}>
          <label>
            Invite code{' '}
            <input
              name="code"
              type="text"
              required
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
              size={36}
              aria-invalid={errorMessage === '' ? undefined : true}
              mix={ref((node) => (codeField = node))}
            />
          </label>{' '}
          <button type="submit">Redeem</button>
          {errorMessage === '' ? null : <p role="alert">{errorMessage}</p>}
        </form>
      );
    };
  },
);

/**
 * The code in the URL's fragment, or '' when the fragment is not shaped like one. A code is
 * removed from the address bar and from the history entry as it is read, so it is not left where
 * the next person at the browser finds it. Any other fragment is left alone.
 */
function takeFragmentCode(): string {
  const fragment = location.hash.replace(/^#/, '').trim();
  if (!CODE_SHAPE.test(fragment)) {
    return '';
  }
  history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  return fragment;
}
