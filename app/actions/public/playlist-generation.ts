import Anthropic from '@anthropic-ai/sdk';

/**
 * Asking Claude for a playlist, and for one replacement song. One module for both ways in
 * (docs/decisions/0003): the Worker runs it with the owner's key for a visitor with an invite,
 * and the browser runs it with the visitor's own key. So the prompts, the answer's schema, the
 * output budget, the limits on what is asked and the reading of the answer cannot differ between
 * the two. It is in a `public/` folder because the browser is served it: nothing here is secret.
 */

/** The model both ways in use. */
const PLAYLIST_MODEL = 'claude-sonnet-5-5';

export const PROMPT_MAX_LENGTH = 500;
export const SONG_COUNTS: readonly number[] = [10, 15, 25, 50, 75, 100];
export const DEFAULT_SONG_COUNT = 25;
/** The longest list a replacement is asked against: the biggest playlist. */
const REPLACEMENT_LIST_MAX_LENGTH = 100;
/** No artist or title is longer. It bounds what a request carries and what an answer may hold. */
export const SONG_TEXT_MAX_LENGTH = 200;
const PLAYLIST_NAME_MAX_LENGTH = 100;
const PLAYLIST_DESCRIPTION_MAX_LENGTH = 200;

// One replacement song with its JSON wrapper.
const REPLACEMENT_MAX_TOKENS = 200;
const REQUEST_TIMEOUT_MILLISECONDS = 90_000;

export interface Song {
  artist: string;
  title: string;
}

export interface PlaylistDraft {
  name: string;
  description: string;
  songs: Song[];
}

export interface PlaylistRequest {
  prompt: string;
  songCount: number;
}

export interface ReplacementRequest {
  prompt: string;
  /** The list as it is, which the replacement must not repeat. */
  currentSongs: Song[];
  rejectedSong: Song;
}

/**
 * Why no playlist came back. `key_refused`: Anthropic did not accept the API key.
 * `rate_limited`: the key is over its limits. `declined`: Claude would not answer this prompt.
 * `unreadable_answer`: the answer was cut off or is not what was asked for. `unavailable`:
 * anything else, from the network to Anthropic's servers.
 */
export type GenerationFailureKind =
  'key_refused' | 'rate_limited' | 'declined' | 'unreadable_answer' | 'unavailable';

export class GenerationError extends Error {
  kind: GenerationFailureKind;
  /**
   * Whether Anthropic may have charged for the request: it answered (a refusal, a cut-off or
   * unusable answer), or it was still working when the wait ended. An error status and a
   * connection that never opened cost nothing.
   */
  isBilled: boolean;

  constructor(kind: GenerationFailureKind, message: string, isBilled: boolean) {
    super(message);
    this.name = 'GenerationError';
    this.kind = kind;
    this.isBilled = isBilled;
  }
}

interface AnthropicClientOptions {
  apiKey: string;
  /** Another address for the API than Anthropic's own. */
  baseUrl?: string | undefined;
  /** What sends the request, when it is not the platform's `fetch`: tests pass their own. */
  fetch?: typeof fetch | undefined;
  /**
   * True in the browser, where the key is the visitor's own, kept in their local storage. The SDK
   * refuses to run in a browser without being told, because a key in a page is usually a leak.
   */
  isBrowser: boolean;
}

export function createAnthropicClient(options: AnthropicClientOptions): Anthropic {
  return new Anthropic({
    apiKey: options.apiKey,
    baseURL: options.baseUrl,
    fetch: options.fetch,
    dangerouslyAllowBrowser: options.isBrowser,
    // On the owner's key one counted request is one request to Anthropic, never two.
    maxRetries: options.isBrowser ? 1 : 0,
    timeout: REQUEST_TIMEOUT_MILLISECONDS,
  });
}

/**
 * A request for a playlist as both ways in accept it, or null: a prompt of 1 to
 * PROMPT_MAX_LENGTH characters once trimmed, and a song count from SONG_COUNTS.
 */
export function readPlaylistRequest(value: unknown): PlaylistRequest | null {
  if (!isRecord(value)) {
    return null;
  }
  const prompt = readPrompt(value.prompt);
  const songCount = value.songCount;
  const isRequest =
    prompt !== null && typeof songCount === 'number' && SONG_COUNTS.includes(songCount);
  if (!isRequest) {
    return null;
  }
  return { prompt, songCount };
}

