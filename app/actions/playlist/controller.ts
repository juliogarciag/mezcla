import type Anthropic from '@anthropic-ai/sdk';
import type { D1Database } from '@cloudflare/workers-types';
import { createController } from 'remix/router';

import {
  consumeInvitePlaylist,
  consumeInviteReplacement,
  restoreInvitePlaylist,
  restoreInviteReplacement,
} from '../../data/invites.ts';
import type { Access } from '../../middleware/access.ts';
import { routes } from '../../routes.ts';
import { buildDeveloperToken, type AppleMusicKey } from './developer-token.ts';
import {
  createAnthropicClient,
  generatePlaylist,
  generateReplacementSong,
  GenerationError,
  readPlaylistRequest,
  readReplacementRequest,
} from '../public/playlist-generation.ts';

/** What the playlist routes take from the platform (AppRouterOptions, app/router.ts). */
export interface PlaylistControllerOptions {
  /** The owner's Anthropic API key. Without it the invite's routes answer "not configured". */
  anthropicApiKey: string | undefined;
  anthropicBaseUrl: string | undefined;
  fetchAnthropic: typeof fetch | undefined;
  /** The owner's MusicKit key. Without it the developer token route answers "not configured". */
  appleMusicKey: AppleMusicKey | undefined;
}

/**
 * What the browser reads in a refusal: `{ error: { code, message } }`, with `remainingToday`
 * when the refused request stayed counted. The browser decides what
 * to do by the code (app/actions/public/playlist-requests.ts).
 */
type RefusalCode =
  | 'invalid_request'
  | 'no_invite'
  | 'quota_used_up'
  | 'replacement_limit_reached'
  | 'not_configured'
  | 'generation_failed';

// The biggest body a route here accepts is a replacement request: a prompt and 101 songs.
const REQUEST_BODY_MAX_BYTES = 64 * 1024;

const ANTHROPIC_NOT_CONFIGURED_MESSAGE =
  'Invites cannot build playlists yet: this server has no Anthropic API key (ANTHROPIC_API_KEY).';
const APPLE_MUSIC_NOT_CONFIGURED_MESSAGE =
  'Apple Music is not configured on this server (APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_MUSIC_PRIVATE_KEY).';

/**
 * The server's part of building a playlist (docs/decisions/0003). It signs Apple Music developer
 * tokens for any visitor, and it asks Claude on the owner's key for a visitor with an invite,
 * counting each request against the invite first. Searching Apple's catalog, signing in to Apple
 * Music and saving the playlist all happen in the browser: no route here takes a Music User
 * Token, or the visitor's own Anthropic key.
 */
export function createPlaylistController(options: PlaylistControllerOptions) {
  const client =
    options.anthropicApiKey === undefined
      ? undefined
      : createAnthropicClient({
          apiKey: options.anthropicApiKey,
          baseUrl: options.anthropicBaseUrl,
          fetch: options.fetchAnthropic,
          isBrowser: false,
        });

  return createController(routes.playlist, {
    actions: {
      async developerToken(context) {
        if (options.appleMusicKey === undefined) {
          return refuse(503, 'not_configured', APPLE_MUSIC_NOT_CONFIGURED_MESSAGE);
        }
        try {
          const developerToken = await buildDeveloperToken({
            key: options.appleMusicKey,
            // The token works from this app's pages only, wherever the app is served.
            origin: context.url.origin,
            timestamp: Date.now(),
          });
          return Response.json(developerToken, { headers: { 'Cache-Control': 'no-store' } });
        } catch (error) {
          // The private key is not one WebCrypto can sign with. The message is the owner's to
          // read, in the Worker's log.
          console.error('Could not sign an Apple Music developer token:', error);
          return refuse(503, 'not_configured', APPLE_MUSIC_NOT_CONFIGURED_MESSAGE);
        }
      },

      async generate(context) {
        const request = readPlaylistRequest(await readJsonBody(context.request));
        if (request === null) {
          return refuse(400, 'invalid_request', 'That is not a request for a playlist.');
        }
        return answerOnOwnerKey({
          access: context.access,
          client,
          database: context.database,
          consume: consumeInvitePlaylist,
          restore: restoreInvitePlaylist,
          usedUpCode: 'quota_used_up',
          usedUpMessage:
            'This invite has built all its playlists for today. The count starts again at midnight UTC.',
          async generate(readyClient, quota) {
            const playlist = await generatePlaylist(readyClient, request);
            return { playlist, remainingToday: quota.remainingToday };
          },
        });
      },

      async replaceSong(context) {
        const request = readReplacementRequest(await readJsonBody(context.request));
        if (request === null) {
          return refuse(400, 'invalid_request', 'That is not a request for a replacement song.');
        }
        return answerOnOwnerKey({
          access: context.access,
          client,
          database: context.database,
          consume: consumeInviteReplacement,
          restore: restoreInviteReplacement,
          usedUpCode: 'replacement_limit_reached',
          usedUpMessage:
            'This invite has replaced all the songs it may today. The count starts again at midnight UTC.',
          async generate(readyClient) {
            return { song: await generateReplacementSong(readyClient, request) };
          },
        });
      },
    },
  });
}

