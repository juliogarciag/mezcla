// The preview page's script: draws one card a song from the lists its own server sends, and
// plays Apple's clip of a song when its button is pressed. A new list changes the page in place:
// a card whose song stayed keeps its clip, playing on or paused where it was, whatever else on
// the card changed. The page sends nothing: it only listens to the stream of lists on its own
// origin.
//
// Every text is written as text, never as markup, and the clips are not in the page's tree, so
// moving or redrawing a card never touches one.

const RETRY_MILLISECONDS = 2000;
// A song's page is a link only on Apple Music's own site: the server checks this too.
const SONG_PAGE_START = 'https://music.apple.com/';
const AWAY_NOTE =
  'This is the last list the page was sent. It follows the conversation again with the next change made there.';
// What Apple's clips are: AAC in an MPEG-4 file.
const CLIP_TYPE = 'audio/mp4; codecs="mp4a.40.2"';
const UNPLAYABLE_NOTE =
  'This browser cannot play Apple’s clips. Open this page in Safari to listen.';
const FAILED_NOTE =
  'The clip did not load: the connection dropped, or its address no longer works. Press play to try again.';
// The code of a media error for a clip that loaded and could not be decoded.
const DECODE_ERROR_CODE = 3;
// Drawn as text, never as an emoji.
const PLAY_SIGN = '▶\uFE0E';
const PAUSE_SIGN = '❚❚';

const nameElement = document.getElementById('name');
const summaryElement = document.getElementById('summary');
const connectionElement = document.getElementById('connection');
const listElement = document.getElementById('songs');

// The cards on the page, by their song's key.
const cards = new Map();
// The stream of lists, and the wait for the next try while there is none.
let stream = null;
let retryTimer = null;
let isAway = false;

connectStream();
// A page in the background has its waits stretched by the browser: coming back to it tries at
// once.
document.addEventListener('visibilitychange', handleReturn);
window.addEventListener('focus', handleReturn);
window.addEventListener('online', handleReturn);

function connectStream() {
  clearTimeout(retryTimer);
  retryTimer = null;
  const newStream = new EventSource('/events');
  stream = newStream;
  newStream.addEventListener('open', () => {
    showConnection(true);
  });
  newStream.addEventListener('list', (event) => {
    showList(JSON.parse(event.data));
  });
  newStream.addEventListener('error', () => {
    const isCurrent = stream === newStream;
    if (!isCurrent) {
      return;
    }
    // The browser's own retry gives up after some failures; this one goes on, so a server that
    // was started again finds the page.
    newStream.close();
    stream = null;
    showConnection(false);
    retryTimer = setTimeout(connectStream, RETRY_MILLISECONDS);
  });
}

function handleReturn() {
  const isWaiting = retryTimer !== null;
  if (isWaiting) {
    connectStream();
  }
}

// Written only when it changes: a line that is read aloud is not read again every two seconds.
function showConnection(isLive) {
  const isSameState = isAway !== isLive;
  if (isSameState) {
    return;
  }
  isAway = !isLive;
  connectionElement.textContent = isLive ? '' : AWAY_NOTE;
  connectionElement.className = isLive ? 'connection' : 'connection is-away';
}

// Makes the page show a list: cards whose song left are taken out and their clips stopped, new
// songs get a card, and every card is put at its place. A card whose song is unchanged is not
// touched beyond its number, and one whose song stayed with the same clip is drawn again around
// it.
function showList(list) {
  document.title = `${list.name} · Mezcla preview`;
  nameElement.textContent = list.name;
  summaryElement.textContent = list.summary;
  const focusedCard = findFocusedCard();
  const keptKeys = new Set(list.songs.map((song) => song.key));
  for (const card of [...cards.values()]) {
    if (!keptKeys.has(card.key)) {
      removeCard(card);
    }
  }
  list.songs.forEach((song, index) => {
    const card = takeCard(song);
    card.positionElement.textContent = String(index + 1);
    const elementInPlace = listElement.children[index] ?? null;
    if (elementInPlace !== card.element) {
      listElement.insertBefore(card.element, elementInPlace);
    }
  });
  keepFocus(focusedCard);
}

// The card the keyboard is on, when it is on one.
function findFocusedCard() {
  const focusedElement = document.activeElement;
  for (const card of cards.values()) {
    if (card.element.contains(focusedElement)) {
      return card;
    }
  }
  return null;
}

