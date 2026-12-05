import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { buildPageList, readPreview } from '../lib/preview-list.mjs';

// The page's own script, run on a stand-in for the browser: a tree of elements, the stream of
// lists and the clips. No test runs a browser, so what a real one plays is the owner's to see.
describe('the preview page’s script', () => {
  it('draws one card a song in order, each text as text', async () => {
    const page = await openPage();

    page.sendList(LIST);

    expect(page.getTitle()).toBe('Sunday, slowly · Mezcla preview');
    expect(page.getElement('name').textContent).toBe('Sunday, slowly');
    expect(page.getElement('summary').textContent).toBe(
      '3 songs · 2 with a clip of about 30 seconds',
    );
    expect(page.getCards().map(readCard)).toEqual([
      {
        position: '1',
        className: 'song',
        texts: ['Halo <b>', 'Beyoncé · I Am... Sasha Fierce', ''],
        button: 'Play the clip of Halo <b>',
        cover: HALO.artworkUrl,
        link: HALO.songUrl,
      },
      {
        position: '2',
        className: 'song',
        texts: ['Hyperballad', 'Björk', 'Asked for: Hyperballad by Bjork', ''],
        button: 'Play the clip of Hyperballad',
        cover: null,
        link: null,
      },
      {
        position: '3',
        className: 'song is-missing',
        texts: ['Missing', 'Nobody', 'No match in Apple Music'],
        button: null,
        cover: null,
        link: null,
      },
    ]);
    // No clip is made, let alone loaded, before its button is pressed.
    expect(page.clips).toEqual([]);
  });

  it('says so on a card whose match has no clip, and gives it no button', async () => {
    const page = await openPage();

    page.sendList({ name: 'List', songs: [makeSong('Quiet', { previewUrl: null })] });

    expect(readCard(page.getCards()[0])).toMatchObject({
      texts: ['Quiet', 'Beyoncé · I Am... Sasha Fierce', 'No clip for this song'],
      button: null,
    });
  });

  it('plays a clip on a press, pauses it on the next, and goes on from where it stopped', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const card = page.getCards()[0];

    sendPress(card);
    const clip = page.clips[0];
    clip?.moveTime(12);

    expect(page.clips).toHaveLength(1);
    expect(clip).toMatchObject({ src: HALO.previewUrl, preload: 'none', paused: false });
    expect(readButton(card)).toEqual({ label: 'Pause the clip of Halo <b>', pressed: 'true' });
    expect(card?.className).toBe('song is-playing');
    expect(readProgress(card)).toEqual({ value: 0.4, time: '0:12 / 0:30' });

    sendPress(card);
    expect(clip?.paused).toBe(true);
    expect(readButton(card)).toEqual({ label: 'Play the clip of Halo <b>', pressed: 'false' });
    expect(card?.className).toBe('song');

    sendPress(card);
    // The same clip, not a new one: it resumes at its own time.
    expect(page.clips).toHaveLength(1);
    expect(clip).toMatchObject({ paused: false, currentTime: 12 });
  });

  it('stops whichever other clip was playing when one starts', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const [first, second] = page.getCards();

    sendPress(first);
    sendPress(second);

    expect(page.clips.map((clip) => clip.paused)).toEqual([true, false]);
    expect(readButton(first).pressed).toBe('false');
    expect(readButton(second).pressed).toBe('true');
    expect(first?.className).toBe('song');
  });

  it('goes back to the start when a clip ends', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const card = page.getCards()[0];
    sendPress(card);

    page.clips[0]?.finish();

    expect(page.clips[0]).toMatchObject({ paused: true, currentTime: 0 });
    expect(readButton(card).pressed).toBe('false');
    expect(readProgress(card)).toEqual({ value: 0, time: '0:00 / 0:30' });
  });

  it('applies a new list without touching a playing clip whose song stayed', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const [halo, hyperballad] = page.getCards();
    sendPress(halo);
    page.clips[0]?.moveTime(7);

    // Another song first, the second one swapped, the missing one gone: Halo is now third.
    page.sendList({
      name: 'Sunday, revised',
      songs: [makeSong('New', { id: '9' }), makeSong('Swapped', { id: '8' }), LIST.songs[0]],
    });

    const cards = page.getCards();
    expect(cards.map((card) => readCard(card).texts[0])).toEqual(['New', 'Swapped', 'Halo <b>']);
    expect(cards.map((card) => readCard(card).position)).toEqual(['1', '2', '3']);
    // The same card, the same clip, still playing where it was.
    expect(cards[2]).toBe(halo);
    expect(page.clips).toHaveLength(1);
    expect(page.clips[0]).toMatchObject({ paused: false, currentTime: 7, pauseCount: 0 });
    expect(page.clips[0]?.isLetGo).toBe(false);
    expect(readButton(halo).pressed).toBe('true');
    expect(cards).not.toContain(hyperballad);
    expect(page.getElement('name').textContent).toBe('Sunday, revised');
  });

  it('stops a clip whose song left the list, and lets go of it', async () => {
    const page = await openPage();
    page.sendList(LIST);
    sendPress(page.getCards()[1]);

    page.sendList({ name: 'Sunday, slowly', songs: [LIST.songs[0], LIST.songs[2]] });

    expect(page.getCards().map((card) => readCard(card).texts[0])).toEqual(['Halo <b>', 'Missing']);
    expect(page.clips[0]).toMatchObject({ paused: true, isLetGo: true });
  });

  it('stops a clip whose song is still listed but no longer shows the same thing', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const halo = page.getCards()[0];
    sendPress(halo);

    page.sendList({
      name: 'Sunday, slowly',
      songs: [{ ...LIST.songs[0], match: { ...HALO, album: 'Another album' } }],
    });

    expect(page.getCards()).toHaveLength(1);
    expect(page.getCards()[0]).not.toBe(halo);
    expect(readCard(page.getCards()[0]).texts[1]).toBe('Beyoncé · Another album');
    expect(page.clips[0]).toMatchObject({ paused: true, isLetGo: true });
  });

  it('keeps a paused clip’s place through an update, to go on from', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const halo = page.getCards()[0];
    sendPress(halo);
    page.clips[0]?.moveTime(20);
    sendPress(halo);

    page.sendList({ name: 'Shorter', songs: [LIST.songs[0]] });
    sendPress(halo);

    expect(page.clips).toHaveLength(1);
    expect(page.clips[0]).toMatchObject({ paused: false, currentTime: 20 });
  });

  it('says in words on the card when the browser cannot play the clip, and tries anew on the next press', async () => {
    const page = await openPage({ playProblem: { name: 'NotSupportedError' } });
    page.sendList(LIST);
    const card = page.getCards()[0];

    sendPress(card);
    await page.waitForScript();

    expect(readCard(card).texts[2]).toBe(
      'This browser could not play the clip. If no clip plays here, open this page in Safari.',
    );
    expect(readButton(card).pressed).toBe('false');
    expect(page.clips[0]?.isLetGo).toBe(true);

    page.playProblem = null;
    sendPress(card);
    await page.waitForScript();
    expect(page.clips).toHaveLength(2);
    expect(page.clips[1]?.paused).toBe(false);
    expect(readCard(card).texts[2]).toBe('');
  });

  it('tells a clip the browser cannot decode from one that did not load', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const [first, second] = page.getCards();

    sendPress(first);
    page.clips[0]?.sendFailure(4);
    sendPress(second);
    page.clips[1]?.sendFailure(2);

    expect(readCard(first).texts[2]).toContain('This browser could not play the clip');
    expect(readCard(second).texts[3]).toBe('The clip did not load. Press play to try again.');
  });

  it('does not call a pause that came before the clip started a failure', async () => {
    const page = await openPage({ playProblem: { name: 'AbortError' } });
    page.sendList(LIST);
    const card = page.getCards()[0];

    sendPress(card);
    await page.waitForScript();

    expect(readCard(card).texts[2]).toBe('');
    expect(page.clips[0]?.isLetGo).toBe(false);
  });

  it('makes a link only of an address on Apple Music’s own site', async () => {
    const page = await openPage();
    const list = buildPageList(readPreview(JSON.stringify(LIST)));
    const first = list.songs[0];

    // Past the server's check, as if it had failed: the page has its own.
    for (const songUrl of ['https://music.apple.com.evil.example/', 'javascript:alert(1)']) {
      page.sendPageList({ ...list, songs: [{ ...first, songUrl }] });
      expect(readCard(page.getCards()[0]).link).toBeNull();
    }
  });

  it('says when it lost its server, keeps the list, and finds the server again by itself', async () => {
    const page = await openPage();
    page.sendList(LIST);
    sendPress(page.getCards()[0]);

    page.streams[0]?.sendEvent('error', {});

    expect(page.streams[0]?.isClosed).toBe(true);
    expect(page.getElement('connection').textContent).toContain('This is the last list');
    expect(page.getElement('connection').className).toBe('connection is-away');
    expect(page.getCards()).toHaveLength(3);
    expect(page.clips[0]?.paused).toBe(false);
    expect(page.timers.map((timer) => timer.milliseconds)).toEqual([2000]);

    // Time is the test's: the retry happens when it says so.
    page.timers[0]?.finish();
    expect(page.streams).toHaveLength(2);
    expect(page.streams[1]?.url).toBe('/events');
    page.streams[1]?.sendEvent('open', {});
    page.sendList(LIST);

    expect(page.getElement('connection').textContent).toBe('');
    expect(page.getElement('connection').className).toBe('connection');
    expect(page.getCards()).toHaveLength(3);
    expect(page.clips[0]?.paused).toBe(false);
  });
});