/**
 * A request for a replacement song as both ways in accept it, or null: the prompt, a list of at
 * most REPLACEMENT_LIST_MAX_LENGTH songs and the rejected song.
 */
export function readReplacementRequest(value: unknown): ReplacementRequest | null {
  if (!isRecord(value)) {
    return null;
  }
  const prompt = readPrompt(value.prompt);
  const rejectedSong = readSong(value.rejectedSong);
  const currentSongs = readSongList(value.currentSongs);
  const isRequest = prompt !== null && rejectedSong !== null && currentSongs !== null;
  if (!isRequest) {
    return null;
  }
  return { prompt, currentSongs, rejectedSong };
}

/** Asks Claude for a playlist. Throws a GenerationError when none comes back. */
export async function generatePlaylist(
  client: Anthropic,
  request: PlaylistRequest,
): Promise<PlaylistDraft> {
  const answer = await requestAnswer(client, {
    system: PLAYLIST_SYSTEM_PROMPT,
    prompt: `Generate exactly ${request.songCount} specific, well-known songs that match this request: "${request.prompt}"`,
    schema: PLAYLIST_SCHEMA,
    maxTokens: getPlaylistMaxTokens(request.songCount),
  });
  const draft = readPlaylistDraft(answer, request.songCount);
  if (draft === null) {
    throw new GenerationError(
      'unreadable_answer',
      'Claude answered with no usable playlist.',
      true,
    );
  }
  return draft;
}

/** Asks Claude for one song to take the place of a rejected one. Throws a GenerationError. */
export async function generateReplacementSong(
  client: Anthropic,
  request: ReplacementRequest,
): Promise<Song> {
  const rejectedSong = request.rejectedSong;
  const currentList = request.currentSongs
    .map((song) => `${song.artist} - ${song.title}`)
    .join('\n');
  const answer = await requestAnswer(client, {
    system: REPLACEMENT_SYSTEM_PROMPT,
    prompt: `The user wants songs matching: "${request.prompt}"

They rejected this song: "${rejectedSong.artist} - ${rejectedSong.title}"

Here are the songs already in the list (DO NOT suggest any of these):
${currentList}

Generate exactly 1 DIFFERENT song that:
- Matches the user's original query
- Is NOT similar to the rejected song
- Avoids the same artist as the rejected song
- Is NOT already in the list above`,
    schema: REPLACEMENT_SCHEMA,
    maxTokens: REPLACEMENT_MAX_TOKENS,
  });
  const song = isRecord(answer) ? readSong(answer.song) : null;
  if (song === null) {
    throw new GenerationError('unreadable_answer', 'Claude answered with no usable song.', true);
  }
  return song;
}

/**
 * Room for the whole answer. A song runs about 20 tokens; 40 leaves slack for long titles, and
 * the flat 400 covers the name, the description and the JSON around them.
 */
function getPlaylistMaxTokens(songCount: number): number {
  return 400 + songCount * 40;
}

const PLAYLIST_SYSTEM_PROMPT = `You are a music recommendation expert. You generate song recommendations based on user queries, plus a name and description for the resulting playlist.

Guidelines for songs:
- For mood queries (sad, happy, chill, etc.), pick popular songs that evoke that mood
- For genre queries, pick iconic songs from that genre
- For artist queries, list their popular songs and similar artists
- For decade queries, pick hits from that era
- Mix well-known classics with some popular recent songs when appropriate
- Each song must be a real, existing song, with the artist and title spelled as they appear on streaming services

Guidelines for the playlist name and description:
- Name: short and catchy, max 100 characters
- Description: brief, max 200 characters`;

const REPLACEMENT_SYSTEM_PROMPT =
  'You are a music recommendation expert. You suggest a single replacement song based on a user query and a list of songs to avoid.';

const SONG_SCHEMA = {
  type: 'object',
  properties: { artist: { type: 'string' }, title: { type: 'string' } },
  required: ['artist', 'title'],
  additionalProperties: false,
};

// The name and the description come back with the songs, not from a second request, so the name
// can reflect what was picked.
const PLAYLIST_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    description: { type: 'string' },
    songs: { type: 'array', items: SONG_SCHEMA },
  },
  required: ['name', 'description', 'songs'],
  additionalProperties: false,
};

