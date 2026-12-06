import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { buildArrangement, buildPageList, readPreview, replaceSong } from '../lib/preview-list.mjs';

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
      'Position in the clip of Halo <b>',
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

  it('moves the clip to where its bar is put, playing or paused', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const card = page.getCards()[0];
    const bar = findChild(card, 'progress');
    expect(bar).toMatchObject({ tagName: 'input', type: 'range', min: 0, max: 1, step: 'any' });
    sendPress(card);
    const clip = page.clips[0];
    clip?.moveTime(3);

    sendSeek(card, 0.5);

    expect(clip).toMatchObject({ paused: false, currentTime: 15, pauseCount: 0 });
    expect(readProgress(card)).toEqual({ value: 0.5, time: '0:15 / 0:30' });
    expect(bar?.attributes.get('aria-valuetext')).toBe('0:15 / 0:30');

    sendPress(card);
    sendSeek(card, 0.9);

    // A paused clip is moved and stays paused.
    expect(clip).toMatchObject({ paused: true, currentTime: 27 });
    expect(readProgress(card)).toEqual({ value: 0.9, time: '0:27 / 0:30' });
    expect(page.clips).toHaveLength(1);
  });

  it('has a bar that moves nothing before the clip has a length', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const card = page.getCards()[0];
    const bar = findChild(card, 'progress');

    // No clip yet: the bar is off, and an event sent to it all the same makes no clip.
    expect(bar?.disabled).toBe(true);
    sendSeek(card, 0.5);
    expect(page.clips).toHaveLength(0);

    sendPress(card);
    Object.assign(page.clips[0] ?? {}, { duration: Number.NaN });
    page.clips[0]?.moveTime(0);
    expect(bar?.disabled).toBe(true);
    sendSeek(card, 0.5);
    expect(page.clips[0]?.currentTime).toBe(0);

    Object.assign(page.clips[0] ?? {}, { duration: 30 });
    page.clips[0]?.moveTime(1);
    expect(bar?.disabled).toBe(false);
  });

  it('turns the bar off again when the clip is let go of', async () => {
    const page = await openPage();
    page.sendList(LIST);
    const card = page.getCards()[0];
    sendPress(card);
    page.clips[0]?.moveTime(12);

    page.clips[0]?.sendLoadFailure(4);
    await Promise.resolve();

    expect(findChild(card, 'progress')).toMatchObject({ disabled: true, value: 0 });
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
    const list = buildPageList(buildArrangement(readPreview(JSON.stringify(LIST))), 1);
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

describe('the preview page’s Swap buttons', () => {
  it('give a card of a list with no mentions no Swap button, and exactly what it had', async () => {
    const page = await openPage();

    page.sendList(LIST);

    for (const card of page.getCards()) {
      expect(findChild(card, 'swap')).toBeUndefined();
      expect(findChild(card, 'swap-note')).toBeUndefined();
      expect(card.children.map((child) => child.className)).toEqual([
        'position',
        'cover',
        'about',
        'listen',
      ]);
    }
    expect(page.getCards().map(readListen)).toEqual([
      ['input', 'span', 'a'],
      ['input', 'span'],
      [],
    ]);
  });

  it('are on every card of a list with mentions: one with a clip, one with none and one with no match', async () => {
    const page = await openPage();

    page.sendList({
      name: 'Swaps',
      songs: [
        SWAP_LIST.songs[0],
        SWAP_LIST.songs[1],
        { title: 'Missing', artist: 'Nobody', match: null },
      ],
      mentions: SWAP_LIST.mentions,
    });

    expect(page.getElement('summary').textContent).toBe(
      '3 songs · 1 with a clip of about 30 seconds · 3 honorable mentions to swap in',
    );
    expect(page.getCards().map(readListen)).toEqual([
      ['input', 'span', 'a', 'button'],
      ['a', 'button'],
      ['button'],
    ]);
    const buttons = page.getCards().map((card) => findChild(card, 'swap'));
    expect(buttons.map((button) => [button?.tagName, button?.type, button?.textContent])).toEqual([
      ['button', 'button', 'Swap'],
      ['button', 'button', 'Swap'],
      ['button', 'button', 'Swap'],
    ]);
    expect(buttons.map((button) => button?.attributes.get('aria-label'))).toEqual([
      'Swap One for an honorable mention',
      'Swap Two for an honorable mention',
      'Swap Missing for an honorable mention',
    ]);
    // Drawing them makes no clip and sends nothing.
    expect(page.clips).toEqual([]);
    expect(page.requests).toEqual([]);
  });

  it('go when the list is revised to have no mentions and come when it gains some, a playing clip going on', async () => {
    const page = await openSwapPage();
    const card = page.getCards()[0];
    sendPress(card);
    page.clips[0]?.moveTime(7);

    page.sendList({ name: SWAP_LIST.name, songs: SWAP_LIST.songs }, 5);

    expect(page.getCards().map((shown) => findChild(shown, 'swap'))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(page.getCards()[0]).toBe(card);
    expect(readListen(card)).toEqual(['input', 'span', 'a']);
    expect(page.clips[0]).toMatchObject({ paused: false, pauseCount: 0, isLetGo: false });

    page.sendList(SWAP_LIST, 6);

    expect(page.getCards().map((shown) => findChild(shown, 'swap')?.textContent)).toEqual([
      'Swap',
      'Swap',
      'Swap',
    ]);
    expect(page.getCards()[0]).toBe(card);
    expect(card?.removeCount).toBe(0);
    expect(page.clips).toHaveLength(1);
    expect(page.clips[0]).toMatchObject({
      paused: false,
      currentTime: 7,
      pauseCount: 0,
      isLetGo: false,
    });
    expect(readButton(card)).toEqual({ label: 'Pause the clip of One', sign: '❚❚' });
    expect(card?.className).toBe('song is-playing');
  });

  it('are next to what a card says of the song it replaced', async () => {
    const page = await openSwapPage();

    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 3, mentionPosition: 1 }, 5));

    const cards = page.getCards();
    expect(readCard(cards[2]).texts).toEqual(['Lua', CREDIT, 'Replaced These days', '']);
    expect(findChild(cards[2], 'swap-note')).toMatchObject({ tagName: 'p' });
    expect(findChild(cards[2], 'swap')?.attributes.get('aria-label')).toBe(
      'Swap Lua for an honorable mention',
    );
    expect(findChild(cards[0], 'swap-note')).toBeUndefined();
    expect(findChild(cards[1], 'swap-note')).toBeUndefined();
  });
});

