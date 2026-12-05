import { readFile } from 'node:fs/promises';
import { request as sendHttpRequest } from 'node:http';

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

  it('refuses a list without the key, with another key, or from a page of any origin', async () => {
    const preview = await startServer();
    const page = await openStream(preview.server);
    const body = JSON.stringify(LIST);
    const keyHeader = { 'x-mezcla-preview-key': preview.key };
    const refused: Record<string, string>[] = [
      {},
      { 'x-mezcla-preview-key': makePreviewKey() },
      { 'x-mezcla-preview-key': '' },
      { 'x-mezcla-preview-key': `${preview.key}x` },
      { ...keyHeader, origin: 'https://evil.example' },
      { ...keyHeader, origin: new URL(preview.server.url).origin },
      { ...keyHeader, origin: 'null' },
    ];

    for (const headers of refused) {
      for (const route of ['POST /list', 'POST /stop', 'GET /state']) {
        const status = await sendRequest(preview.server, { route, headers, body });
        expect([route, headers, status]).toEqual([route, headers, 403]);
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

  it('refuses what is not a list in words, and a body that is too large', async () => {
    const preview = await startServer();

    const empty = await requestPreviewServer({
      ...preview.target,
      route: 'POST /list',
      body: '{}',
    });
    const tooLarge = await sendRequest(preview.server, {
      route: 'POST /list',
      headers: { 'x-mezcla-preview-key': preview.key },
      body: 'x'.repeat(4 * 1024 * 1024 + 1),
    });

    expect(empty).toEqual({ problem: 'The preview needs a "name": text of 1 to 100 characters.' });
    expect(tooLarge).toBe(413);
    expect((await readState(preview))?.name).toBeNull();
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
      const status = await sendRequest(preview.server, {
        route,
        headers: { 'x-mezcla-preview-key': preview.key },
        body: '',
      });
      expect([route, status]).toEqual([route, 404]);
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
  it('is null when nothing listens, and when what listens is not a preview server', async () => {
    const preview = await startServer();
    const target = { ...preview.target, route: 'GET /state' as const };
    await preview.server.stop();

    const stopped = await requestPreviewServer(target);
    const wrongKey = await requestPreviewServer({ ...target, key: makePreviewKey() });

    expect(stopped).toBeNull();
    expect(wrongKey).toBeNull();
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
async function openStream(server: PreviewServer): Promise<Stream> {
  const controller = new AbortController();
  const response = await fetch(new URL('/events', server.url), { signal: controller.signal });
  expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
  expect(response.headers.get('access-control-allow-origin')).toBeNull();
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

// A request as any program on the machine could send it, headers and all; the status it gets.
function sendRequest(
  server: PreviewServer,
  options: { route: string; headers: Record<string, string>; body: string },
): Promise<number> {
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
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    request.on('error', reject);
    request.end(method === 'GET' ? undefined : options.body);
  });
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
