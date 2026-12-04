import { css, type Handle } from 'remix/component';

import type { InviteAccess } from '../data/invites.ts';
import type { Access } from '../middleware/access.ts';
import { routes } from '../routes.ts';
import { Document } from '../ui/document.tsx';
import { InviteRemaining } from './public/invite-remaining.tsx';
import { OwnKeyPanel } from './public/own-key-panel.tsx';
import { PlaylistBuilder } from './public/playlist-builder.tsx';

interface HomePageProps {
  /** The request's content security policy nonce, for the document's script tag. */
  nonce: string | undefined;
  access: Access;
}

/**
 * The home page is the playlist builder, and under it which way in the visitor has. The server
 * knows about the invite, and says both ways in to a visitor without one, with or without
 * JavaScript. Whether the browser holds a
 * key of the visitor's own is known in the browser only, so that part is the `OwnKeyPanel`
 * client entry.
 */
export function HomePage(handle: Handle<HomePageProps>) {
  return () => {
    const access = handle.props.access;
    const isInviteActive = access.kind === 'invite';
    return (
      <Document title="Mezcla" nonce={handle.props.nonce}>
        <main
          mix={css({
            maxWidth: '42rem',
            margin: '0 auto',
            padding: '1.5rem 1rem',
            fontFamily: 'system-ui, sans-serif',
            color: '#111827',
          })}
        >
          <h1>Mezcla</h1>
          <PlaylistBuilder
            inviteRemainingToday={isInviteActive ? access.invite.remainingToday : null}
          />
          <h2>Access</h2>
          {access.kind === 'invite' ? (
            <InviteStatus invite={access.invite} />
          ) : (
            <p data-access="none">
              You are not using an invite. There are two ways in:{' '}
              <a href={routes.invite.show.href()}>redeem an invite</a>, or use an Anthropic API key
              of your own.
            </p>
          )}
          <OwnKeyPanel isInviteActive={isInviteActive} />
        </main>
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
          <InviteRemaining remainingToday={invite.remainingToday} /> of {invite.dailyQuota}{' '}
          playlists left today. The count starts again at midnight UTC.
        </p>
        <form method="post" action={routes.invite.leave.href()}>
          <button type="submit">Stop using this invite</button>
        </form>
      </section>
    );
  };
}