// ---- Helpers ----

const HALO = {
  id: '1440818839',
  title: 'Halo <b>',
  artist: 'Beyoncé',
  album: 'I Am... Sasha Fierce',
  previewUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview1/v4/halo.m4a',
  songUrl: 'https://music.apple.com/pe/album/halo/1?i=2',
  artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/Music1/v4/halo.jpg/200x200bb.jpg',
};

// A match with everything, one with only a clip that is spelled another way, and a miss.
const LIST = {
  name: 'Sunday, slowly',
  songs: [
    { title: 'Halo <b>', artist: 'Beyoncé', match: HALO },
    {
      title: 'Hyperballad',
      artist: 'Bjork',
      match: {
        id: '2',
        title: 'Hyperballad',
        artist: 'Björk',
        previewUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview1/v4/hyper.m4a',
      },
    },
    { title: 'Missing', artist: 'Nobody', match: null },
  ],
};

function makeSong(title: string, match: Record<string, unknown>) {
  return { title, artist: 'Beyoncé', match: { ...HALO, title, ...match } };
}

type Listener = (event: { data?: string }) => void;

// An element of the page, as much of one as the script uses. The browser's own names that are
// not this project's verbs are written in brackets, here and in the stand-ins below.
class FakeElement {
  tagName: string;
  className = '';
  textContent = '';
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  attributes = new Map<string, string>();
  listeners = new Map<string, Listener>();
  [property: string]: unknown;

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  ['append'](...elements: FakeElement[]): void {
    for (const element of elements) {
      this.insertBefore(element, null);
    }
  }

