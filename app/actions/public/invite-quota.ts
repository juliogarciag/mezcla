/**
 * How the playlist builder tells the rest of the page what is left of the invite's playlists for
 * today. The server renders the count when the page loads; building a playlist changes it, and
 * the server's answer says the new one. Client entries hydrate apart from each other, so the
 * count crosses between them here, in a module they both import.
 */
const quotaEvents = new EventTarget();
const CHANGE_EVENT = 'change';

let announcedRemaining: number | undefined;

/** Call it from an event handler: the count is the page's, and a server has no page. */
export function sendInviteRemaining(remainingToday: number): void {
  announcedRemaining = remainingToday;
  quotaEvents.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Calls `handleChange` with every count sent, until `signal` aborts. */
export function watchInviteRemaining(
  handleChange: (remainingToday: number) => void,
  signal: AbortSignal,
): void {
  quotaEvents.addEventListener(
    CHANGE_EVENT,
    () => {
      if (announcedRemaining !== undefined) {
        handleChange(announcedRemaining);
      }
    },
    { signal },
  );
}