describe('the preview page’s swap dialog', () => {
  it('opens on a press of Swap with the song going out, an empty slot and one row a mention', async () => {
    const page = await openSwapPage();

    openSwapDialog(page, 3);

    expect(readSwapDialog(page)).toEqual({
      isOpen: true,
      title: 'Replace song 3',
      outLabel: 'Going out · song 3',
      out: [
        {
          className: 'tile',
          texts: ['These days', CREDIT],
          play: 'Play the clip of These days',
          pressed: null,
        },
      ],
      slot: { className: 'slot is-empty', texts: ['Choose an honorable mention below.'] },
      rows: [
        {
          className: 'mention',
          texts: ['Lua', CREDIT],
          play: 'Play the clip of Lua',
          pressed: 'false',
        },
        {
          className: 'mention',
          texts: ['Mute', CREDIT, 'No clip for this song'],
          play: null,
          pressed: 'false',
        },
        {
          className: 'mention',
          texts: ['Nude', CREDIT],
          play: 'Play the clip of Nude',
          pressed: 'false',
        },
      ],
      problem: '',
      confirm: 'Swap',
    });
    // Opening sends nothing and makes no clip.
    expect(page.requests).toEqual([]);
    expect(page.clips).toEqual([]);
  });

  it('opens for the place its card is at when Swap is pressed, also for a song with no clip', async () => {
    const page = await openSwapPage();
    const card = page.getCards()[2];
    page.sendList(
      { ...SWAP_LIST, songs: [SWAP_LIST.songs[2], SWAP_LIST.songs[0], SWAP_LIST.songs[1]] },
      5,
    );
    expect(page.getCards()[0]).toBe(card);

    openSwapDialog(page, 1);

    expect(readSwapDialog(page)).toMatchObject({
      title: 'Replace song 1',
      outLabel: 'Going out · song 1',
      out: [{ texts: ['These days', CREDIT] }],
    });
    sendClick(page.getElement('swap-cancel'));

    openSwapDialog(page, 3);

    expect(readSwapDialog(page)).toMatchObject({
      title: 'Replace song 3',
      outLabel: 'Going out · song 3',
      out: [{ className: 'tile', texts: ['Two', CREDIT, 'No clip for this song'], play: null }],
    });
    sendChoice(getRows(page)[2]);
    sendConfirm(page);
    expect(page.requests.map((request) => request.body)).toEqual([
      { revision: 5, songPosition: 3, mentionPosition: 3 },
    ]);
  });

  it('draws a row for who cannot see it too, and a mention with no clip with no play button', async () => {
    const page = await openSwapPage();

    openSwapDialog(page, 3);

    const [lua, mute] = getRows(page);
    expect(lua?.tagName).toBe('li');
    expect(findChild(lua, 'cover')).toMatchObject({ tagName: 'button', type: 'button' });
    expect(findChild(lua, 'sign')?.attributes.get('aria-hidden')).toBe('true');
    expect(findChild(lua, 'choose')).toMatchObject({ tagName: 'button', type: 'button' });
    expect(findChild(lua, 'progress')?.attributes.get('aria-label')).toBe(
      'Position in the clip of Lua',
    );
    expect(findChild(lua, 'problem')?.attributes.get('role')).toBe('status');
    // Its cover is a picture and no button: nothing on it is pressed, nothing shows a progress.
    expect(findChild(mute, 'cover')).toMatchObject({ tagName: 'div' });
    expect(findChild(mute, 'cover')?.listeners.size).toBe(0);
    expect(findChild(mute, 'sign')).toBeUndefined();
    expect(findChild(mute, 'progress')).toBeUndefined();
    expect(findChild(mute, 'img')?.src).toBe(HALO.artworkUrl);
    expect(findChild(mute, 'choose')).toMatchObject({ tagName: 'button', type: 'button' });
  });

  it('says in its row that a mention was in the playlist', async () => {
    const page = await openSwapPage();
    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 3, mentionPosition: 1 }, 5));

    openSwapDialog(page, 3);

    expect(readSwapDialog(page)).toMatchObject({
      out: [{ texts: ['Lua', CREDIT, 'Replaced These days'] }],
      rows: [
        { texts: ['These days', CREDIT, 'Was in the playlist'] },
        { texts: ['Mute', CREDIT, 'No clip for this song'] },
        { texts: ['Nude', CREDIT] },
      ],
    });
    expect(findChild(getRows(page)[0], 'swap-note')?.tagName).toBe('span');
  });

  it('fills the slot with the mention that is chosen and names both songs on the button, touching no clip', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    const [lua, mute, nude] = getRows(page);
    sendPress(nude);

    sendChoice(lua);

    expect(readSwapDialog(page)).toMatchObject({
      isOpen: true,
      slot: { className: 'slot', texts: ['Lua', CREDIT] },
      rows: [
        { className: 'mention is-chosen', pressed: 'true' },
        { className: 'mention', pressed: 'false' },
        { className: 'mention is-playing', pressed: 'false' },
      ],
      problem: '',
      confirm: 'Swap These days for Lua',
    });
    expect(readSwapSong(getTile(page, 'swap-in'))).toEqual({
      className: 'tile',
      texts: ['Lua', CREDIT],
      play: 'Play the clip of Lua',
      pressed: null,
    });
    // The clip that was playing in a row plays on, and no other was made.
    expect(page.clips).toHaveLength(1);
    expect(page.clips[0]).toMatchObject({ paused: false, pauseCount: 0, isLetGo: false });
    expect(readButton(nude)).toEqual({ label: 'Pause the clip of Nude', sign: '❚❚' });

    // Another choice takes its place, the playing row's own included.
    sendChoice(nude);

    expect(readSwapDialog(page)).toMatchObject({
      slot: { className: 'slot', texts: ['Nude', CREDIT] },
      rows: [
        { className: 'mention', pressed: 'false' },
        { className: 'mention', pressed: 'false' },
        { className: 'mention is-chosen is-playing', pressed: 'true' },
      ],
      confirm: 'Swap These days for Nude',
    });
    expect(page.getElement('swap-in').children).toHaveLength(1);

    sendChoice(mute);

    expect(readSwapDialog(page)).toMatchObject({
      slot: { className: 'slot', texts: ['Mute', CREDIT, 'No clip for this song'] },
      confirm: 'Swap These days for Mute',
    });
    expect(readSwapSong(getTile(page, 'swap-in')).play).toBeNull();
    expect(page.clips).toHaveLength(1);
    expect(page.clips[0]).toMatchObject({ paused: false, pauseCount: 0, isLetGo: false });
    expect(page.requests).toEqual([]);
  });

  it('lets the clip of the song going out play on through a choice', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendPress(getTile(page, 'swap-out'));

    sendChoice(getRows(page)[0]);
    sendChoice(getRows(page)[2]);

    expect(page.clips).toHaveLength(1);
    expect(page.clips[0]).toMatchObject({ paused: false, pauseCount: 0, isLetGo: false });
    expect(getTile(page, 'swap-out')?.className).toBe('tile is-playing');
  });

  it('stops the clip of a song that left the slot for another choice, and lets go of it', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);
    sendPress(getTile(page, 'swap-in'));

    sendChoice(getRows(page)[2]);

    expect(page.clips).toHaveLength(1);
    expect(page.clips[0]).toMatchObject({ paused: true, isLetGo: true });
    expect(readSwapSong(getTile(page, 'swap-in'))).toMatchObject({
      className: 'tile',
      texts: ['Nude', CREDIT],
    });
  });

  it('stops no clip when the mention that is already chosen is chosen again', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);
    sendPress(getTile(page, 'swap-in'));

    sendChoice(getRows(page)[0]);

    expect(page.clips[0]).toMatchObject({ paused: false, pauseCount: 0, isLetGo: false });
  });

  it('moves a mention’s clip by its bar and chooses nothing by it', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    const row = getRows(page)[0];
    sendPress(row);
    page.clips[0]?.moveTime(3);

    sendSeek(row, 0.5);

    expect(page.clips[0]).toMatchObject({ paused: false, currentTime: 15 });
    expect(readProgress(row)).toEqual({ value: 0.5, time: '0:15 / 0:30' });
    expect(readSwapDialog(page)).toMatchObject({
      slot: { className: 'slot is-empty' },
      rows: [{ pressed: 'false' }, { pressed: 'false' }, { pressed: 'false' }],
    });
  });

  it('plays a mention’s clip from its cover and chooses nothing by it', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    const row = getRows(page)[0];

    sendPress(row);
    page.clips[0]?.moveTime(12);

    expect(page.clips).toHaveLength(1);
    expect(page.clips[0]).toMatchObject({
      src: buildClipUrl('21'),
      preload: 'none',
      paused: false,
    });
    // The same border, sign and progress as a playing card.
    expect(row?.className).toBe('mention is-playing');
    expect(readButton(row)).toEqual({ label: 'Pause the clip of Lua', sign: '❚❚' });
    expect(readProgress(row)).toEqual({ value: 0.4, time: '0:12 / 0:30' });
    expect(readSwapDialog(page)).toMatchObject({
      slot: { className: 'slot is-empty', texts: ['Choose an honorable mention below.'] },
      rows: [{ pressed: 'false' }, { pressed: 'false' }, { pressed: 'false' }],
      problem: '',
      confirm: 'Swap',
    });

    sendPress(row);

    expect(page.clips[0]).toMatchObject({ paused: true, currentTime: 12, isLetGo: false });
    expect(row?.className).toBe('mention');
    expect(readButton(row)).toEqual({ label: 'Play the clip of Lua', sign: '▶︎' });
    expect(readSwapDialog(page)).toMatchObject({
      slot: { className: 'slot is-empty' },
      confirm: 'Swap',
    });
    expect(page.requests).toEqual([]);
  });

  it('plays the two songs at the top too, one clip at a time', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);
    const outgoing = getTile(page, 'swap-out');
    const incoming = getTile(page, 'swap-in');

    sendPress(outgoing);

    expect(page.clips[0]).toMatchObject({ src: buildClipUrl('13'), paused: false });
    expect(outgoing?.className).toBe('tile is-playing');
    expect(readButton(outgoing)).toEqual({ label: 'Pause the clip of These days', sign: '❚❚' });

    sendPress(incoming);
    page.clips[1]?.moveTime(15);

    expect(page.clips[1]).toMatchObject({ src: buildClipUrl('21'), paused: false });
    expect(page.clips[0]).toMatchObject({ paused: true, pauseCount: 1, isLetGo: false });
    expect(outgoing?.className).toBe('tile');
    expect(incoming?.className).toBe('tile is-playing');
    expect(readProgress(incoming)).toEqual({ value: 0.5, time: '0:15 / 0:30' });

    sendPress(getRows(page)[2]);

    expect(page.clips.map((clip) => clip.paused)).toEqual([true, true, false]);
    expect(incoming?.className).toBe('tile');
    // Playing chose nothing: the slot still holds the mention that was chosen.
    expect(readSwapDialog(page)).toMatchObject({
      slot: { texts: ['Lua', CREDIT] },
      confirm: 'Swap These days for Lua',
    });
  });

  it('plays one clip at a time across the page and the dialog', async () => {
    const page = await openSwapPage();
    const card = page.getCards()[0];
    sendPress(card);

    openSwapDialog(page, 3);

    // Opening stops nothing.
    expect(page.clips[0]).toMatchObject({ paused: false, pauseCount: 0 });
    const row = getRows(page)[0];

    sendPress(row);

    expect(page.clips.map((clip) => clip.paused)).toEqual([true, false]);
    expect(page.clips[0]?.isLetGo).toBe(false);
    expect(card?.className).toBe('song');
    expect(row?.className).toBe('mention is-playing');

    sendPress(card);

    expect(page.clips.map((clip) => clip.paused)).toEqual([false, true]);
    expect(page.clips[1]?.isLetGo).toBe(false);
    expect(card?.className).toBe('song is-playing');
    expect(row?.className).toBe('mention');
    expect(page.clips).toHaveLength(2);
  });

  it('says in a row that its clip did not load', async () => {
    const page = await openSwapPage({ isPlayHeld: true });
    openSwapDialog(page, 3);
    const row = getRows(page)[0];

    sendPress(row);
    page.clips[0]?.sendLoadFailure(2);
    await page.waitForScript();

    expect(findChild(row, 'problem')?.textContent).toContain('The clip did not load');
    expect(row?.className).toBe('mention');
    expect(page.clips[0]?.isLetGo).toBe(true);
  });

  it('closes without sending or changing anything, and lets go of every clip started in it', async () => {
    for (const way of ['swap-cancel', 'swap-close', 'Esc']) {
      const page = await openSwapPage();
      const card = page.getCards()[0];
      sendPress(card);
      page.clips[0]?.moveTime(12);
      sendPress(card);
      const cards = page.getCards();
      const shownCards = cards.map(readCard);
      openSwapDialog(page, 3);
      sendPress(getTile(page, 'swap-out'));
      sendPress(getRows(page)[2]);
      sendChoice(getRows(page)[0]);
      sendPress(getTile(page, 'swap-in'));
      expect(page.clips.map((clip) => clip.paused)).toEqual([true, true, true, false]);

      sendClosing(page, way);

      expect([way, isDialogOpen(page)]).toEqual([way, false]);
      expect(page.requests).toEqual([]);
      expect(page.clips.slice(1).map((clip) => [clip.paused, clip.isLetGo, clip.src])).toEqual([
        [true, true, ''],
        [true, true, ''],
        [true, true, ''],
      ]);
      // The card's own clip, paused before the dialog opened, is where it was.
      expect(page.clips[0]).toMatchObject({
        paused: true,
        currentTime: 12,
        pauseCount: 1,
        loadCount: 0,
        isLetGo: false,
      });
      expect(page.getCards().map((shown, index) => shown === cards[index])).toEqual([
        true,
        true,
        true,
      ]);
      expect(page.getCards().map(readCard)).toEqual(shownCards);
      expect(cards.map((shown) => shown.removeCount)).toEqual([0, 0, 0]);
      for (const id of ['swap-out', 'swap-in', 'swap-mentions']) {
        expect([id, page.getElement(id).children]).toEqual([id, []]);
      }

      // Opened again, nothing is chosen, and the card's clip goes on from where it was.
      openSwapDialog(page, 3);
      expect(readSwapDialog(page)).toMatchObject({
        slot: { className: 'slot is-empty' },
        rows: [{ pressed: 'false' }, { pressed: 'false' }, { pressed: 'false' }],
        problem: '',
        confirm: 'Swap',
      });
      expect(page.clips).toHaveLength(4);
      sendClosing(page, way);
      sendPress(card);
      expect(page.clips).toHaveLength(4);
      expect(page.clips[0]).toMatchObject({ paused: false, currentTime: 12 });
    }
  });

  it('says to choose a mention first when it is confirmed with none, and sends nothing', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);

    sendConfirm(page);

    expect(readSwapDialog(page)).toMatchObject({
      isOpen: true,
      slot: { className: 'slot is-empty' },
      problem: 'Choose a mention first.',
      confirm: 'Swap',
    });
    expect(page.requests).toEqual([]);
    // The button is not disabled: it is what says what is missing.
    expect(page.getElement('swap-confirm').disabled).toBeUndefined();
    expect(page.getElement('swap-confirm').attributes.size).toBe(0);

    // Choosing takes the words away.
    sendChoice(getRows(page)[0]);
    expect(readSwapDialog(page).problem).toBe('');
  });

  it('sends a confirmed swap as three numbers with the ticket, once, and nothing else', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);

    sendConfirm(page);
    // A second press while the swap is on its way.
    sendConfirm(page);

    expect(page.requests).toHaveLength(1);
    const request = page.requests[0];
    expect(request).toMatchObject({ url: '/swap', method: 'POST' });
    expect(request?.settingNames).toEqual(['method', 'headers', 'body']);
    expect(request?.headers).toStrictEqual({
      'Content-Type': 'application/json',
      'X-Mezcla-Preview-Ticket': TICKET,
    });
    // Positions from 1, and no other field: no title, no address.
    expect(request?.body).toStrictEqual({ revision: 4, songPosition: 3, mentionPosition: 1 });
    expect(request?.text).not.toMatch(/Lua|These days|https?:|apple|key|title/i);
    // Sending closes nothing and makes no clip: the answer does the rest.
    expect(isDialogOpen(page)).toBe(true);
    expect(page.clips).toEqual([]);
  });

  it('sends the positions of the place and of the mention, whichever they are', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 1);
    sendChoice(getRows(page)[2]);

    sendConfirm(page);

    expect(page.requests.map((request) => request.body)).toStrictEqual([
      { revision: 4, songPosition: 1, mentionPosition: 3 },
    ]);
  });

  it('sends the ticket the stream gave last', async () => {
    const page = await openPage();
    page.sendTicket('first-ticket');
    page.sendTicket('second-ticket');
    page.sendList(SWAP_LIST, 1);
    openSwapDialog(page, 2);
    sendChoice(getRows(page)[1]);

    sendConfirm(page);

    expect(page.requests.map((request) => request.headers['X-Mezcla-Preview-Ticket'])).toEqual([
      'second-ticket',
    ]);
    expect(page.requests[0]?.body).toStrictEqual({
      revision: 1,
      songPosition: 2,
      mentionPosition: 2,
    });
  });

  it('closes when the swap is made, and puts the keyboard on Swap of the card at that place when its list comes', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    const oldButton = page.getFocusedElement();
    sendPress(getRows(page)[0]);
    sendChoice(getRows(page)[0]);
    sendConfirm(page);

    page.requests[0]?.answer(204);
    await page.waitForScript();

    expect(isDialogOpen(page)).toBe(false);
    expect(page.clips[0]).toMatchObject({ paused: true, isLetGo: true });
    // The list is still the old one: the keyboard waits for the new one.
    expect(readCard(page.getCards()[2]).texts[0]).toBe('These days');
    expect(page.getFocusedElement()).toBe(oldButton);

    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 3, mentionPosition: 1 }, 5));

    const card = page.getCards()[2];
    expect(readCard(card).texts).toEqual(['Lua', CREDIT, 'Replaced These days', '']);
    expect(findChild(card, 'swap')).not.toBe(oldButton);
    expect(page.getFocusedElement()).toBe(findChild(card, 'swap'));
    expect(isDialogOpen(page)).toBe(false);
    expect(page.requests).toHaveLength(1);

    // Only once: a later list leaves the keyboard where the user put it.
    findChild(page.getCards()[0], 'cover')?.focus();
    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 3, mentionPosition: 1 }, 6));
    expect(page.getFocusedElement()).toBe(findChild(page.getCards()[0], 'cover'));
  });

  it('waits for the answer when the new list comes first, then does the same', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    const oldButton = page.getFocusedElement();
    sendPress(getRows(page)[0]);
    sendChoice(getRows(page)[0]);
    sendConfirm(page);

    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 3, mentionPosition: 1 }, 5));

    // The page is drawn; the dialog does not know yet whether this list is its swap's.
    const card = page.getCards()[2];
    expect(readCard(card).texts[0]).toBe('Lua');
    expect(isDialogOpen(page)).toBe(true);
    expect(page.getElement('swap-problem').textContent).toBe('');

    page.requests[0]?.answer(204);
    await page.waitForScript();

    expect(isDialogOpen(page)).toBe(false);
    expect(page.clips[0]).toMatchObject({ paused: true, isLetGo: true });
    expect(page.getElement('swap-problem').textContent).toBe('');
    expect(findChild(card, 'swap')).not.toBe(oldButton);
    expect(page.getFocusedElement()).toBe(findChild(card, 'swap'));
    expect(page.requests).toHaveLength(1);

    findChild(page.getCards()[0], 'cover')?.focus();
    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 3, mentionPosition: 1 }, 6));
    expect(page.getFocusedElement()).toBe(findChild(page.getCards()[0], 'cover'));
  });

  // The order a server answers in: the list that made the swap too late is on the stream before
  // the refusal.
  it('says nothing was swapped when the list changed first and the swap was refused, the song still at its place', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);
    sendConfirm(page);

    // Another page swapped song 1 for the third mention.
    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 1, mentionPosition: 3 }, 5));
    page.requests[0]?.answer(409);
    await page.waitForScript();

    expect(readSwapDialog(page)).toMatchObject({
      isOpen: true,
      slot: { texts: ['Lua', CREDIT] },
      problem:
        'The list changed before the swap got there, so nothing was swapped. Look again, then confirm.',
      confirm: 'Swap These days for Lua',
    });
    expect(readCard(page.getCards()[2]).texts[0]).toBe('These days');

    sendConfirm(page);

    expect(page.requests[1]?.body).toStrictEqual({
      revision: 5,
      songPosition: 3,
      mentionPosition: 1,
    });
  });

  it('does not pass a refused swap for one that was made when another song took that place first', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    const oldButton = page.getFocusedElement();
    sendChoice(getRows(page)[0]);
    sendConfirm(page);

    // Another page swapped the same song, for the third mention.
    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 3, mentionPosition: 3 }, 5));
    page.requests[0]?.answer(409);
    await page.waitForScript();

    // The dialog is still there, for the song that is at that place now, and says so.
    expect(readSwapDialog(page)).toMatchObject({
      isOpen: true,
      slot: { texts: ['Lua', CREDIT] },
      problem:
        'The list changed before the swap got there, so nothing was swapped. Look again, then confirm.',
      confirm: 'Swap Nude for Lua',
    });
    expect(readSwapSong(getTile(page, 'swap-out')).texts[0]).toBe('Nude');
    expect(page.getFocusedElement()).not.toBe(findChild(page.getCards()[2], 'swap'));
    expect(page.getFocusedElement()).not.toBe(oldButton);
  });

  it('goes on saying nothing was swapped when the refusal comes before the list it was refused for', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);
    sendConfirm(page);

    page.requests[0]?.answer(409);
    await page.waitForScript();
    // Another page had swapped the same song, for the third mention.
    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 3, mentionPosition: 3 }, 5));

    expect(readSwapDialog(page)).toMatchObject({
      isOpen: true,
      problem:
        'The list changed before the swap got there, so nothing was swapped. Look again, then confirm.',
      confirm: 'Swap Nude for Lua',
    });

    // Said once: the list after that is a change like any other.
    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 3, mentionPosition: 3 }, 6));
    expect(page.getElement('swap-problem').textContent).toBe(
      'The list changed. These are its songs now.',
    );
  });

  it('moves the keyboard to no card for a swap that was cancelled and then refused', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);
    sendConfirm(page);
    sendClosing(page, 'swap-cancel');
    findChild(page.getCards()[0], 'cover')?.focus();

    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 1, mentionPosition: 3 }, 5));
    page.requests[0]?.answer(409);
    await page.waitForScript();
    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 1, mentionPosition: 3 }, 6));

    expect(isDialogOpen(page)).toBe(false);
    expect(page.getFocusedElement()).not.toBe(findChild(page.getCards()[2], 'swap'));
  });

  it('says the swap did not reach the server when the list changed first and no answer came', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);
    sendConfirm(page);

    page.sendPageList(buildSwappedList(SWAP_LIST, { songPosition: 1, mentionPosition: 3 }, 5));
    page.requests[0]?.refuse();
    await page.waitForScript();

    expect(readSwapDialog(page)).toMatchObject({
      isOpen: true,
      problem:
        'The swap did not reach this page’s server, so nothing was swapped. Say in the conversation which song to swap.',
    });
  });

  it('stays open and says the list changed when the swap came too late, and sends again on a new confirm', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);
    sendConfirm(page);

    page.requests[0]?.answer(409);
    await page.waitForScript();

    expect(readSwapDialog(page)).toMatchObject({
      isOpen: true,
      slot: { texts: ['Lua', CREDIT] },
      problem:
        'The list changed before the swap got there, so nothing was swapped. Look again, then confirm.',
      confirm: 'Swap These days for Lua',
    });
    expect(page.getCards().map((card) => readCard(card).texts[0])).toEqual([
      'One',
      'Two',
      'These days',
    ]);

    sendConfirm(page);

    expect(page.requests).toHaveLength(2);
    expect(page.requests[1]?.body).toStrictEqual({
      revision: 4,
      songPosition: 3,
      mentionPosition: 1,
    });
  });

  it('stays open and says the swap did not reach the server when it was refused, failed or got no answer', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);

    for (const status of [403, 500, 400, 0]) {
      sendConfirm(page);
      sendAnswer(page.requests.at(-1), status);
      await page.waitForScript();

      expect([status, readSwapDialog(page)]).toMatchObject([
        status,
        {
          isOpen: true,
          slot: { texts: ['Lua', CREDIT] },
          problem:
            'The swap did not reach this page’s server, so nothing was swapped. Say in the conversation which song to swap.',
          confirm: 'Swap These days for Lua',
        },
      ]);
    }
    // After each, a new confirm sent again.
    expect(page.requests).toHaveLength(4);
    expect(page.getCards().map((card) => readCard(card).texts[0])).toEqual([
      'One',
      'Two',
      'These days',
    ]);

    // No list of a swap is waited for: the next one moves the keyboard nowhere.
    sendClick(page.getElement('swap-cancel'));
    findChild(page.getCards()[0], 'cover')?.focus();
    page.sendList(SWAP_LIST, 5);
    expect(page.getFocusedElement()).toBe(findChild(page.getCards()[0], 'cover'));
  });

  it('waits for no list after a swap that failed once its dialog was closed', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);
    sendConfirm(page);
    sendClick(page.getElement('swap-cancel'));

    page.requests[0]?.refuse();
    await page.waitForScript();
    findChild(page.getCards()[0], 'cover')?.focus();
    page.sendList({ ...SWAP_LIST, name: 'Swaps, revised' }, 5);

    expect(isDialogOpen(page)).toBe(false);
    expect(page.getElement('swap-problem').textContent).toBe('');
    expect(page.getFocusedElement()).toBe(findChild(page.getCards()[0], 'cover'));

    // And the dialog sends again when it is opened anew.
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);
    sendConfirm(page);
    expect(page.requests).toHaveLength(2);
  });

  it('is left alone by the same list sent again, a playing clip going on', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendPress(getRows(page)[2]);
    sendChoice(getRows(page)[0]);
    const rows = getRows(page);
    const tiles = [getTile(page, 'swap-out'), getTile(page, 'swap-in')];

    // As a stream that connects again to the same server sends them.
    page.sendTicket(TICKET);
    page.sendList(SWAP_LIST, 4);

    expect(getRows(page).map((row, index) => row === rows[index])).toEqual([true, true, true]);
    expect([getTile(page, 'swap-out'), getTile(page, 'swap-in')]).toEqual(tiles);
    expect(page.clips).toHaveLength(1);
    expect(page.clips[0]).toMatchObject({ paused: false, pauseCount: 0, isLetGo: false });
    expect(readSwapDialog(page)).toMatchObject({
      isOpen: true,
      slot: { texts: ['Lua', CREDIT] },
      rows: [{ className: 'mention is-chosen' }, {}, { className: 'mention is-playing' }],
      problem: '',
      confirm: 'Swap These days for Lua',
    });
  });

  it('is drawn again from a revised list that kept its song, with the choice kept and its clips stopped', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendPress(getRows(page)[2]);
    sendChoice(getRows(page)[0]);
    sendPress(getTile(page, 'swap-in'));
    const rows = getRows(page);

    // Another first song, and the mentions in another order: Lua is now the second.
    page.sendList(
      {
        name: 'Swaps, revised',
        songs: [makeSwapSong('New', '19'), SWAP_LIST.songs[1], SWAP_LIST.songs[2]],
        mentions: [SWAP_LIST.mentions[2], SWAP_LIST.mentions[0], SWAP_LIST.mentions[1]],
      },
      5,
    );

    expect(readSwapDialog(page)).toEqual({
      isOpen: true,
      title: 'Replace song 3',
      outLabel: 'Going out · song 3',
      out: [
        {
          className: 'tile',
          texts: ['These days', CREDIT],
          play: 'Play the clip of These days',
          pressed: null,
        },
      ],
      slot: { className: 'slot', texts: ['Lua', CREDIT] },
      rows: [
        {
          className: 'mention',
          texts: ['Nude', CREDIT],
          play: 'Play the clip of Nude',
          pressed: 'false',
        },
        {
          className: 'mention is-chosen',
          texts: ['Lua', CREDIT],
          play: 'Play the clip of Lua',
          pressed: 'true',
        },
        {
          className: 'mention',
          texts: ['Mute', CREDIT, 'No clip for this song'],
          play: null,
          pressed: 'false',
        },
      ],
      problem: 'The list changed. These are its songs now.',
      confirm: 'Swap These days for Lua',
    });
    for (const row of getRows(page)) {
      expect(rows).not.toContain(row);
    }
    expect(page.clips.map((clip) => [clip.paused, clip.isLetGo])).toEqual([
      [true, true],
      [true, true],
    ]);

    // The swap that is confirmed now is of the list that is shown now.
    sendConfirm(page);
    expect(page.requests.map((request) => request.body)).toStrictEqual([
      { revision: 5, songPosition: 3, mentionPosition: 2 },
    ]);
  });

  it('drops the choice when a revised list no longer has that mention', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendChoice(getRows(page)[0]);

    page.sendList(
      {
        ...SWAP_LIST,
        mentions: [makeSwapSong('Other', '29'), SWAP_LIST.mentions[1], SWAP_LIST.mentions[2]],
      },
      5,
    );

    expect(readSwapDialog(page)).toMatchObject({
      isOpen: true,
      slot: { className: 'slot is-empty', texts: ['Choose an honorable mention below.'] },
      rows: [
        { className: 'mention', texts: ['Other', CREDIT], pressed: 'false' },
        { className: 'mention', pressed: 'false' },
        { className: 'mention', pressed: 'false' },
      ],
      problem: 'The list changed. These are its songs now.',
      confirm: 'Swap',
    });

    sendConfirm(page);
    expect(page.requests).toEqual([]);
    expect(readSwapDialog(page).problem).toBe('Choose a mention first.');
  });

  it('closes when a revised list has another song at its place, no mention left, or no such place', async () => {
    const revisedLists = [
      { ...SWAP_LIST, songs: [SWAP_LIST.songs[0], SWAP_LIST.songs[1], makeSwapSong('New', '19')] },
      // The song that was going out, now at another place.
      { ...SWAP_LIST, songs: [SWAP_LIST.songs[2], SWAP_LIST.songs[1], SWAP_LIST.songs[0]] },
      { name: SWAP_LIST.name, songs: SWAP_LIST.songs },
      {
        name: SWAP_LIST.name,
        songs: [SWAP_LIST.songs[0], SWAP_LIST.songs[1]],
        mentions: [SWAP_LIST.mentions[0], SWAP_LIST.mentions[1]],
      },
    ];
    for (const [index, revisedList] of revisedLists.entries()) {
      const page = await openSwapPage();
      openSwapDialog(page, 3);
      sendPress(getRows(page)[0]);
      sendChoice(getRows(page)[0]);

      page.sendList(revisedList, 5);

      expect([index, isDialogOpen(page)]).toEqual([index, false]);
      expect(page.clips[0]).toMatchObject({ paused: true, isLetGo: true });
      expect(page.getElement('swap-mentions').children).toEqual([]);
      expect(page.requests).toEqual([]);
      expect(page.getCards()).toHaveLength(revisedList.songs.length);
    }
  });

  it('does not take the list of a server that was started again for the same one by its number', async () => {
    const page = await openSwapPage();
    openSwapDialog(page, 3);
    sendPress(getRows(page)[0]);
    sendChoice(getRows(page)[0]);
    const rows = getRows(page);

    page.sendTicket('ticket-of-a-new-server');
    page.sendList(SWAP_LIST, 4);

    expect(readSwapDialog(page)).toMatchObject({
      isOpen: true,
      slot: { texts: ['Lua', CREDIT] },
      rows: [{ className: 'mention is-chosen', pressed: 'true' }, {}, {}],
      problem: 'The list changed. These are its songs now.',
      confirm: 'Swap These days for Lua',
    });
    expect(getRows(page)[0]).not.toBe(rows[0]);
    expect(page.clips[0]).toMatchObject({ paused: true, isLetGo: true });

    sendConfirm(page);

    expect(page.requests.map((request) => request.headers)).toStrictEqual([
      { 'Content-Type': 'application/json', 'X-Mezcla-Preview-Ticket': 'ticket-of-a-new-server' },
    ]);
  });

  it('writes every text as text, a mention’s that reads as markup too', async () => {
    const title = '<img src=x onerror=alert(1)>';
    const page = await openPage();
    page.sendTicket(TICKET);
    page.sendList(
      {
        ...SWAP_LIST,
        songs: [SWAP_LIST.songs[0], SWAP_LIST.songs[1], makeSwapSong('<b>These</b> days', '13')],
        mentions: [
          {
            title,
            artist: '<i>Somebody</i>',
            match: { ...HALO, id: '21', title, artist: '<i>Somebody</i>' },
          },
          SWAP_LIST.mentions[1],
          SWAP_LIST.mentions[2],
        ],
      },
      4,
    );

    // The stand-in throws when markup is written to any element: none of this does.
    openSwapDialog(page, 3);
    const row = getRows(page)[0];
    sendChoice(row);
    sendPress(row);
    sendConfirm(page);

    expect(findChild(row, 'title')).toMatchObject({ tagName: 'span', textContent: title });
    expect(findChild(row, 'credit')?.textContent).toBe('<i>Somebody</i> · I Am... Sasha Fierce');
    expect(readButton(row).label).toBe(`Pause the clip of ${title}`);
    expect(readSwapDialog(page)).toMatchObject({
      out: [{ texts: ['<b>These</b> days', CREDIT] }],
      slot: { texts: [title, '<i>Somebody</i> · I Am... Sasha Fierce'] },
      confirm: `Swap <b>These</b> days for ${title}`,
    });
    expect(findChild(page.getCards()[2], 'swap')?.attributes.get('aria-label')).toBe(
      'Swap <b>These</b> days for an honorable mention',
    );
    // And none of it is sent.
    expect(page.requests[0]?.text).toBe('{"revision":4,"songPosition":3,"mentionPosition":1}');
  });
});