  ['insertBefore'](element: FakeElement, reference: FakeElement | null): void {
    element.remove();
    const position = reference === null ? this.children.length : this.children.indexOf(reference);
    this.children.splice(position, 0, element);
    element.parent = this;
  }

  remove(): void {
    const siblings = this.parent?.children ?? [];
    const position = siblings.indexOf(this);
    if (position !== -1) {
      siblings.splice(position, 1);
    }
    this.parent = null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, listener);
  }
}

// A clip as the browser plays one: 30 seconds long, with the events a player sends.
class FakeClip {
  src = '';
  preload = '';
  ['paused'] = true;
  currentTime = 0;
  duration = 30;
  error: { code: number } | null = null;
  pauseCount = 0;
  isLetGo = false;
  listeners = new Map<string, Listener>();
  playProblem: { name: string } | null;

  constructor(playProblem: { name: string } | null) {
    this.playProblem = playProblem;
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, listener);
  }

  sendEvent(type: string): void {
    this.listeners.get(type)?.({});
  }

  ['play'](): Promise<void> {
    if (this.playProblem !== null) {
      return Promise.reject(this.playProblem);
    }
    this.paused = false;
    this.sendEvent('play');
    return Promise.resolve();
  }

  ['pause'](): void {
    if (!this.paused) {
      this.pauseCount += 1;
      this.paused = true;
      this.sendEvent('pause');
    }
  }

  removeAttribute(name: string): void {
    this.isLetGo = name === 'src';
  }

  load(): void {}

  moveTime(seconds: number): void {
    this.currentTime = seconds;
    this.sendEvent('timeupdate');
  }

  finish(): void {
    this.currentTime = this.duration;
    this.paused = true;
    this.sendEvent('pause');
    this.sendEvent('ended');
  }

  sendFailure(code: number): void {
    this.error = { code };
    this.paused = true;
    this.sendEvent('error');
  }
}

