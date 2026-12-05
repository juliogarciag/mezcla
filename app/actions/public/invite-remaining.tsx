import { clientEntry, type Handle } from 'remix/component';

import { recordDebugState } from '../../ui/public/debug-state.ts';
import { watchInviteRemaining } from './invite-quota.ts';

interface InviteRemainingProps {
  /** What was left of the invite's playlists for today when the server rendered the page. */
  remainingToday: number;
}

/**
 * How many playlists the invite has left today. The number goes down as the playlist builder,
 * elsewhere on the page, builds one (invite-quota.ts).
 */
export const InviteRemaining = clientEntry(
  '/assets/app/actions/public/invite-remaining.js#InviteRemaining',
  function InviteRemaining(handle: Handle<InviteRemainingProps>) {
    let sentRemaining: number | undefined;
    const signal = handle.signal;

    // A queued task runs in the browser only, once the component is in the page.
    handle.queueTask(() => {
      recordDebugState({
        name: 'inviteRemaining',
        readState: () => ({ remainingToday: sentRemaining ?? handle.props.remainingToday }),
        signal,
      });
      watchInviteRemaining((remainingToday) => {
        sentRemaining = remainingToday;
        void handle.update();
      }, signal);
    });

    return () => (
      <output data-invite-remaining>{sentRemaining ?? handle.props.remainingToday}</output>
    );
  },
);