// Moving or redrawing a card takes the keyboard off it: it is put back on the card's button,
// or on its link when it has no clip to play.
function keepFocus(card) {
  const isShown = card !== null && cards.get(card.key) === card;
  const isLost = isShown && !card.element.contains(document.activeElement);
  if (!isLost) {
    return;
  }
  const focusElement = card.clipUrl === null ? card.linkElement : card.coverElement;
  if (focusElement !== null) {
    focusElement.focus();
  }
}

// The card of a song: the one on the page when it shows the same thing, the same one drawn
// again when only what it says changed, and a new one otherwise.
function takeCard(song) {
  const content = JSON.stringify(song);
  const shownCard = cards.get(song.key);
  if (shownCard === undefined) {
    return addCard(song, content);
  }
  if (shownCard.content === content) {
    return shownCard;
  }
  const hasSameClip = shownCard.clipUrl === song.clipUrl;
  if (hasSameClip) {
    writeCard(shownCard, song, content);
    return shownCard;
  }
  removeCard(shownCard);
  return addCard(song, content);
}

function addCard(song, content) {
  const card = { key: song.key, clip: null, element: document.createElement('li') };
  writeCard(card, song, content);
  cards.set(song.key, card);
  return card;
}

function removeCard(card) {
  stopClip(card);
  card.element.remove();
  cards.delete(card.key);
}

// Fills a card's element with what a song says. The card's clip, when it has one, is not
// touched: what it is doing is shown again on the new button and bar.
function writeCard(card, song, content) {
  card.content = content;
  card.title = song.title;
  card.clipUrl = song.clipUrl;
  card.isMissing = song.isMissing;
  card.positionElement = buildElement('span', 'position', '');
  card.coverElement = buildElement(song.clipUrl === null ? 'div' : 'button', 'cover', '');
  card.signElement = buildElement('span', 'sign', PLAY_SIGN);
  // What a card said of a clip that did not play is still true of it when the card is redrawn.
  const problem = card.problemElement === undefined ? '' : card.problemElement.textContent;
  card.problemElement = buildElement('p', 'problem', problem);
  card.linkElement = null;
  card.progressElement = buildElement('progress', '', '');
  card.timeElement = buildElement('span', 'time', '');
  if (song.coverUrl !== null) {
    const image = buildElement('img', '', '');
    image.alt = '';
    // A long list asks Apple only for the covers that are in view.
    image.loading = 'lazy';
    image.decoding = 'async';
    image.src = song.coverUrl;
    card.coverElement.append(image);
  }
  const aboutElement = buildElement('div', 'about', '');
  aboutElement.append(
    buildElement('p', 'title', song.title),
    buildElement('p', 'credit', song.credit),
  );
  if (song.asked !== null) {
    aboutElement.append(buildElement('p', 'asked', song.asked));
  }
  const status = findStatus(song);
  if (status !== '') {
    aboutElement.append(buildElement('p', 'status', status));
  }
  const listenElement = buildElement('div', 'listen', '');
  if (song.clipUrl !== null) {
    // Read aloud when it changes: it only ever says that a clip did not play.
    card.problemElement.setAttribute('role', 'status');
    aboutElement.append(card.problemElement);
    addPlayer(card, listenElement);
  }
  const hasSongPage = song.songUrl !== null && song.songUrl.startsWith(SONG_PAGE_START);
  if (hasSongPage) {
    card.linkElement = buildSongLink(song);
    listenElement.append(card.linkElement);
  }
  card.element.replaceChildren(
    card.positionElement,
    card.coverElement,
    aboutElement,
    listenElement,
  );
  const isPlaying = card.clip !== null && !card.clip.paused;
  showPlaying(card, isPlaying);
  if (card.clip !== null) {
    showProgress(card, card.clip);
  }
}

// What a card says in place of a player.
function findStatus(song) {
  if (song.isMissing) {
    return 'No match in Apple Music';
  }
  return song.clipUrl === null ? 'No clip for this song' : '';
}

// The cover becomes the play button, with its progress and its time next to the song.
function addPlayer(card, listenElement) {
  card.coverElement.type = 'button';
  card.signElement.setAttribute('aria-hidden', 'true');
  card.coverElement.append(card.signElement);
  card.coverElement.addEventListener('click', () => {
    handleClipPress(card);
  });
  card.progressElement.max = 1;
  card.progressElement.value = 0;
  card.progressElement.setAttribute('aria-label', `How far the clip of ${card.title} has played`);
  listenElement.append(card.progressElement, card.timeElement);
}