class FakeStream {
  url: string;
  isClosed = false;
  listeners = new Map<string, Listener>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, listener);
  }

  ['close'](): void {
    this.isClosed = true;
  }

  sendEvent(type: string, event: { data?: string }): void {
    this.listeners.get(type)?.(event);
  }
}

interface Page {
  getElement: (id: string) => FakeElement;
  getCards: () => FakeElement[];
  getTitle: () => string;
  clips: FakeClip[];
  streams: FakeStream[];
  timers: { milliseconds: number; finish: () => void }[];
  // What the next clips fail to play with.
  playProblem: { name: string } | null;
  // A list as preview.mjs is given it, sent the way the server sends it.
  sendList: (list: unknown) => void;
  sendPageList: (pageList: unknown) => void;
  // Lets what the script does after a play was refused happen.
  waitForScript: () => Promise<void>;
}

async function openPage(settings: { playProblem?: { name: string } } = {}): Promise<Page> {
  const script = await readFile(new URL('preview.js', import.meta.url), 'utf8');
  const elements = new Map(
    ['name', 'summary', 'connection', 'songs'].map((id) => [id, new FakeElement(id)]),
  );
  const page: Page = {
    getElement: (id) => {
      const element = elements.get(id);
      if (element === undefined) {
        throw new Error(`The page has no element "${id}".`);
      }
      return element;
    },
    getCards: () => [...page.getElement('songs').children],
    getTitle: () => String(document.title),
    clips: [],
    streams: [],
    timers: [],
    playProblem: settings.playProblem ?? null,
    sendList: (list) => {
      page.sendPageList(buildPageList(readPreview(JSON.stringify(list))));
    },
    sendPageList: (pageList) => {
      page.streams.at(-1)?.sendEvent('list', { data: JSON.stringify(pageList) });
    },
    waitForScript: () => new Promise((resolve) => setImmediate(resolve)),
  };
  const document = {
    title: '',
    getElementById: (id: string) => page.getElement(id),
    createElement: (tagName: string) => new FakeElement(tagName),
  };
  // The browser's names, given to the script as its globals.
  const globals = {
    document,
    ['EventSource']: function (url: string) {
      const stream = new FakeStream(url);
      page.streams.push(stream);
      return stream;
    },
    ['Audio']: function () {
      const clip = new FakeClip(page.playProblem);
      page.clips.push(clip);
      return clip;
    },
    setTimeout: (finish: () => void, milliseconds: number) => {
      page.timers.push({ milliseconds, finish });
    },
  };
  runInNewContext(script, globals);
  expect(page.streams.map((stream) => stream.url)).toEqual(['/events']);
  page.streams[0]?.sendEvent('open', {});
  return page;
}

function findChild(card: FakeElement | undefined, className: string): FakeElement | undefined {
  const children = card?.children ?? [];
  for (const child of children) {
    const isFound = child.className === className || child.tagName === className;
    const found = isFound ? child : findChild(child, className);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

function readCard(card: FakeElement | undefined) {
  const cover = findChild(card, 'cover');
  const isButton = cover?.tagName === 'button';
  return {
    position: findChild(card, 'position')?.textContent,
    className: card?.className,
    texts: (findChild(card, 'about')?.children ?? []).map((child) => child.textContent),
    button: isButton ? (cover.attributes.get('aria-label') ?? '') : null,
    cover: (findChild(cover, 'img')?.src as string | undefined) ?? null,
    link: (findChild(card, 'a')?.href as string | undefined) ?? null,
  };
}

function readButton(card: FakeElement | undefined) {
  const button = findChild(card, 'cover');
  return {
    label: button?.attributes.get('aria-label'),
    pressed: button?.attributes.get('aria-pressed'),
  };
}

function readProgress(card: FakeElement | undefined) {
  return {
    value: findChild(card, 'progress')?.value,
    time: findChild(card, 'time')?.textContent,
  };
}

function sendPress(card: FakeElement | undefined): void {
  const button = findChild(card, 'cover');
  expect(button?.tagName).toBe('button');
  button?.listeners.get('click')?.({});
}
