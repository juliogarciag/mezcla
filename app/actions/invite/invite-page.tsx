import type { Handle } from 'remix/component';

import type { Access } from '../../middleware/access.ts';
import { routes } from '../../routes.ts';
import { Document } from '../../ui/document.tsx';
import { RedeemInviteForm } from './public/redeem-invite-form.tsx';

interface InvitePageProps {
  /** The request's content security policy nonce, for the document's script tag. */
  nonce: string | undefined;
  access: Access;
  /** Why the code that was just posted was refused, or '' when none was. */
  errorMessage: string;
}

export function InvitePage(handle: Handle<InvitePageProps>) {
  return () => {
    const access = handle.props.access;
    return (
      <Document title="Redeem an invite · Mezcla" nonce={handle.props.nonce}>
        <h1>Redeem an invite</h1>
        <p>
          An invite lets you build playlists without an Anthropic API key of your own. If you opened
          an invite link, its code is redeemed by itself. Otherwise paste the code here.
        </p>
        {access.kind === 'invite' ? (
          <p data-current-invite>
            You are already using the invite for <strong>{access.invite.label}</strong>. Redeeming
            another code replaces it.
          </p>
        ) : null}
        <RedeemInviteForm
          errorMessage={handle.props.errorMessage}
          isInviteActive={access.kind === 'invite'}
        />
        <p>
          <a href={routes.home.href()}>Back to Mezcla</a>
        </p>
      </Document>
    );
  };
}