describe('the preview page’s two files', () => {
  it('have in the markup every element the script asks for by its id', async () => {
    const script = await readPageFile('preview.js');
    const markup = await readPageFile('preview.html');

    const askedIds = [...script.matchAll(/getElementById\('([^']+)'\)/g)].map((match) => match[1]);

    // No id is asked for by a name that is put together.
    expect(script.match(/getElementById\(/g)).toHaveLength(askedIds.length);
    expect(askedIds.toSorted()).toEqual(PAGE_IDS.toSorted());
    for (const id of askedIds) {
      expect([id, markup.split(`id="${id}"`).length - 1]).toEqual([id, 1]);
    }
  });

  it('have a script that names no address but Apple Music’s and its own /events and /swap, and writes no markup', async () => {
    const script = await readPageFile('preview.js');

    expect(script.match(/https?:[^'"`\s]*/g)).toEqual(['https://music.apple.com/']);
    // Every quoted text that starts as a path, and the two calls that reach the server.
    expect(script.match(/['"`]\/[^'"`\s]*['"`]/g)).toEqual(["'/events'", "'/swap'"]);
    expect(script.match(/new EventSource\([^)]*\)/g)).toEqual(["new EventSource('/events')"]);
    expect(script.match(/\bfetch\([^,)]*/g)).toEqual(["fetch('/swap'"]);
    expect(script).not.toMatch(
      /XMLHttpRequest|sendBeacon|WebSocket|\bimport\b|\blocation\b|window\.open|\.submit\(|\bwss?:/,
    );
    expect(script).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|DOMParser|srcdoc/,
    );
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

  // The script writes text as text: a stand-in that took markup would hide one that does not.
  set innerHTML(markup: string) {
    throw new Error(`The page's script wrote markup: ${markup}`);
  }

  set outerHTML(markup: string) {
    throw new Error(`The page's script wrote markup: ${markup}`);
  }

  ['insertAdjacentHTML'](position: string, markup: string): void {
    throw new Error(`The page's script wrote markup ${position}: ${markup}`);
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
  // The body as it was sent, and the names of everything the request was made with.
  text: string;
  settingNames: string[];
  answer: (status: number) => void;
  refuse: () => void;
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
  const elements = new Map(PAGE_IDS.map((id) => [id, new FakeElement(id, focus)]));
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
    fetch: (
      url: string,
      options: { method: string; headers: Record<string, string>; body: string },
    ) =>
      new Promise((resolve, reject) => {
        page.requests.push({
          url,
          method: options.method,
          headers: { ...options.headers },
          body: JSON.parse(options.body),
          text: options.body,
          settingNames: Object.keys(options),
          answer: (status) => resolve({ status }),
          refuse: () => reject(new Error('Failed to fetch')),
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

// The bar put at a share of the clip, as a drag or a key on a slider reports it.
function sendSeek(card: FakeElement | undefined, share: number): void {
  const bar = findChild(card, 'progress');
  expect(bar?.listeners.get('input')).toHaveLength(1);
  if (bar !== undefined) {
    bar.value = share;
  }
  bar?.sendEvent('input');
}

function sendPress(card: FakeElement | undefined): void {
  const button = findChild(card, 'cover');
  expect(button?.tagName).toBe('button');
  expect(button?.listeners.get('click')).toHaveLength(1);
  button?.listeners.get('click')?.[0]?.({});
}

// The list of the swap tests: a song with a clip, one with none and the one that is swapped, and
// as many honorable mentions, the second with no clip.
const CREDIT = 'Beyoncé · I Am... Sasha Fierce';
const TICKET = 'ticket-of-this-server';
const SWAP_LIST = {
  name: 'Swaps',
  songs: [
    makeSwapSong('One', '11'),
    makeSong('Two', { id: '12', previewUrl: null }),
    makeSwapSong('These days', '13'),
  ],
  mentions: [
    makeSwapSong('Lua', '21'),
    makeSong('Mute', { id: '22', previewUrl: null }),
    makeSwapSong('Nude', '23'),
  ],
};

function buildClipUrl(id: string): string {
  return `https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview1/v4/${id}.m4a`;
}

// A song with a clip of its own, so a test can tell whose clip plays.
function makeSwapSong(title: string, id: string) {
  return makeSong(title, { id, previewUrl: buildClipUrl(id) });
}

// What the server sends its pages after a swap of that list.
function buildSwappedList(
  list: unknown,
  swap: { songPosition: number; mentionPosition: number },
  revision: number,
) {
  const arrangement = replaceSong(buildArrangement(readPreview(JSON.stringify(list))), swap);
  if (arrangement === null) {
    throw new Error('The swap is not one of the list’s.');
  }
  return buildPageList(arrangement, revision);
}

function readPageFile(name: string): Promise<string> {
  return readFile(new URL(name, import.meta.url), 'utf8');
}

// A page that was given its ticket and the list of the swap tests, as revision 4.
async function openSwapPage(settings: Partial<ClipSettings> = {}): Promise<Page> {
  const page = await openPage(settings);
  page.sendTicket(TICKET);
  page.sendList(SWAP_LIST, 4);
  return page;
}

function sendClick(element: FakeElement | undefined): void {
  expect(element?.listeners.get('click')).toHaveLength(1);
  element?.listeners.get('click')?.[0]?.({});
}

// Presses Swap on the card at a place, counted from 1.
function openSwapDialog(page: Page, position: number): void {
  const button = findChild(page.getCards()[position - 1], 'swap');
  // As a browser has it: the keyboard is on the button that was pressed.
  button?.focus();
  sendClick(button);
}

function isDialogOpen(page: Page): boolean {
  return page.getElement('swap').open === true;
}

function getRows(page: Page): FakeElement[] {
  return [...page.getElement('swap-mentions').children];
}

// The song at the top of the dialog: the one going out, or the one coming in.
function getTile(page: Page, id: 'swap-out' | 'swap-in'): FakeElement | undefined {
  return page.getElement(id).children[0];
}

function sendChoice(row: FakeElement | undefined): void {
  sendClick(findChild(row, 'choose'));
}

function sendConfirm(page: Page): void {
  sendClick(page.getElement('swap-confirm'));
}

// Closes the dialog by one of its two buttons, or as the Esc key does: the browser closes it
// and says so.
function sendClosing(page: Page, way: string): void {
  if (way !== 'Esc') {
    sendClick(page.getElement(way));
    return;
  }
  const dialog = page.getElement('swap');
  dialog.open = false;
  dialog.sendEvent('close');
}

// Answers a swap with a status, or with none at all when the status is 0.
function sendAnswer(request: SentRequest | undefined, status: number): void {
  if (status === 0) {
    request?.refuse();
    return;
  }
  request?.answer(status);
}

function readTexts(element: FakeElement): string[] {
  const textsElement = findChild(element, 'about') ?? findChild(element, 'choose');
  if (textsElement === undefined) {
    return [element.textContent];
  }
  return textsElement.children.map((child) => child.textContent);
}

// A song of the dialog: a tile at the top, or a mention's row.
function readSwapSong(element: FakeElement | undefined) {
  const cover = findChild(element, 'cover');
  const isButton = cover?.tagName === 'button';
  return {
    className: element?.className,
    texts: element === undefined ? [] : readTexts(element),
    play: isButton ? (cover.attributes.get('aria-label') ?? '') : null,
    pressed: findChild(element, 'choose')?.attributes.get('aria-pressed') ?? null,
  };
}

function readSwapDialog(page: Page) {
  const slot = page.getElement('swap-in');
  return {
    isOpen: isDialogOpen(page),
    title: page.getElement('swap-title').textContent,
    outLabel: page.getElement('swap-out-label').textContent,
    out: page.getElement('swap-out').children.map(readSwapSong),
    slot: { className: slot.className, texts: slot.children.flatMap(readTexts) },
    rows: getRows(page).map(readSwapSong),
    problem: page.getElement('swap-problem').textContent,
    confirm: page.getElement('swap-confirm').textContent,
  };
}

// What is next to a card's song, by tag: the progress and the time of a clip (a span), a link
// and a Swap button.
function readListen(card: FakeElement | undefined): string[] {
  return (findChild(card, 'listen')?.children ?? []).map((child) => child.tagName);
}
