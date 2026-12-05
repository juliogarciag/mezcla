import { EventEmitter } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import { PortTakenError } from './loopback.mjs';
import { readPreview } from './preview-list.mjs';
import { makePreviewKey, readPreviewRecord, writePreviewRecord } from './preview-record.mjs';
import { requestPreviewServer } from './preview-server.mjs';
import {
  IDLE_SECONDS,
  openPreviewPage,
  PREVIEW_PORT,
  runPreviewServer,
  showPreview,
  startServerProcess,
  stopPreview,
} from './preview-session.mjs';

describe('showPreview', () => {
  afterEach(stopEverything);

  it('starts a server when none runs, records where, sends the list and opens the page', async () => {
    const session = await makeSession();

    const report = await showPreview(PREVIEW, session.options);

    const record = await readPreviewRecord(session.recordDirectory);
    expect(session.starts).toEqual([{ key: record?.key, port: 0, idleSeconds: IDLE_SECONDS }]);
    expect(report).toEqual({
      pageUrl: `http://localhost:${record?.port}/`,
      songCount: 2,
      clipCount: 1,
      isStarted: true,
      openPageCount: 0,
      isOpened: true,
    });
    expect(session.openedPages).toEqual([report.pageUrl]);
    expect(await readState(session)).toMatchObject({ name: 'Sunday, slowly', songCount: 2 });
    // The page was not waited for: there was no server before for one to be left from.
    expect(session.waits).toEqual([]);
  });

  it('sends the next list to the server that runs: none is started, and an open page is not opened again', async () => {
    const session = await makeSession();
    const first = await showPreview(PREVIEW, session.options);
    const page = await openPage(first.pageUrl);

    const second = await showPreview({ ...PREVIEW, name: 'Revised' }, session.options);

    expect(session.starts).toHaveLength(1);
    expect(second).toEqual({ ...first, isStarted: false, openPageCount: 1, isOpened: false });
    expect(session.openedPages).toEqual([first.pageUrl]);
    expect(await readState(session)).toMatchObject({ name: 'Revised', pageCount: 1 });
    await page.stop();
  });

  it('opens the page again when the server runs and no page is open on it', async () => {
    const session = await makeSession();
    const first = await showPreview(PREVIEW, session.options);

    const second = await showPreview(PREVIEW, session.options);

    expect(second).toMatchObject({ isStarted: false, openPageCount: 0, isOpened: true });
    expect(session.openedPages).toEqual([first.pageUrl, first.pageUrl]);
  });

  it('opens nothing when told not to, and says the opener failed when it did', async () => {
    const quiet = await makeSession({ shouldOpen: false });
    const failing = await makeSession({ isOpenerWorking: false });

    const unopened = await showPreview(PREVIEW, quiet.options);
    const failed = await showPreview(PREVIEW, failing.options);

    expect(unopened).toMatchObject({ isStarted: true, isOpened: false });
    expect(quiet.openedPages).toEqual([]);
    expect(failed).toMatchObject({ isStarted: true, isOpened: false });
    expect(failing.openedPages).toHaveLength(1);
  });

  it('starts a server again when the one on record died, and says so', async () => {
    const session = await makeSession();
    const first = await showPreview(PREVIEW, session.options);
    const firstRecord = await readPreviewRecord(session.recordDirectory);
    await session.servers[0]?.stop();

    const second = await showPreview(PREVIEW, session.options);

    const record = await readPreviewRecord(session.recordDirectory);
    expect(second).toMatchObject({ isStarted: true, songCount: 2, isOpened: true });
    expect(session.starts).toHaveLength(2);
    expect(record?.key).not.toBe(firstRecord?.key);
    expect(second.pageUrl).toBe(`http://localhost:${record?.port}/`);
    expect(first.isStarted).toBe(true);
    expect(await readState(session)).toMatchObject({ name: 'Sunday, slowly' });
  });

  it('gives a page left open the time to find the new server on the old port, and opens no second one', async () => {
    const session = await makeSession();
    const first = await showPreview(PREVIEW, session.options);
    // The port the first server got is the one the next is to ask for.
    session.options.port = Number(new URL(first.pageUrl).port);
    await session.servers[0]?.stop();
    // The page left open comes back while the script waits for it.
    session.handleWait = async () => {
      session.handleWait = async () => {};
      session.pages.push(await openPage(first.pageUrl));
    };

    const second = await showPreview(PREVIEW, session.options);

    expect(second).toEqual({ ...first, isStarted: true, openPageCount: 1, isOpened: false });
    expect(session.waits).toEqual([500]);
    expect(session.openedPages).toEqual([first.pageUrl]);
  });

  it('opens the page when none came back to the new server in time', async () => {
    const session = await makeSession();
    const first = await showPreview(PREVIEW, session.options);
    session.options.port = Number(new URL(first.pageUrl).port);
    await session.servers[0]?.stop();

    const second = await showPreview(PREVIEW, session.options);

    expect(second).toMatchObject({ isStarted: true, openPageCount: 0, isOpened: true });
    expect(session.waits).toEqual(Array.from({ length: 8 }, () => 500));
    expect(session.openedPages).toHaveLength(2);
  });

  it('starts its own when the record names a port where something else answers', async () => {
    const other = await startOtherServer(0);
    const session = await makeSession();
    await writePreviewRecord(session.recordDirectory, { port: other.port, key: makePreviewKey() });

    const report = await showPreview(PREVIEW, session.options);

    const record = await readPreviewRecord(session.recordDirectory);
    expect(report).toMatchObject({ isStarted: true, isOpened: true });
    expect(record?.port).not.toBe(other.port);
    // What answered there was asked for a state, proved nothing, and was sent no list.
    expect(other.requests).toEqual(['GET /state']);
  });

  it('takes the next port when the first is taken by something else', async () => {
    const other = await startOtherServer(0);
    const session = await makeSession({ port: other.port });

    const report = await showPreview(PREVIEW, session.options);

    const port = Number(new URL(report.pageUrl).port);
    expect(report.isStarted).toBe(true);
    expect(port).toBeGreaterThan(other.port);
    expect(port).toBeLessThan(other.port + 10);
    expect(await readPreviewRecord(session.recordDirectory)).toMatchObject({ port });
  });

  it('says in words when every port it may take is taken by something else', async () => {
    const port = await takePorts(10);
    const session = await makeSession({ port });

    await expect(showPreview(PREVIEW, session.options)).rejects.toThrow(
      `Ports ${port} to ${port + 9} are taken on this machine by something else`,
    );
    expect(await readPreviewRecord(session.recordDirectory)).toBeNull();
    expect(session.openedPages).toEqual([]);
  });

  it('runs one server when two starts come at once: the second steps aside and uses the first', async () => {
    const port = await findFreePort();
    const session = await makeSession({ port });
    // The start that finds the port taken waits for as long as the other takes to write its
    // record, however loaded the machine is: no count of turns stands in for that.
    session.handleStartWait = async () => {
      while ((await readPreviewRecord(session.recordDirectory)) === null) {
        await waitBriefly();
      }
    };

    const reports = await Promise.all([
      showPreview(PREVIEW, session.options),
      showPreview({ ...PREVIEW, name: 'Other' }, session.options),
    ]);

    expect(session.starts).toHaveLength(2);
    expect(session.servers).toHaveLength(1);
    expect(reports.map((report) => report.pageUrl)).toEqual([
      `http://localhost:${port}/`,
      `http://localhost:${port}/`,
    ]);
    expect(reports.map((report) => report.isStarted).sort()).toEqual([false, true]);
    expect(await readPreviewRecord(session.recordDirectory)).toMatchObject({ port });
  });

  it('says what the server says is wrong with a list', async () => {
    const session = await makeSession();
    const unreadable = { name: '', songs: [] } as unknown as typeof PREVIEW;

    await expect(showPreview(unreadable, session.options)).rejects.toThrow(
      'The preview needs a "name"',
    );
  });

  it('starts no second server for a list the running one refuses in words', async () => {
    const session = await makeSession();
    await showPreview(PREVIEW, session.options);
    const tooLarge = { name: 'x'.repeat(4 * 1024 * 1024), songs: [] } as unknown as typeof PREVIEW;

    await expect(showPreview(tooLarge, session.options)).rejects.toThrow(
      'The list is too large to show.',
    );

    expect(session.starts).toHaveLength(1);
    expect((await readState(session))?.name).toBe('Sunday, slowly');
  });

  it('prints no key: the report holds none', async () => {
    const session = await makeSession();

    const report = await showPreview(PREVIEW, session.options);

    const record = await readPreviewRecord(session.recordDirectory);
    expect(JSON.stringify(report)).not.toContain(record?.key);
    expect(session.openedPages.join()).not.toContain(record?.key);
  });
});

