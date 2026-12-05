import { routes } from '../../routes.ts';
import {
  createAnthropicClient,
  generatePlaylist,
  generateReplacementSong,
  GenerationError,
  type PlaylistDraft,
  type PlaylistRequest,
  type ReplacementRequest,
  type Song,
} from './playlist-generation.ts';
import { readOwnKey } from './own-key-storage.ts';

/**
 * Which way a playlist is asked for (docs/decisions/0003). With an invite that has playlists left
 * today, the browser asks Mezcla, which asks Claude on the owner's key. Otherwise, with a key of
 * the visitor's own saved in this browser, the browser asks Anthropic itself: that request never
 * touches Mezcla. With neither, the visitor is told how to get access.
 */
export type GenerationPath = 'invite' | 'ownKey';

/** What asking came to. `inviteRemaining` is what is now known of the invite: see below. */
export type RequestResult<Answer> =
  | { isAnswered: true; answer: Answer; path: GenerationPath; inviteRemaining: number | null }
  | { isAnswered: false; message: string; inviteRemaining: number | null };

interface Refusal {
  code: string;
  message: string;
  /** What the invite has left, when a refused request stayed counted against it. */
  remainingToday: number | null;
}

const MILLISECONDS_PER_HOUR = 60 * 60 * 1000;

/**
 * Why a playlist cannot be asked for at all, or null when it can: before the visitor is sent to
 * sign in to Apple Music for a playlist nobody will build.
 */
export function findAccessRefusal(inviteRemaining: number | null): string | null {
  const hasPlaylistLeft = inviteRemaining !== null && inviteRemaining > 0;
  const hasAccess = hasPlaylistLeft || readOwnKey() !== null;
  return hasAccess ? null : getNoAccessMessage(inviteRemaining, Date.now());
}

/**
 * Asks for a playlist. `inviteRemaining` is how many playlists the session's invite has left
 * today, or null without an invite; the result carries it back as the server last said it.
 */
export async function requestPlaylist(
  request: PlaylistRequest,
  inviteRemaining: number | null,
): Promise<RequestResult<PlaylistDraft>> {
  let knownRemaining = inviteRemaining;
  const hasPlaylistLeft = knownRemaining !== null && knownRemaining > 0;
  if (hasPlaylistLeft) {
    const response = await askMezcla(routes.playlist.generate.href(), request);
    if (response.refusal === null) {
      const body = response.body as { playlist: PlaylistDraft; remainingToday: number };
      return {
        isAnswered: true,
        answer: body.playlist,
        path: 'invite',
        inviteRemaining: body.remainingToday,
      };
    }
    // Used up since the page was rendered, revoked, or a server with no key for invites: the
    // visitor's own key is next.
    const code = response.refusal.code;
    const isUsedUp = code === 'quota_used_up';
    const isInviteGone = code === 'no_invite';
    const isServerWithoutKey = code === 'not_configured';
    const canFallBack = isUsedUp || isInviteGone || isServerWithoutKey;
    const shouldStop = !canFallBack || (isServerWithoutKey && readOwnKey() === null);
    if (shouldStop) {
      return {
        isAnswered: false,
        message: response.refusal.message,
        inviteRemaining: response.refusal.remainingToday ?? inviteRemaining,
      };
    }
    knownRemaining = getRemainingAfterRefusal(code, knownRemaining);
  }
  const ownKey = readOwnKey();
  if (ownKey === null) {
    return {
      isAnswered: false,
      message: getNoAccessMessage(knownRemaining, Date.now()),
      inviteRemaining: knownRemaining,
    };
  }
  return askAnthropic(ownKey, knownRemaining, (client) => generatePlaylist(client, request));
}

/**
 * Asks for a song to take the place of a rejected one. Replacing does not use up a playlist: an
 * invite is asked whatever it has left today, and the visitor's own key only when the invite is
 * gone or has replaced all it may.
 */