interface OwnerKeyAnswerOptions<Quota extends { isAllowed: boolean }> {
  access: Access;
  client: Anthropic | undefined;
  database: D1Database;
  /** Counts the request against the invite, when the invite has one left today. */
  consume: (database: D1Database, inviteId: number, timestamp: number) => Promise<Quota>;
  /** Takes the count back. */
  restore: (database: D1Database, inviteId: number, timestamp: number) => Promise<void>;
  usedUpCode: RefusalCode;
  usedUpMessage: string;
  /** Asks Claude, and returns the body of the answer to the browser. */
  generate: (client: Anthropic, quota: Quota) => Promise<unknown>;
}

/**
 * Answers a request that spends the owner's Anthropic key: only for an invite, and only once the
 * request is counted against it. The count is given back when the request cost the owner
 * nothing. It is kept when Anthropic answered, even with nothing usable: a visitor who could get
 * refusals and cut-off answers for free could spend the owner's key without end.
 */
async function answerOnOwnerKey<Quota extends { isAllowed: boolean }>(
  options: OwnerKeyAnswerOptions<Quota>,
): Promise<Response> {
  const access = options.access;
  if (access.kind !== 'invite') {
    return refuse(403, 'no_invite', 'Only a visitor with an invite builds playlists here.');
  }
  // Before the count: a server that cannot ask Claude uses up nothing.
  if (options.client === undefined) {
    return refuse(503, 'not_configured', ANTHROPIC_NOT_CONFIGURED_MESSAGE);
  }
  const inviteId = access.invite.inviteId;
  // One reading of the clock: what is given back comes off the day it was counted on.
  const timestamp = Date.now();
  const quota = await options.consume(options.database, inviteId, timestamp);
  if (!quota.isAllowed) {
    return refuse(429, options.usedUpCode, options.usedUpMessage);
  }
  try {
    return Response.json(await options.generate(options.client, quota));
  } catch (error) {
    const isBilled = error instanceof GenerationError && error.isBilled;
    if (!isBilled) {
      await giveBack(options, inviteId, timestamp);
    }
    if (!(error instanceof GenerationError)) {
      throw error;
    }
    // Which kind is the owner's to know: their key, their limits. The visitor may try again.
    console.error(`Anthropic gave no answer on the owner's key (${error.kind}):`, error.message);
    // A request that stays counted tells the page what is left, so its number follows.
    const hasRemaining = isBilled && 'remainingToday' in quota;
    const remaining = hasRemaining ? { remainingToday: quota.remainingToday } : {};
    return refuse(502, 'generation_failed', getFailureMessage(error), remaining);
  }
}

/** Takes the count back. A database that fails here must not hide why Claude gave nothing. */
async function giveBack<Quota extends { isAllowed: boolean }>(
  options: OwnerKeyAnswerOptions<Quota>,
  inviteId: number,
  timestamp: number,
): Promise<void> {
  try {
    await options.restore(options.database, inviteId, timestamp);
  } catch (error) {
    console.error(`Could not give the count back to invite ${inviteId}:`, error);
  }
}

function getFailureMessage(error: GenerationError): string {
  if (error.kind === 'declined') {
    return 'Claude declined to answer this prompt, which still counted against your invite. Try describing the playlist another way.';
  }
  if (error.isBilled) {
    return 'The answer from Claude could not be used, and it still counted against your invite. Try again, or ask for fewer songs.';
  }
  return 'Claude could not be asked just now. Nothing was counted against your invite: try again.';
}

function refuse(
  status: number,
  code: RefusalCode,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  return Response.json({ error: { code, message }, ...extra }, { status });
}

/**
 * The JSON a request carries, or undefined when its body is too big, or is not JSON. The body is
 * read up to the limit and no further, whatever its `Content-Length` says.
 */
async function readJsonBody(request: Request): Promise<unknown> {
  if (request.body === null) {
    return undefined;
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let byteCount = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) {
      break;
    }
    byteCount += chunk.value.byteLength;
    if (byteCount > REQUEST_BODY_MAX_BYTES) {
      await reader.cancel();
      return undefined;
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode());
  } catch {
    return undefined;
  }
}