describe('runPreviewServer', () => {
  afterEach(stopEverything);

  it('steps aside only for a server the record vouches for, asking the record a few times', async () => {
    const other = await startOtherServer(0);
    const session = await makeSession({ port: other.port });
    // A record that names the port, with a key what listens there does not take.
    await writePreviewRecord(session.recordDirectory, { port: other.port, key: makePreviewKey() });

    const ready = await session.options.startServerProcess({
      key: makePreviewKey(),
      port: other.port,
      idleSeconds: IDLE_SECONDS,
    });

    expect(ready.isAlreadyRunning).toBe(false);
    expect(ready.port).toBeGreaterThan(other.port);
    // Asked each time, in case its record was about to be written: it never proved the key.
    expect(other.requests).toEqual(Array.from({ length: 10 }, () => 'GET /state'));
  });

  it('steps aside for a start that holds the port and has not written its record yet', async () => {
    const session = await makeSession();
    const key = makePreviewKey();
    const first = await runPreviewServer({
      start: { key, port: 0, idleSeconds: IDLE_SECONDS },
      recordDirectory: session.recordDirectory,
      wait: waitBriefly,
    });
    session.servers.push(...(first.server === null ? [] : [first.server]));
    // The record still an older server's, on the same port, as when the first start has the
    // port and has yet to write its own.
    await writePreviewRecord(session.recordDirectory, { port: first.port, key: makePreviewKey() });
    let waitCount = 0;

    const second = await runPreviewServer({
      start: { key: makePreviewKey(), port: first.port, idleSeconds: IDLE_SECONDS },
      recordDirectory: session.recordDirectory,
      wait: async () => {
        waitCount += 1;
        if (waitCount === 3) {
          await writePreviewRecord(session.recordDirectory, { port: first.port, key });
        }
      },
    });

    expect(second).toEqual({ port: first.port, isAlreadyRunning: true, server: null });
    expect(waitCount).toBe(3);
  });

  it('never takes the sign-in’s port, whichever port it was told to ask for first', async () => {
    const tried: number[] = [];
    const session = await makeSession();
    await expect(
      runPreviewServer({
        start: { key: makePreviewKey(), port: 8785, idleSeconds: IDLE_SECONDS },
        recordDirectory: session.recordDirectory,
        wait: async () => {},
        startServer: async (options) => {
          tried.push(options.port);
          throw new PortTakenError(options.port);
        },
      }),
    ).rejects.toThrow('Ports 8785 to 8794 are taken');

    expect(tried).toEqual([8785, 8786, 8787, 8788, 8789, 8790, 8792, 8793, 8794]);
  });

  it('stops the server it started when where it is cannot be recorded', async () => {
    const session = await makeSession();
    await rm(session.recordDirectory, { recursive: true });
    const port = await findFreePort();

    await expect(
      runPreviewServer({
        start: { key: makePreviewKey(), port, idleSeconds: IDLE_SECONDS },
        recordDirectory: session.recordDirectory,
        wait: async () => {},
      }),
    ).rejects.toThrow('ENOENT');
    // The port is free again.
    const other = await startOtherServer(port);
    expect(other.port).toBe(port);
  });

  it('asks for port 8792 first and stops after 30 minutes, unless told otherwise', () => {
    expect(PREVIEW_PORT).toBe(8792);
    expect(IDLE_SECONDS).toBe(1800);
  });
});