export async function requestReplacementSong(
  request: ReplacementRequest,
  inviteRemaining: number | null,
): Promise<RequestResult<Song>> {
  let knownRemaining = inviteRemaining;
  let refusalMessage = getNoAccessMessage(null, Date.now());
  if (knownRemaining !== null) {
    const response = await askMezcla(routes.playlist.replaceSong.href(), request);
    if (response.refusal === null) {
      const body = response.body as { song: Song };
      return { isAnswered: true, answer: body.song, path: 'invite', inviteRemaining };
    }
    const code = response.refusal.code;
    const isInviteGone = code === 'no_invite';
    const isLimitReached = code === 'replacement_limit_reached';
    const canFallBack = isInviteGone || isLimitReached || code === 'not_configured';
    if (!canFallBack) {
      return { isAnswered: false, message: response.refusal.message, inviteRemaining };
    }
    knownRemaining = isInviteGone ? null : knownRemaining;
    refusalMessage = response.refusal.message;
  }
  const ownKey = readOwnKey();
  if (ownKey === null) {
    return { isAnswered: false, message: refusalMessage, inviteRemaining: knownRemaining };
  }
  return askAnthropic(ownKey, knownRemaining, (client) => generateReplacementSong(client, request));
}

/**
 * Posts a request to one of Mezcla's playlist routes. The body is the request and nothing else:
 * no key and no token of the visitor's goes to Mezcla.
 */
async function askMezcla(
  href: string,
  request: PlaylistRequest | ReplacementRequest,
): Promise<{ refusal: Refusal | null; body: unknown }> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    body = await response.json();
  } catch {
    return {
      refusal: {
        code: 'unreachable',
        message: 'Mezcla could not be reached. Try again.',
        remainingToday: null,
      },
      body: null,
    };
  }
  if (response.ok) {
    return { refusal: null, body };
  }
  return { refusal: readRefusal(body), body: null };
}

function readRefusal(body: unknown): Refusal {
  const error = isRecord(body) ? body.error : undefined;
  const isRefusal =
    isRecord(error) && typeof error.code === 'string' && typeof error.message === 'string';
  if (!isRefusal) {
    return {
      code: 'unknown',
      message: 'Mezcla could not build the playlist. Try again.',
      remainingToday: null,
    };
  }
  const remainingToday = (body as Record<string, unknown>).remainingToday;
  return {
    code: (error as Record<string, unknown>).code as string,
    message: (error as Record<string, unknown>).message as string,
    remainingToday: typeof remainingToday === 'number' ? remainingToday : null,
  };
}

/** What is known of the invite after Mezcla refused with a code the own key may cover. */
function getRemainingAfterRefusal(code: string, inviteRemaining: number | null): number | null {
  if (code === 'quota_used_up') {
    return 0;
  }
  if (code === 'no_invite') {
    return null;
  }
  return inviteRemaining;
}

/** Asks Anthropic from this browser, with the visitor's own key. */
async function askAnthropic<Answer>(
  ownKey: string,
  inviteRemaining: number | null,
  generate: (client: ReturnType<typeof createAnthropicClient>) => Promise<Answer>,
): Promise<RequestResult<Answer>> {
  const client = createAnthropicClient({ apiKey: ownKey, isBrowser: true });
  try {
    const answer = await generate(client);
    return { isAnswered: true, answer, path: 'ownKey', inviteRemaining };
  } catch (error) {
    if (!(error instanceof GenerationError)) {
      throw error;
    }
    return { isAnswered: false, message: getOwnKeyFailureMessage(error), inviteRemaining };
  }
}

function getOwnKeyFailureMessage(error: GenerationError): string {
  if (error.kind === 'key_refused') {
    return 'Anthropic did not accept your API key. Check it, or save another one.';
  }
  if (error.kind === 'rate_limited') {
    return 'Your API key is over its limits at Anthropic. Try again in a while.';
  }
  if (error.kind === 'declined') {
    return 'Claude declined to answer this prompt. Try describing the playlist another way.';
  }
  return `${error.message} Try again.`;
}

/** What a visitor is told when there is no way to ask: no invite, or one used up for today. */
function getNoAccessMessage(inviteRemaining: number | null, timestamp: number): string {
  if (inviteRemaining === null) {
    return 'You have no access yet. Redeem an invite, or save an Anthropic API key of your own on this page.';
  }
  const hours = countHoursUntilReset(timestamp);
  const wait = hours === 1 ? 'in about 1 hour' : `in about ${hours} hours`;
  return `Your invite has built all its playlists for today. The count starts again at midnight UTC, ${wait}. To build one now, save an Anthropic API key of your own on this page.`;
}

/** Whole hours, rounded up, until the next midnight UTC. */
function countHoursUntilReset(timestamp: number): number {
  const now = new Date(timestamp);
  const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((nextMidnight - timestamp) / MILLISECONDS_PER_HOUR));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
