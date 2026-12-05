import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { findAccessRefusal, requestPlaylist, requestReplacementSong } from './playlist-requests.ts';

describe('asking for a playlist from the browser', () => {
  let requests: RecordedRequest[];

  beforeEach(() => {
    requests = [];
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 4, 21, 30, 0) });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('asks Mezcla with an invite that has playlists left, and sends no key', async () => {
    setBrowserStub({ ownKey: OWN_KEY, requests, mezcla: answerMezcla(200, GENERATE_ANSWER) });

    const result = await requestPlaylist(REQUEST, 20);

    expect(result).toEqual({
      isAnswered: true,
      answer: PLAYLIST,
      path: 'invite',
      inviteRemaining: 19,
    });
    expect(requests).toHaveLength(1);
    const request = requests[0] as RecordedRequest;
    expect(request.url).toBe('/playlist/generate');
    expect(JSON.parse(request.body)).toEqual(REQUEST);
    expect(JSON.stringify(request)).not.toContain(OWN_KEY);
  });

  it('asks Anthropic itself with the own key when there is no invite', async () => {
    setBrowserStub({ ownKey: OWN_KEY, requests, mezcla: null });

    const result = await requestPlaylist(REQUEST, null);

    expect(result).toEqual({
      isAnswered: true,
      answer: PLAYLIST,
      path: 'ownKey',
      inviteRemaining: null,
    });
    expect(requests).toHaveLength(1);
    const request = requests[0] as RecordedRequest;
    expect(request.url).toBe('https://api.anthropic.com/v1/messages');
    expect(request.headers.authorization).toBe(`Bearer ${OWN_KEY}`);
    expect(JSON.parse(request.body)).toMatchObject({ model: 'claude-sonnet-5-5', max_tokens: 800 });
  });

  it('goes to the own key without asking Mezcla when the invite has none left today', async () => {
    setBrowserStub({ ownKey: OWN_KEY, requests, mezcla: null });

    const result = await requestPlaylist(REQUEST, 0);

    expect(result).toMatchObject({ isAnswered: true, path: 'ownKey', inviteRemaining: 0 });
    expect(requests.map((request) => request.url)).toEqual([
      'https://api.anthropic.com/v1/messages',
    ]);
  });

  it('falls back to the own key when Mezcla says the invite was used up meanwhile', async () => {
    setBrowserStub({
      ownKey: OWN_KEY,
      requests,
      mezcla: answerMezcla(429, { error: { code: 'quota_used_up', message: 'Used up.' } }),
    });

    const result = await requestPlaylist(REQUEST, 3);

    expect(result).toMatchObject({ isAnswered: true, path: 'ownKey', inviteRemaining: 0 });
    expect(requests.map((request) => request.url)).toEqual([
      '/playlist/generate',
      'https://api.anthropic.com/v1/messages',
    ]);
    expect(JSON.stringify(requests[0])).not.toContain(OWN_KEY);
  });

  it('says when the count starts again when the invite is used up and no key is saved', async () => {
    setBrowserStub({ ownKey: null, requests, mezcla: null });

    const result = await requestPlaylist(REQUEST, 0);

    expect(result).toEqual({
      isAnswered: false,
      message:
        'Your invite has built all its playlists for today. The count starts again at midnight UTC, in about 3 hours. To build one now, save an Anthropic API key of your own on this page.',
      inviteRemaining: 0,
    });
    expect(requests).toHaveLength(0);
  });

  it('says both ways in to a visitor with neither', async () => {
    setBrowserStub({ ownKey: null, requests, mezcla: null });

    const result = await requestPlaylist(REQUEST, null);

    expect(result).toMatchObject({ isAnswered: false, inviteRemaining: null });
    expect((result as { message: string }).message).toContain('Redeem an invite');
    expect(requests).toHaveLength(0);
  });

  it('knows before asking whether there is a way to ask', () => {
    setBrowserStub({ ownKey: null, requests, mezcla: null });
    expect(findAccessRefusal(2)).toBeNull();
    expect(findAccessRefusal(0)).toContain('midnight UTC, in about 3 hours');
    expect(findAccessRefusal(null)).toContain('Redeem an invite');

    setBrowserStub({ ownKey: OWN_KEY, requests, mezcla: null });
    expect(findAccessRefusal(0)).toBeNull();
    expect(findAccessRefusal(null)).toBeNull();
  });

  it('uses the own key when the server has no key for invites, and says so without one', async () => {
    const refusal = { error: { code: 'not_configured', message: 'No key on the server.' } };
    setBrowserStub({ ownKey: OWN_KEY, requests, mezcla: answerMezcla(503, refusal) });
    expect(await requestPlaylist(REQUEST, 5)).toMatchObject({
      isAnswered: true,
      path: 'ownKey',
      inviteRemaining: 5,
    });

    setBrowserStub({ ownKey: null, requests, mezcla: answerMezcla(503, refusal) });
    expect(await requestPlaylist(REQUEST, 5)).toEqual({
      isAnswered: false,
      message: 'No key on the server.',
      inviteRemaining: 5,
    });
  });

  it('follows what the invite has left after a failure that stayed counted', async () => {
    setBrowserStub({
      ownKey: OWN_KEY,
      requests,
      mezcla: answerMezcla(502, {
        error: { code: 'generation_failed', message: 'It still counted.' },
        remainingToday: 4,
      }),
    });

    const result = await requestPlaylist(REQUEST, 5);

    expect(result).toEqual({ isAnswered: false, message: 'It still counted.', inviteRemaining: 4 });
    expect(requests).toHaveLength(1);
  });

  it('does not spend the own key on a failure that is not about the invite', async () => {
    setBrowserStub({
      ownKey: OWN_KEY,
      requests,
      mezcla: answerMezcla(502, { error: { code: 'generation_failed', message: 'Try again.' } }),
    });

    const result = await requestPlaylist(REQUEST, 5);

    expect(result).toEqual({ isAnswered: false, message: 'Try again.', inviteRemaining: 5 });
    expect(requests).toHaveLength(1);
  });

  it('asks Mezcla for a replacement even with no playlists left, then the own key', async () => {
    setBrowserStub({
      ownKey: OWN_KEY,
      requests,
      mezcla: answerMezcla(429, {
        error: { code: 'replacement_limit_reached', message: 'No more today.' },
      }),
    });

    const result = await requestReplacementSong(REPLACEMENT_REQUEST, 0);

    expect(result).toEqual({ isAnswered: true, answer: SONG, path: 'ownKey', inviteRemaining: 0 });
    expect(requests.map((request) => request.url)).toEqual([
      '/playlist/replace-song',
      'https://api.anthropic.com/v1/messages',
    ]);
    expect(JSON.stringify(requests[0])).not.toContain(OWN_KEY);
  });

  it('says what Mezcla said when replacements are used up and no key is saved', async () => {
    setBrowserStub({
      ownKey: null,
      requests,
      mezcla: answerMezcla(429, {
        error: { code: 'replacement_limit_reached', message: 'No more today.' },
      }),
    });

    const result = await requestReplacementSong(REPLACEMENT_REQUEST, 4);

    expect(result).toEqual({ isAnswered: false, message: 'No more today.', inviteRemaining: 4 });
  });
});