describe('startServerProcess', () => {
  const start = { key: makePreviewKey(), port: 0, idleSeconds: IDLE_SECONDS };

  it('starts the server’s script with the key on its standard input, never on its command line', async () => {
    const process = makeProcess();

    const starting = startServerProcess(start, process.options);
    process.child.stdout.write('{"port":8792,"isAlreadyRunning":false}\n');

    expect(await starting).toEqual({ port: 8792, isAlreadyRunning: false });
    expect(process.calls).toHaveLength(1);
    expect(process.calls[0]?.args).toEqual([
      expect.stringMatching(/playlist\/scripts\/preview-server\.mjs$/),
    ]);
    expect(process.calls[0]?.settings).toEqual({
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    expect(JSON.stringify(process.calls)).not.toContain(start.key);
    expect(JSON.parse(process.readInput())).toEqual(start);
    // Let go of, so the command ends while the server goes on.
    expect(process.child.isReleased).toBe(true);
    expect(process.child.isKilled).toBe(false);
    expect(process.timers.every((timer) => timer.isStopped)).toBe(true);
  });

  it('says what the server says stopped it, and says so when it said nothing', async () => {
    const withProblem = makeProcess();
    const silent = makeProcess();
    const unreadable = makeProcess();

    const first = startServerProcess(start, withProblem.options);
    withProblem.child.stdout.write('{"problem":"Ports 8792 to 8801 are taken."}\n');
    const second = startServerProcess(start, silent.options);
    silent.child.stdout.end();
    const third = startServerProcess(start, unreadable.options);
    unreadable.child.stdout.write('{"port":"8792"}\n');

    await expect(first).rejects.toThrow('Ports 8792 to 8801 are taken.');
    await expect(second).rejects.toThrow('The preview server stopped before it was ready.');
    await expect(third).rejects.toThrow('The preview server stopped before it was ready.');
  });

  it('says so when the process cannot be started', async () => {
    const process = makeProcess();

    const starting = startServerProcess(start, process.options);
    process.child.emit('error', new Error('spawn ENOENT'));

    await expect(starting).rejects.toThrow('The preview server could not be started.');
  });

  it('gives up on a server that says nothing in 30 seconds, and ends it', async () => {
    const process = makeProcess();

    const starting = startServerProcess(start, process.options);
    expect(process.timers.map((timer) => timer.milliseconds)).toEqual([30_000]);
    process.timers[0]?.finish();

    await expect(starting).rejects.toThrow('The preview server took too long to start.');
    expect(process.child.isKilled).toBe(true);
  });
});

describe('stopPreview', () => {
  afterEach(stopEverything);

  it('stops the server that runs, and says there was none when there was not', async () => {
    const session = await makeSession();

    const none = await stopPreview(session.recordDirectory);
    await showPreview(PREVIEW, session.options);
    const running = await stopPreview(session.recordDirectory);
    await session.servers[0]?.stopped;
    const dead = await stopPreview(session.recordDirectory);

    expect(none).toEqual({ isStopped: false });
    expect(running).toEqual({ isStopped: true });
    expect(dead).toEqual({ isStopped: false });
    expect(await readState(session)).toBeNull();
  });
});

describe('openPreviewPage', () => {
  it('hands the address to the system’s opener as one argument, and says whether it worked', async () => {
    const calls: unknown[][] = [];
    const makeRunFile = (error: Error | null) =>
      ((
        command: string,
        args: string[],
        options: unknown,
        finish: (error: Error | null) => void,
      ) => {
        calls.push([command, args, options]);
        finish(error);
      }) as unknown as typeof import('node:child_process').execFile;
    const pageUrl = 'http://localhost:8792/';

    const isOpenedInSafari = await openPreviewPage(pageUrl, {
      platform: 'darwin',
      browser: 'safari',
      runFile: makeRunFile(null),
    });
    const isOpenedByDefault = await openPreviewPage(pageUrl, {
      platform: 'darwin',
      browser: 'default',
      runFile: makeRunFile(null),
    });
    const isOpenedElsewhere = await openPreviewPage(pageUrl, {
      platform: 'linux',
      browser: 'safari',
      runFile: makeRunFile(new Error('spawn xdg-open ENOENT')),
    });

    expect(isOpenedInSafari).toBe(true);
    expect(isOpenedByDefault).toBe(true);
    expect(isOpenedElsewhere).toBe(false);
    expect(calls).toEqual([
      ['/usr/bin/open', ['-a', 'Safari', pageUrl], { timeout: 15_000 }],
      ['/usr/bin/open', [pageUrl], { timeout: 15_000 }],
      ['xdg-open', [pageUrl], { timeout: 15_000 }],
    ]);
  });
});

// ---- Helpers ----

type ShowOptions = Parameters<typeof showPreview>[1];
type PreviewServer = NonNullable<Awaited<ReturnType<typeof runPreviewServer>>['server']>;

interface Session {
  recordDirectory: string;
  options: ShowOptions;
  // What each server process was started with, and the servers that came to listen.
  starts: unknown[];
  servers: PreviewServer[];
  openedPages: string[];
  // Every wait the script asked for. Time does not pass: `handleWait` is what happens meanwhile.
  waits: number[];
  handleWait: () => Promise<void>;
  // What happens while a start that found its port taken waits for the other start's record.
  handleStartWait: () => Promise<void>;
  pages: { stop: () => Promise<void> }[];
}

const CLIP_URL = 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview1/v4/halo.m4a';
const PREVIEW = readPreview(
  JSON.stringify({
    name: 'Sunday, slowly',
    songs: [
      {
        title: 'Halo',
        artist: 'Beyoncé',
        match: { id: '1', title: 'Halo', artist: 'Beyoncé', previewUrl: CLIP_URL },
      },
      { title: 'Missing', artist: 'Nobody', match: null },
    ],
  }),
);

// A server process that is not one: the test says what it writes and when.
function makeProcess() {
  const input: string[] = [];
  const stdin = new PassThrough();
  stdin.setEncoding('utf8').on('data', (chunk) => input.push(String(chunk)));
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout: new PassThrough(),
    isKilled: false,
    isReleased: false,
    ['kill']: () => {
      child.isKilled = true;
      return true;
    },
    ['unref']: () => {
      child.isReleased = true;
    },
  });
  const calls: { command: string; args: unknown; settings: unknown }[] = [];
  const timers: { milliseconds: number; isStopped: boolean; finish: () => void }[] = [];
  type StartOptions = NonNullable<Parameters<typeof startServerProcess>[1]>;
  const options: StartOptions = {
    spawnProcess: ((command: string, args: unknown, settings: unknown) => {
      calls.push({ command, args, settings });
      return child;
    }) as unknown as StartOptions['spawnProcess'],
    startTimer: (callback, milliseconds) => {
      const timer = { milliseconds, isStopped: false, finish: callback };
      timers.push(timer);
      return () => {
        timer.isStopped = true;
      };
    },
  };
  return { child, calls, timers, options, readInput: () => input.join('') };
}

