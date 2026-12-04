import { clientEntry, ref, type Handle } from 'remix/component';

import { routes } from '../../../routes.ts';
import { recordDebugState } from '../../../ui/public/debug-state.ts';

interface RedeemInviteFormProps {
  /** Why the code that was just posted was refused, or '' when none was. */
  errorMessage: string;
}

/**
 * The form that posts an invite code. It works without JavaScript for a code pasted by hand.
 *
 * An invite link carries its code in the URL fragment (/invite#<code>), which a browser never
 * sends to a server, so the code stays out of request logs. In the browser this component takes
 * the code out of the fragment, removes it from the address bar and from the history entry, and
 * posts the form with it.
 */
export const RedeemInviteForm = clientEntry(
  '/assets/app/actions/invite/public/redeem-invite-form.js#RedeemInviteForm',
  function RedeemInviteForm(handle: Handle<RedeemInviteFormProps>) {
    let form: HTMLFormElement | undefined;
    let codeField: HTMLInputElement | undefined;
    let hasPostedLinkCode = false;
    const signal = handle.signal;

    // A queued task runs in the browser only, once the component is in the page.
    handle.queueTask(() => {
      recordDebugState({
        name: 'redeemInviteForm',
        readState: () => ({ hasPostedLinkCode, errorMessage: handle.props.errorMessage }),
        signal,
      });
      sendFragmentCode();
      // An invite link opened while this page is showing changes the fragment and loads nothing.
      window.addEventListener('hashchange', sendFragmentCode, { signal });
    });

    function sendFragmentCode(): void {
      const code = takeFragmentCode();
      const canSend = code !== '' && form !== undefined && codeField !== undefined;
      if (!canSend) {
        return;
      }
      codeField!.value = code;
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
 * The URL's fragment without its `#`, or '' when there is none. A fragment is removed from the
 * address bar and from the history entry as it is read, so the code is not left where the next
 * person at the browser finds it. Whether it is a code is the server's to say.
 */
function takeFragmentCode(): string {
  const fragment = location.hash.replace(/^#/, '');
  if (fragment === '') {
    return '';
  }
  history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}