// ---- Helpers ----

const OWN_KEY = 'sk-ant-api03-secret-0123456789-0123456789-WXYZ';
const REQUEST = { prompt: 'rainy day jazz', songCount: 10 };
const SONG = { artist: 'Chet Baker', title: 'Almost Blue' };
const PLAYLIST = { name: 'Rainy Day Jazz', description: 'Slow jazz.', songs: [SONG] };
const GENERATE_ANSWER = { playlist: PLAYLIST, remainingToday: 19 };
const REPLACEMENT_REQUEST = { prompt: 'rainy day jazz', currentSongs: [SONG], rejectedSong: SONG };

interface RecordedRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

interface BrowserStub {
  /** What local storage holds as the visitor's own key. */
  ownKey: string | null;
  /** Every request the page sends is added here. */
  requests: RecordedRequest[];
  /** Mezcla's answer, or null when Mezcla must not be asked. */
  mezcla: (() => Response) | null;
}

/** Puts a browser's `localStorage` and `fetch` where the module looks for them. */
function setBrowserStub(stub: BrowserStub): void {
  vi.stubGlobal('localStorage', { getItem: () => stub.ownKey });
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    stub.requests.push({
      url,
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: String(init?.body),
    });
    if (url.startsWith('https://api.anthropic.com/')) {
      return answerAnthropic(url.includes('messages') ? String(init?.body) : '');
    }
    if (stub.mezcla === null) {
      throw new Error(`The page asked Mezcla for ${url}, which this test does not expect.`);
    }
    return stub.mezcla();
  });
}

function answerMezcla(status: number, body: unknown): () => Response {
  return () => Response.json(body, { status });
}

/** Anthropic's answer: a playlist, or a song when the request is for a replacement. */
function answerAnthropic(requestBody: string): Response {
  const isReplacement = requestBody.includes('rejected this song');
  const answer = isReplacement ? { song: SONG } : PLAYLIST;
  return Response.json({
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content: [{ type: 'text', text: JSON.stringify(answer) }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 100 },
  });
}