const sessions: Session[] = [];
const otherServers: Server[] = [];

// A session whose server processes run inside the test, so the test can stop them and hold time.
async function makeSession(
  settings: { port?: number; shouldOpen?: boolean; isOpenerWorking?: boolean } = {},
): Promise<Session> {
  const recordDirectory = await realpath(await mkdtemp(join(tmpdir(), 'mezcla-session-test-')));
  const wait = async (milliseconds: number) => {
    session.waits.push(milliseconds);
    await session.handleWait();
  };
  const session: Session = {
    recordDirectory,
    starts: [],
    servers: [],
    openedPages: [],
    waits: [],
    handleWait: async () => {},
    handleStartWait: waitBriefly,
    pages: [],
    options: {
      recordDirectory,
      port: settings.port ?? 0,
      idleSeconds: IDLE_SECONDS,
      shouldOpen: settings.shouldOpen ?? true,
      startServerProcess: async (start) => {
        session.starts.push(start);
        // A wait of its own: a start that looks for another's record is not the script waiting.
        const ready = await runPreviewServer({
          start,
          recordDirectory,
          wait: () => session.handleStartWait(),
        });
        if (ready.server !== null) {
          session.servers.push(ready.server);
        }
        return { port: ready.port, isAlreadyRunning: ready.isAlreadyRunning };
      },
      openPage: async (pageUrl) => {
        session.openedPages.push(pageUrl);
        return settings.isOpenerWorking ?? true;
      },
      wait,
    },
  };
  sessions.push(session);
  return session;
}

