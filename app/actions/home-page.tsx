import type { Handle } from 'remix/component';

import type { InviteAccess } from '../data/invites.ts';
import type { Access } from '../middleware/access.ts';
import { routes } from '../routes.ts';
import { Document } from '../ui/document.tsx';
import { OwnKeyPanel } from './public/own-key-panel.tsx';

interface HomePageProps {
  /** The request's content security policy nonce, for the document's script tag. */
  nonce: string | undefined;
  access: Access;
}

/**
 * The home page shows which way in the visitor has. The server knows about the invite; whether
 * the browser holds a key of the visitor's own is known in the browser only, so that part is the
 * `OwnKeyPanel` client entry.
 */
export function HomePage(handle: Handle<HomePageProps>) {
  return () => {
    const access = handle.props.access;
    const isInviteActive = access.kind === 'invite';
    return (
      <Document title="Mezcla" nonce={handle.props.nonce}>
        <h1>Mezcla</h1>
        <p>Turns a prompt into an Apple Music playlist. There is nothing to build yet.</p>
        <h2>Access</h2>
        {access.kind === 'invite' ? <InviteStatus invite={access.invite} /> : null}
        <OwnKeyPanel isInviteActive={isInviteActive} invitePageUrl={routes.invite.show.href()} />
      </Document>
    );
  };
}

function InviteStatus(handle: Handle<{ invite: InviteAccess }>) {
  return () => {
    const invite = handle.props.invite;
    return (
      <section data-access="invite">
        <p>
          You are using the invite for <strong data-invite-label>{invite.label}</strong>:{' '}
          <output data-invite-remaining>{invite.remainingToday}</output> of {invite.dailyQuota}{' '}
          playlists left today. The count starts again at midnight UTC.
        </p>
        <form method="post" action={routes.invite.leave.href()}>
          <button type="submit">Stop using this invite</button>
        </form>
      </section>
    );
  };
}