function buildSongLink(song) {
  const link = buildElement('a', '', 'Apple Music');
  link.href = song.songUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.setAttribute('aria-label', `${song.title} in Apple Music`);
  return link;
}

function buildElement(tagName, className, text) {
  const element = document.createElement(tagName);
  element.className = className;
  element.textContent = text;
  return element;
}

// Plays a card's clip, from where it stopped, and pauses whichever other one was playing; or
// pauses it when it is the one playing.
function handleClipPress(card) {
  const clip = takeClip(card);
  if (!clip.paused) {
    clip.pause();
    return;
  }
  for (const otherCard of cards.values()) {
    const isOtherPlaying = otherCard !== card && otherCard.clip !== null && !otherCard.clip.paused;
    if (isOtherPlaying) {
      otherCard.clip.pause();
    }
  }
  showProblem(card, '');
  clip.play().catch((problem) => {
    handleClipProblem(card, clip, problem);
  });
}

// A card's clip, made at the first press: a list of 300 songs loads no clip nobody asked for.
function takeClip(card) {
  if (card.clip !== null) {
    return card.clip;
  }
  const clip = new Audio();
  clip.preload = 'none';
  clip.src = card.clipUrl;
  clip.addEventListener('play', () => {
    showPlaying(card, true);
  });
  clip.addEventListener('pause', () => {
    showPlaying(card, false);
  });
  clip.addEventListener('timeupdate', () => {
    showProgress(card, clip);
  });
  clip.addEventListener('ended', () => {
    clip.currentTime = 0;
    showPlaying(card, false);
    showProgress(card, clip);
  });
  clip.addEventListener('error', () => {
    handleClipProblem(card, clip, clip.error);
  });
  card.clip = clip;
  return clip;
}

function stopClip(card) {
  const clip = card.clip;
  if (clip === null) {
    return;
  }
  card.clip = null;
  clip.pause();
  // Lets go of what was loaded, with no address left to load again.
  clip.removeAttribute('src');
  clip.load();
}

// Says on the card that its clip did not play. The clip is let go of, so the next press starts
// over with a new one.
function handleClipProblem(card, clip, problem) {
  const isCurrent = card.clip === clip;
  // A pause before the clip started ends the play that was asked for: that is not a failure.
  const isInterrupted = problem !== null && problem.name === 'AbortError';
  const isFailure = isCurrent && !isInterrupted;
  if (!isFailure) {
    return;
  }
  // A browser gives one and the same error for a clip it cannot decode and for an address that
  // did not answer. So the browser is asked what it can play: only when it says it cannot play
  // this kind, or when a clip that did load would not decode, is the browser named as the cause.
  const canDecode = clip.canPlayType(CLIP_TYPE) !== '';
  const isUndecoded = problem !== null && problem.code === DECODE_ERROR_CODE;
  const isUnplayable = !canDecode || isUndecoded;
  stopClip(card);
  showPlaying(card, false);
  showProblem(card, isUnplayable ? UNPLAYABLE_NOTE : FAILED_NOTE);
}

function showProblem(card, note) {
  card.problemElement.textContent = note;
}

// The label says what a press does, so it changes with the clip and nothing else marks the state.
function showPlaying(card, isPlaying) {
  const action = isPlaying ? 'Pause' : 'Play';
  card.signElement.textContent = isPlaying ? PAUSE_SIGN : PLAY_SIGN;
  if (card.clipUrl !== null) {
    card.coverElement.setAttribute('aria-label', `${action} the clip of ${card.title}`);
  }
  card.element.className = buildCardClass(card, isPlaying);
}

function buildCardClass(card, isPlaying) {
  if (card.isMissing) {
    return 'song is-missing';
  }
  return isPlaying ? 'song is-playing' : 'song';
}

function showProgress(card, clip) {
  const hasLength = Number.isFinite(clip.duration) && clip.duration > 0;
  card.progressElement.value = hasLength ? clip.currentTime / clip.duration : 0;
  card.timeElement.textContent = hasLength
    ? `${buildTime(clip.currentTime)} / ${buildTime(clip.duration)}`
    : buildTime(clip.currentTime);
}

// Seconds as the minutes and seconds a player shows: 0:07.
function buildTime(seconds) {
  const wholeSeconds = Math.floor(seconds);
  return `${Math.floor(wholeSeconds / 60)}:${String(wholeSeconds % 60).padStart(2, '0')}`;
}
