import type { AppleMusicSession } from './apple-music-api.mjs';

/**
 * A stand-in for Apple's API in the skill's tests: answers each path with what a test gives it,
 * and keeps what it was sent. No test of the skill reaches Apple.
 */

export interface AppleRequest {
  url: URL;
  method: string;
  developerToken: string | null;
  userToken: string | null;
  body: unknown;
  redirect: RequestRedirect | undefined;
  hasTimeout: boolean;
}

type Answer = (request: AppleRequest) => Response | undefined;

export function makeAppleStub(answerRequest: Answer): {
  requests: AppleRequest[];
  session: AppleMusicSession;
} {
  const requests: AppleRequest[] = [];
  const fetchApple = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const request: AppleRequest = {
      url: new URL(String(input)),
      method: init?.method ?? 'GET',
      developerToken: headers.get('Authorization'),
      userToken: headers.get('Music-User-Token'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      redirect: init?.redirect,
      hasTimeout: init?.signal instanceof AbortSignal,
    };
    requests.push(request);
    return (
      answerRequest(request) ?? Response.json({ errors: [{ title: 'Not found' }] }, { status: 404 })
    );
  }) as typeof fetch;
  return {
    requests,
    session: {
      developerToken: 'developer.token.stub',
      userToken: 'user-token-stub',
      fetchApple,
      retryDelayMilliseconds: 0,
    },
  };
}
