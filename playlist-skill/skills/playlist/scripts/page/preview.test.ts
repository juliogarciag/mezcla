import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { buildArrangement, buildPageList, readPreview } from '../lib/preview-list.mjs';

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

  it('draws a card for who cannot see it too, and asks Apple for no cover out of view', async () => {
    const page = await openPage();

    page.sendList(LIST);

    const card = page.getCards()[0];
    const button = findChild(card, 'cover');
    expect(button).toMatchObject({ tagName: 'button', type: 'button' });
    // The label says what a press does: no pressed state is set next to it, to say it twice.
    expect([...(button?.attributes.keys() ?? [])]).toEqual(['aria-label']);
    expect(findChild(card, 'sign')?.attributes.get('aria-hidden')).toBe('true');
    expect(findChild(card, 'sign')?.textContent).toBe('▶︎');
    expect(findChild(card, 'img')).toMatchObject({ alt: '', loading: 'lazy', decoding: 'async' });
    expect(findChild(card, 'progress')?.attributes.get('aria-label')).toBe(
      'How far the clip of Halo <b> has played',
    );
    expect(findChild(card, 'a')).toMatchObject({ target: '_blank', rel: 'noopener noreferrer' });
    expect(findChild(card, 'a')?.attributes.get('aria-label')).toBe('Halo <b> in Apple Music');
    // Only what says that a clip did not play is read aloud when it changes.
    expect(findChild(card, 'problem')?.attributes.get('role')).toBe('status');
    const missing = page.getCards()[2];
    expect(findChild(missing, 'status')?.attributes.get('role')).toBeUndefined();
    expect(findChild(missing, 'problem')).toBeUndefined();
  });

  it('says so on a card whose match has no clip, and gives it no button', async () => {
    const page = await openPage();

    page.sendList({ name: 'List', songs: [makeSong('Quiet', { previewUrl: null })] });

    expect(readCard(page.getCards()[0])).toMatchObject({
      texts: ['Quiet', 'Beyoncé · I Am... Sasha Fierce', 'No clip for this song'],
      button: null,
    });
  });

  it('gives each of two equal songs a card of its own', async () => {
    const page = await openPage();

    page.sendList({ name: 'Twice', songs: [LIST.songs[0], LIST.songs[1], LIST.songs[0]] });

    expect(page.getCards().map((card) => readCard(card).texts[0])).toEqual([
      'Halo <b>',
      'Hyperballad',
      'Halo <b>',
    ]);
    expect(page.getCards()[0]).not.toBe(page.getCards()[2]);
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
    expect(readButton(card)).toEqual({ label: 'Pause the clip of Halo <b>', sign: '❚❚' });
    expect(card?.className).toBe('song is-playing');
    expect(readProgress(card)).toEqual({ value: 0.4, time: '0:12 / 0:30' });

    sendPress(card);
    expect(clip?.paused).toBe(true);
    expect(readButton(card)).toEqual({ label: 'Play the clip of Halo <b>', sign: '▶︎' });
    expect(card?.className).toBe('song');

    sendPress(card);
    // The same clip, not a new one: it resumes at its own time.
    expect(page.clips).toHaveLength(1);
    expect(clip).toMatchObject({ paused: false, currentTime: 12 });
  });

  it('shows the time alone while the clip’s length is not known', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const card = page.getCards()[0];
    sendPress(card);

    for (const duration of [Number.NaN, Number.POSITIVE_INFINITY, 0]) {
      Object.assign(page.clips[0] ?? {}, { duration });
      page.clips[0]?.moveTime(7);
      expect([duration, readProgress(card)]).toEqual([duration, { value: 0, time: '0:07' }]);
    }
  });

  it('stops whichever other clip was playing when one starts', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const [first, second] = page.getCards();

    sendPress(first);
    sendPress(second);

    expect(page.clips.map((clip) => clip.paused)).toEqual([true, false]);
    expect(readButton(first).label).toBe('Play the clip of Halo <b>');
    expect(readButton(second).label).toBe('Pause the clip of Hyperballad');
    expect(first?.className).toBe('song');
  });

  it('goes back to the start when a clip ends, whether or not the browser said it paused', async () => {
    for (const isPauseSent of [true, false]) {
      const page = await openPage();
      page.sendList(LIST);
      const card = page.getCards()[0];
      sendPress(card);

      page.clips[0]?.finish(isPauseSent);

      expect(page.clips[0]).toMatchObject({ paused: true, currentTime: 0 });
      expect(readButton(card).label).toBe('Play the clip of Halo <b>');
      expect(card?.className).toBe('song');
      expect(readProgress(card)).toEqual({ value: 0, time: '0:00 / 0:30' });
    }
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
    // The same card, never taken out of the page, the same clip, still playing where it was.
    expect(cards[2]).toBe(halo);
    expect(halo?.removeCount).toBe(0);
    expect(page.clips).toHaveLength(1);
    expect(page.clips[0]).toMatchObject({ paused: false, currentTime: 7, pauseCount: 0 });
    expect(page.clips[0]?.isLetGo).toBe(false);
    expect(readButton(halo).label).toBe('Pause the clip of Halo <b>');
    expect(cards).not.toContain(hyperballad);
    expect(page.getElement('name').textContent).toBe('Sunday, revised');
  });

  it('moves a playing card to its new place with its clip playing on and the keyboard still on it', async () => {
    const page = await openPage();
    const songs = [
      makeSong('A', { id: '1' }),
      makeSong('B', { id: '2' }),
      makeSong('C', { id: '3' }),
    ];
    page.sendList({ name: 'List', songs });
    const last = page.getCards()[2];
    sendPress(last);
    findChild(last, 'cover')?.focus();

    page.sendList({ name: 'List', songs: [songs[2], songs[0], songs[1]] });

    expect(page.getCards().map((card) => readCard(card).texts[0])).toEqual(['C', 'A', 'B']);
    expect(page.getCards()[0]).toBe(last);
    expect(page.clips[0]).toMatchObject({ paused: false, pauseCount: 0, isLetGo: false });
    expect(page.getFocusedElement()).toBe(findChild(last, 'cover'));
  });

  it('stops a clip whose song left the list, and lets go of it', async () => {
    const page = await openPage();
    page.sendList(LIST);
    sendPress(page.getCards()[1]);

    page.sendList({ name: 'Sunday, slowly', songs: [LIST.songs[0], LIST.songs[2]] });

    expect(page.getCards().map((card) => readCard(card).texts[0])).toEqual(['Halo <b>', 'Missing']);
    expect(page.clips[0]).toMatchObject({ paused: true, isLetGo: true, src: '', loadCount: 1 });
  });

  it('draws a card again around its clip when what it says changed and the clip did not', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const halo = page.getCards()[0];
    sendPress(halo);
    page.clips[0]?.moveTime(12);
    findChild(halo, 'cover')?.focus();

    page.sendList({
      name: 'Sunday, slowly',
      songs: [{ ...LIST.songs[0], match: { ...HALO, album: 'Another album' } }],
    });

    expect(page.getCards()).toEqual([halo]);
    expect(halo?.removeCount).toBe(0);
    expect(readCard(halo).texts[1]).toBe('Beyoncé · Another album');
    expect(page.clips).toHaveLength(1);
    expect(page.clips[0]).toMatchObject({ paused: false, pauseCount: 0, isLetGo: false });
    // What the clip is doing is on the new button and bar, and the keyboard is on that button.
    expect(readButton(halo)).toEqual({ label: 'Pause the clip of Halo <b>', sign: '❚❚' });
    expect(halo?.className).toBe('song is-playing');
    expect(readProgress(halo)).toEqual({ value: 0.4, time: '0:12 / 0:30' });
    expect(page.getFocusedElement()).toBe(findChild(halo, 'cover'));

    sendPress(halo);
    expect(page.clips[0]?.paused).toBe(true);
    expect(readButton(halo).label).toBe('Play the clip of Halo <b>');
  });

  it('keeps what a card said of its clip, and the keyboard on a link, through a redraw', async () => {
    const page = await openPage();
    const quiet = makeSong('Quiet', { id: '7', previewUrl: null });
    page.sendList({ name: 'List', songs: [LIST.songs[0], quiet] });
    const [halo, second] = page.getCards();
    sendPress(halo);
    page.clips[0]?.sendFailure(2);
    findChild(second, 'a')?.focus();

    page.sendList({
      name: 'List',
      songs: [
        { ...LIST.songs[0], match: { ...HALO, album: 'Another album' } },
        { ...quiet, match: { ...quiet.match, album: 'Another album' } },
      ],
    });

    expect(page.getCards()).toEqual([halo, second]);
    expect(readCard(halo).texts).toEqual([
      'Halo <b>',
      'Beyoncé · Another album',
      expect.stringContaining('The clip did not load'),
    ]);
    // A card with no clip has no button: the keyboard is back on its link.
    expect(page.getFocusedElement()).toBe(findChild(second, 'a'));
  });

  it('stops a clip whose song is still listed with another clip', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const halo = page.getCards()[0];
    sendPress(halo);
    const previewUrl = HALO.previewUrl.replace('halo', 'halo-live');

    page.sendList({
      name: 'Sunday, slowly',
      songs: [{ ...LIST.songs[0], match: { ...HALO, previewUrl } }],
    });

    expect(page.getCards()).toHaveLength(1);
    expect(page.getCards()[0]).not.toBe(halo);
    expect(page.clips[0]).toMatchObject({ paused: true, isLetGo: true });
    sendPress(page.getCards()[0]);
    expect(page.clips[1]).toMatchObject({ paused: false, src: previewUrl });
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

  it('says in words that the browser cannot play Apple’s clips when it says it cannot', async () => {
    const page = await openPage({ canPlayClips: false, isPlayHeld: true });
    page.sendList(LIST);
    const card = page.getCards()[0];

    sendPress(card);
    // As a browser does it: the error on the clip, then the play that was asked for refused.
    page.clips[0]?.sendLoadFailure(4);
    await page.waitForScript();

    expect(readCard(card).texts[2]).toBe(
      'This browser cannot play Apple’s clips. Open this page in Safari to listen.',
    );
    expect(page.clips[0]?.askedTypes).toEqual(['audio/mp4; codecs="mp4a.40.2"']);
    expect(readButton(card).label).toBe('Play the clip of Halo <b>');
    expect(card?.className).toBe('song');
    expect(page.clips[0]).toMatchObject({ isLetGo: true, loadCount: 1 });
  });

  it('does not blame a browser that plays such clips for one that did not load, and tries anew on a press', async () => {
    const page = await openPage({ isPlayHeld: true });
    page.sendList(LIST);
    const card = page.getCards()[0];
    const note =
      'The clip did not load: the connection dropped, or its address no longer works. Press play to try again.';

    for (const code of [4, 2]) {
      sendPress(card);
      expect(readCard(card).texts[2]).toBe('');
      page.clips.at(-1)?.sendLoadFailure(code);
      await page.waitForScript();
      expect([code, readCard(card).texts[2]]).toEqual([code, note]);
    }
    // A new clip for each press after a failure, and the note gone while it is tried.
    expect(page.clips).toHaveLength(2);
    sendPress(card);
    page.clips[2]?.startPlaying();
    await page.waitForScript();
    expect(readCard(card).texts[2]).toBe('');
    expect(card?.className).toBe('song is-playing');
  });

  it('says the browser could not play a clip that loaded and would not decode', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const card = page.getCards()[0];
    sendPress(card);

    page.clips[0]?.sendLoadFailure(3);

    expect(readCard(card).texts[2]).toContain('This browser cannot play Apple’s clips');
  });

  it('says a play the browser refused did not load, in its own words for that', async () => {
    const page = await openPage({ isPlayHeld: true });
    page.sendList(LIST);
    const card = page.getCards()[0];
    sendPress(card);

    page.clips[0]?.refusePlay('NotAllowedError');
    await page.waitForScript();

    expect(readCard(card).texts[2]).toContain('The clip did not load');
  });

  it('leaves a card’s new clip alone when the one it let go of fails late', async () => {
    const page = await openPage({ isPlayHeld: true });
    page.sendList(LIST);
    const card = page.getCards()[0];
    sendPress(card);
    const first = page.clips[0];
    first?.sendFailure(4);
    sendPress(card);
    page.clips[1]?.startPlaying();

    // The first clip's play is refused only now, after the second one started.
    first?.refusePlay('NotSupportedError');
    first?.sendFailure(4);
    await page.waitForScript();

    expect(readCard(card).texts[2]).toBe('');
    expect(page.clips[1]).toMatchObject({ paused: false, isLetGo: false });
    expect(card?.className).toBe('song is-playing');
  });

  it('does not call a pause that came before the clip started a failure', async () => {
    const page = await openPage({ isPlayHeld: true });
    page.sendList(LIST);
    const [first, second] = page.getCards();

    sendPress(first);
    sendPress(first);
    await page.waitForScript();

    expect(readCard(first).texts[2]).toBe('');
    expect(page.clips[0]).toMatchObject({ isLetGo: false, paused: true });

    // The same for a card taken out while its clip was still starting.
    sendPress(second);
    page.sendList({ name: 'List', songs: [LIST.songs[0]] });
    await page.waitForScript();
    expect(page.clips[1]).toMatchObject({ isLetGo: true, paused: true });
    expect(page.getCards()).toEqual([first]);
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
    const connection = page.getElement('connection');
    page.sendList(LIST);
    sendPress(page.getCards()[0]);
    expect(connection.writeCount).toBe(0);

    page.streams[0]?.sendEvent('error', {});
    // A stream that was closed says nothing more; if it did, nothing would come of it.
    page.streams[0]?.sendLateEvent('error');

    expect(page.streams[0]?.isClosed).toBe(true);
    expect(connection.textContent).toContain('This is the last list');
    expect(connection.className).toBe('connection is-away');
    expect(page.getCards()).toHaveLength(3);
    expect(page.clips[0]?.paused).toBe(false);
    expect(page.timers.map((timer) => timer.milliseconds)).toEqual([2000]);

    // Time is the test's: the retry happens when it says so, and fails here, twice.
    page.timers[0]?.finish();
    page.streams[1]?.sendEvent('error', {});
    page.timers[1]?.finish();
    page.streams[2]?.sendEvent('error', {});
    expect(page.streams.map((stream) => stream.isClosed)).toEqual([true, true, true]);
    // The line that is read aloud was written once, not at every try.
    expect(connection.writeCount).toBe(1);

    page.timers[2]?.finish();
    expect(page.streams).toHaveLength(4);
    expect(page.streams[3]?.url).toBe('/events');
    page.streams[3]?.sendEvent('open', {});
    page.sendList(LIST);

    expect(connection.textContent).toBe('');
    expect(connection.className).toBe('connection');
    expect(page.getCards()).toHaveLength(3);
    expect(page.clips[0]?.paused).toBe(false);
  });

  it('tries its server at once when the page is come back to, and only while it has none', async () => {
    const page = await openPage();

    for (const type of ['visibilitychange', 'focus', 'online']) {
      page.sendPageEvent(type);
    }
    expect(page.streams).toHaveLength(1);

    page.streams[0]?.sendEvent('error', {});
    page.sendPageEvent('visibilitychange');

    expect(page.streams).toHaveLength(2);
    // The wait that was running is called off: one stream, never two.
    expect(page.timers.map((timer) => timer.isStopped)).toEqual([true]);
    page.sendPageEvent('focus');
    expect(page.streams).toHaveLength(2);
    page.streams[1]?.sendEvent('error', {});
    page.sendPageEvent('online');
    expect(page.streams).toHaveLength(3);
    page.streams[2]?.sendEvent('error', {});
    page.sendPageEvent('focus');
    expect(page.streams).toHaveLength(4);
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

// Every element the script asks the page for by its id.
const PAGE_IDS = [
  'name',
  'summary',
  'connection',
  'songs',
  'swap',
  'swap-title',
  'swap-close',
  'swap-out-label',
  'swap-out',
  'swap-in',
  'swap-mentions',
  'swap-problem',
  'swap-cancel',
  'swap-confirm',
];

// An element of the page, as much of one as the script uses. The browser's own names that are
// not this project's verbs are written in brackets, here and in the stand-ins below.
class FakeElement {
  tagName: string;
  className = '';
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  attributes = new Map<string, string>();
  listeners = new Map<string, Listener[]>();
  // How often the element was taken out of where it was, and how often its text was written.
  removeCount = 0;
  writeCount = 0;
  text = '';
  keyboard: Focus;
  [property: string]: unknown;

  constructor(tagName: string, focus: Focus) {
    this.tagName = tagName;
    this.keyboard = focus;
  }

  get textContent(): string {
    return this.text;
  }

  set textContent(text: string) {
    this.text = text;
    this.writeCount += 1;
  }

  ['append'](...elements: FakeElement[]): void {
    for (const element of elements) {
      this.insertBefore(element, null);
    }
  }

  ['insertBefore'](element: FakeElement, reference: FakeElement | null): void {
    const isChild = reference === null || this.children.includes(reference);
    if (!isChild) {
      throw new Error('NotFoundError: the element to insert before is not a child.');
    }
    if (element.parent !== null) {
      element.remove();
    }
    const position = reference === null ? this.children.length : this.children.indexOf(reference);
    this.children.splice(position, 0, element);
    element.parent = this;
  }

  replaceChildren(...elements: FakeElement[]): void {
    for (const child of [...this.children]) {
      child.remove();
    }
    this.append(...elements);
  }

  remove(): void {
    const siblings = this.parent?.children ?? [];
    const position = siblings.indexOf(this);
    if (position !== -1) {
      siblings.splice(position, 1);
    }
    this.parent = null;
    this.removeCount += 1;
    // As a browser does: what is taken out of the page loses the keyboard, and does not get
    // it back by being put in again.
    const hasFocus = this.keyboard.element !== null && this.contains(this.keyboard.element);
    if (hasFocus) {
      this.keyboard.element = null;
    }
  }

  ['contains'](element: FakeElement | null): boolean {
    let ancestor = element;
    while (ancestor !== null) {
      if (ancestor === this) {
        return true;
      }
      ancestor = ancestor.parent;
    }
    return false;
  }

  ['focus'](): void {
    this.keyboard.element = this;
  }

  // A dialog, as a browser opens and closes one: closing says so to who listens.
  ['showModal'](): void {
    this.open = true;
  }

  ['close'](): void {
    if (this.open !== true) {
      throw new Error('The dialog is not open.');
    }
    this.open = false;
    this.sendEvent('close');
  }

  sendEvent(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({});
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
}

interface Focus {
  element: FakeElement | null;
}

interface ClipSettings {
  canPlayClips: boolean;
  // Whether a play waits for the test to say how it went, as it waits for the network.
  isPlayHeld: boolean;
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
  loadCount = 0;
  isLetGo = false;
  askedTypes: string[] = [];
  listeners = new Map<string, Listener[]>();
  settings: ClipSettings;
  // The play that was asked for and has not started or failed yet.
  refuse: ((problem: { name: string }) => void) | null = null;
  accept: (() => void) | null = null;

  constructor(settings: ClipSettings) {
    this.settings = settings;
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  sendEvent(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({});
    }
  }

  canPlayType(type: string): string {
    this.askedTypes.push(type);
    return this.settings.canPlayClips ? 'probably' : '';
  }

  ['play'](): Promise<void> {
    this.paused = false;
    this.sendEvent('play');
    if (!this.settings.isPlayHeld) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      this.accept = resolve;
      this.refuse = reject;
    });
  }

  ['pause'](): void {
    if (!this.paused) {
      this.pauseCount += 1;
      this.paused = true;
      this.sendEvent('pause');
    }
    // A play that had not started is over, and its promise says so.
    this.refusePlay('AbortError');
  }

  removeAttribute(name: string): void {
    this.isLetGo = name === 'src';
    this.src = '';
  }

  load(): void {
    this.loadCount += 1;
  }

  startPlaying(): void {
    this.accept?.();
    this.accept = null;
    this.refuse = null;
  }

  refusePlay(name: string): void {
    this.refuse?.({ name });
    this.accept = null;
    this.refuse = null;
  }

  moveTime(seconds: number): void {
    this.currentTime = seconds;
    this.sendEvent('timeupdate');
  }

  finish(isPauseSent: boolean): void {
    this.currentTime = this.duration;
    this.paused = true;
    if (isPauseSent) {
      this.sendEvent('pause');
    }
    this.sendEvent('ended');
  }

  sendFailure(code: number): void {
    this.error = { code };
    this.paused = true;
    this.sendEvent('error');
  }

  // A clip that did not load, as a browser reports it: the error, then the play refused.
  sendLoadFailure(code: number): void {
    this.sendFailure(code);
    this.refusePlay('NotSupportedError');
  }
}

class FakeStream {
  url: string;
  isClosed = false;
  listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  ['close'](): void {
    this.isClosed = true;
  }

  // A closed stream sends nothing, as a browser's does not.
  sendEvent(type: string, event: { data?: string }): void {
    if (!this.isClosed) {
      this.sendLateEvent(type, event);
    }
  }

  // An event that was already on its way when the stream was closed.
  sendLateEvent(type: string, event: { data?: string } = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

interface Timer {
  milliseconds: number;
  isStopped: boolean;
  finish: () => void;
}

// A swap the page sent, and the test's way to answer it.
interface SentRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  answer: (status: number) => void;
  fail: () => void;
}

interface Page {
  requests: SentRequest[];
  getElement: (id: string) => FakeElement;
  getCards: () => FakeElement[];
  getTitle: () => string;
  getFocusedElement: () => FakeElement | null;
  clips: FakeClip[];
  streams: FakeStream[];
  timers: Timer[];
  // A list as preview.mjs is given it, sent the way the server sends it.
  sendList: (list: unknown, revision?: number) => void;
  sendTicket: (ticket: string) => void;
  sendPageList: (pageList: unknown) => void;
  // What the browser tells the page of itself: that it is seen again, or back on the network.
  sendPageEvent: (type: string) => void;
  // Lets what the script does after a play was refused happen.
  waitForScript: () => Promise<void>;
}

async function openPage(settings: Partial<ClipSettings> = {}): Promise<Page> {
  const script = await readFile(new URL('preview.js', import.meta.url), 'utf8');
  const focus: Focus = { element: null };
  const clipSettings = { canPlayClips: true, isPlayHeld: false, ...settings };
  const elements = new Map(
    PAGE_IDS.map((id) => [id, new FakeElement(id, focus)]),
  );
  const pageListeners = new Map<string, Listener[]>();
  const addPageListener = (type: string, listener: Listener) => {
    pageListeners.set(type, [...(pageListeners.get(type) ?? []), listener]);
  };
  const page: Page = {
    requests: [],
    getElement: (id) => {
      const element = elements.get(id);
      if (element === undefined) {
        throw new Error(`The page has no element "${id}".`);
      }
      return element;
    },
    getCards: () => [...page.getElement('songs').children],
    getTitle: () => String(document.title),
    getFocusedElement: () => focus.element,
    clips: [],
    streams: [],
    timers: [],
    sendList: (list, revision = 1) => {
      const arrangement = buildArrangement(readPreview(JSON.stringify(list)));
      page.sendPageList(buildPageList(arrangement, revision));
    },
    sendTicket: (ticket) => {
      page.streams.at(-1)?.sendEvent('ticket', { data: JSON.stringify(ticket) });
    },
    sendPageList: (pageList) => {
      page.streams.at(-1)?.sendEvent('list', { data: JSON.stringify(pageList) });
    },
    sendPageEvent: (type) => {
      for (const listener of pageListeners.get(type) ?? []) {
        listener({});
      }
    },
    waitForScript: () => new Promise((resolve) => setImmediate(resolve)),
  };
  const document = {
    title: '',
    get activeElement() {
      return focus.element;
    },
    getElementById: (id: string) => page.getElement(id),
    createElement: (tagName: string) => new FakeElement(tagName, focus),
    addEventListener: addPageListener,
  };
  // The browser's names, given to the script as its globals.
  const globals = {
    document,
    window: { addEventListener: addPageListener },
    ['EventSource']: function (url: string) {
      const stream = new FakeStream(url);
      page.streams.push(stream);
      return stream;
    },
    ['Audio']: function () {
      const clip = new FakeClip(clipSettings);
      page.clips.push(clip);
      return clip;
    },
    fetch: (url: string, options: { method: string; headers: Record<string, string>; body: string }) =>
      new Promise((resolve, reject) => {
        page.requests.push({
          url,
          method: options.method,
          headers: options.headers,
          body: JSON.parse(options.body),
          answer: (status) => resolve({ status }),
          fail: () => reject(new Error('Failed to fetch')),
        });
      }),
    setTimeout: (finish: () => void, milliseconds: number) => {
      const timer = { milliseconds, isStopped: false, finish };
      page.timers.push(timer);
      return timer;
    },
    clearTimeout: (timer: Timer | null) => {
      if (timer !== null) {
        timer.isStopped = true;
      }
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
    sign: findChild(button, 'sign')?.textContent,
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
  expect(button?.listeners.get('click')).toHaveLength(1);
  button?.listeners.get('click')?.[0]?.({});
}