// One turn of the event loop, for whatever else runs in this process to go on.
function waitBriefly(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function stopEverything(): Promise<void> {
  for (const session of sessions.splice(0)) {
    await Promise.all(session.pages.map((page) => page.stop()));
    await Promise.all(session.servers.map((server) => server.stop()));
  }
  await Promise.all(otherServers.splice(0).map(stopOtherServer));
}

async function readState(session: Session) {
  const record = await readPreviewRecord(session.recordDirectory);
  if (record === null) {
    return null;
  }
  const answer = await requestPreviewServer({
    ...record,
    route: 'GET /state',
    timeoutMilliseconds: 5000,
  });
  const hasState = answer !== null && 'state' in answer;
  return hasState ? answer.state : null;
}

// A page open on the server: its stream, held until closed.
async function openPage(pageUrl: string): Promise<{ stop: () => Promise<void> }> {
  const controller = new AbortController();
  const response = await fetch(new URL('/events', pageUrl), { signal: controller.signal });
  const reader = response.body?.getReader();
  // The server's first line: it counts the page from here on.
  await reader?.read();
  return {
    stop: async () => {
      controller.abort();
      await reader?.cancel().catch(() => {});
    },
  };
}

// Something else on a port, on both loopback addresses: it answers 200 to anything and notes it.
async function startOtherServer(port: number): Promise<{ port: number; requests: string[] }> {
  const requests: string[] = [];
  const answer = (request: { method?: string; url?: string }, response: { end: () => void }) => {
    requests.push(`${request.method} ${request.url}`);
    response.end();
  };
  const server = createServer(answer);
  otherServers.push(server);
  const takenPort = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      const hasPort = typeof address === 'object' && address !== null;
      resolve(hasPort ? address.port : port);
    });
  });
  const second = createServer(answer);
  otherServers.push(second);
  await new Promise<void>((resolve) => {
    // A machine with no IPv6, or that address taken: the first one is enough to take the port.
    second.once('error', () => resolve());
    second.listen(takenPort, '::1', () => resolve());
  });
  return { port: takenPort, requests };
}

function stopOtherServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

// A port nothing listens on: taken for a moment and let go.
async function findFreePort(): Promise<number> {
  const server = createServer();
  const port = await new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const hasPort = typeof address === 'object' && address !== null;
      resolve(hasPort ? address.port : 0);
    });
  });
  await stopOtherServer(server);
  return port;
}

// A run of ports, all taken by something else; the first of them.
async function takePorts(count: number): Promise<number> {
  for (let turn = 0; turn < 20; turn += 1) {
    const first = await startOtherServer(0);
    try {
      for (let offset = 1; offset < count; offset += 1) {
        await startOtherServer(first.port + offset);
      }
      return first.port;
    } catch {
      // One of the run was somebody's already: another run is tried.
    }
  }
  throw new Error('No run of free ports was found.');
}