const REPLACEMENT_SCHEMA = {
  type: 'object',
  properties: { song: SONG_SCHEMA },
  required: ['song'],
  additionalProperties: false,
};

interface AnswerRequest {
  system: string;
  prompt: string;
  /** The JSON schema the answer is held to (structured outputs). */
  schema: Record<string, unknown>;
  maxTokens: number;
}

/** The parsed JSON of Claude's answer. Throws a GenerationError when there is none to parse. */
async function requestAnswer(client: Anthropic, request: AnswerRequest): Promise<unknown> {
  let message: Anthropic.Message;
  try {
    message = await client.messages.create({
      model: PLAYLIST_MODEL,
      max_tokens: request.maxTokens,
      // Picking well-known songs is recall, not reasoning: thinking would spend the output
      // budget without improving the list. This is the model's setting for no thinking.
      thinking: { type: 'between_tools' },
      system: request.system,
      messages: [{ role: 'user', content: request.prompt }],
      output_config: { format: { type: 'json_schema', schema: request.schema } },
    });
  } catch (error) {
    throw convertApiError(error);
  }
  if (message.stop_reason === 'refusal') {
    throw new GenerationError('declined', 'Claude declined to answer this prompt.', true);
  }
  if (message.stop_reason === 'max_tokens') {
    throw new GenerationError('unreadable_answer', 'The answer from Claude was cut off.', true);
  }
  const text = message.content.find((block) => block.type === 'text')?.text;
  if (text === undefined) {
    throw new GenerationError('unreadable_answer', 'Claude answered without text.', true);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new GenerationError('unreadable_answer', 'The answer from Claude is not JSON.', true);
  }
}

function convertApiError(error: unknown): GenerationError {
  const isKeyRefused =
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError;
  if (isKeyRefused) {
    return new GenerationError('key_refused', 'Anthropic did not accept the API key.', false);
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new GenerationError(
      'rate_limited',
      'The API key is over its limits at Anthropic.',
      false,
    );
  }
  const hasStatus = error instanceof Anthropic.APIError && error.status !== undefined;
  if (hasStatus) {
    return new GenerationError(
      'unavailable',
      `Anthropic answered with an error (${error.status}).`,
      false,
    );
  }
  // Anthropic may have been writing the answer when the wait ended.
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new GenerationError('unavailable', 'Anthropic took too long to answer.', true);
  }
  return new GenerationError('unavailable', 'Anthropic could not be reached.', false);
}

/** The playlist in an answer, with at most `songCount` songs, or null when it holds none. */
function readPlaylistDraft(answer: unknown, songCount: number): PlaylistDraft | null {
  if (!isRecord(answer)) {
    return null;
  }
  const hasTexts = typeof answer.name === 'string' && typeof answer.description === 'string';
  const isDraft = hasTexts && Array.isArray(answer.songs);
  if (!isDraft) {
    return null;
  }
  const songs = (answer.songs as unknown[])
    .map(readSong)
    .filter((song) => song !== null)
    .slice(0, songCount);
  if (songs.length === 0) {
    return null;
  }
  return {
    name: (answer.name as string).trim().slice(0, PLAYLIST_NAME_MAX_LENGTH),
    description: (answer.description as string).trim().slice(0, PLAYLIST_DESCRIPTION_MAX_LENGTH),
    songs,
  };
}

function readPrompt(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const prompt = value.trim();
  const isPrompt = prompt !== '' && prompt.length <= PROMPT_MAX_LENGTH;
  return isPrompt ? prompt : null;
}

function readSongList(value: unknown): Song[] | null {
  const isList = Array.isArray(value) && value.length <= REPLACEMENT_LIST_MAX_LENGTH;
  if (!isList) {
    return null;
  }
  const songs = (value as unknown[]).map(readSong);
  if (songs.includes(null)) {
    return null;
  }
  return songs as Song[];
}

function readSong(value: unknown): Song | null {
  if (!isRecord(value)) {
    return null;
  }
  const artist = readSongText(value.artist);
  const title = readSongText(value.title);
  const isSong = artist !== null && title !== null;
  return isSong ? { artist, title } : null;
}

function readSongText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const text = value.trim();
  const isSongText = text !== '' && text.length <= SONG_TEXT_MAX_LENGTH;
  return isSongText ? text : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
