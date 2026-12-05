// The preview page's script: draws one card a song from the lists its own server sends, and
// plays Apple's clip of a song when its button is pressed. A new list changes the page in place:
// a card whose song stayed is kept as it is, with its clip playing on or paused where it was.
// The page sends nothing: it only listens to the stream of lists on its own origin.
//
// Every text is written as text, never as markup, and the clips are not in the page's tree, so
// moving a card never touches one.

const RETRY_MILLISECONDS = 2000;
// A song's page is a link only on Apple Music's own site: the server checks this too.
const SONG_PAGE_START = 'https://music.apple.com/';
const LIVE_NOTE = '';
const AWAY_NOTE =
  'This is the last list the page was sent. It follows the conversation again with the next change made there.';
const UNPLAYABLE_NOTE =
  'This browser could not play the clip. If no clip plays here, open this page in Safari.';
const FAILED_NOTE = 'The clip did not load. Press play to try again.';
// What a media error's code says when the browser cannot decode the clip or take its address.
const UNPLAYABLE_CODES = [3, 4];

const nameElement = document.getElementById('name');
const summaryElement = document.getElementById('summary');
const connectionElement = document.getElementById('connection');
const listElement = document.getElementById('songs');

// The cards on the page, by their song's key.
const cards = new Map();

connectStream();

function connectStream() {
  const stream = new EventSource('/events');
  stream.addEventListener('open', () => {
    showConnection(true);
  });
  stream.addEventListener('list', (event) => {
    showList(JSON.parse(event.data));
  });
  stream.addEventListener('error', () => {
    // The browser's own retry gives up after some failures; this one goes on, so a server that
    // was started again finds the page.
    stream.close();
    showConnection(false);
    setTimeout(connectStream, RETRY_MILLISECONDS);
  });
}

function showConnection(isLive) {
  connectionElement.textContent = isLive ? LIVE_NOTE : AWAY_NOTE;
  connectionElement.className = isLive ? 'connection' : 'connection is-away';
}

// Makes the page show a list: cards whose song left are taken out and their clips stopped, new
// songs get a card, and every card is put at its place. A card whose song is unchanged is not
// touched beyond its number.
function showList(list) {
  document.title = `${list.name} · Mezcla preview`;
  nameElement.textContent = list.name;
  summaryElement.textContent = list.summary;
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
}

// The card of a song: the one on the page when it shows the same thing, a new one otherwise.
function takeCard(song) {
  const content = JSON.stringify(song);
  const shownCard = cards.get(song.key);
  const isShown = shownCard !== undefined && shownCard.content === content;
  if (isShown) {
    return shownCard;
  }
  if (shownCard !== undefined) {
    removeCard(shownCard);
  }
  const card = buildCard(song, content);
  cards.set(song.key, card);
  return card;
}

function removeCard(card) {
  stopClip(card);
  card.element.remove();
  cards.delete(card.key);
}

function buildCard(song, content) {
  const card = {
    key: song.key,
    content,
    title: song.title,
    clipUrl: song.clipUrl,
    clip: null,
    element: buildElement('li', song.isMissing ? 'song is-missing' : 'song', ''),
    positionElement: buildElement('span', 'position', ''),
    coverElement: buildElement(song.clipUrl === null ? 'div' : 'button', 'cover', ''),
    signElement: buildElement('span', 'sign', '▶'),
    statusElement: buildElement('p', 'status', findStatus(song)),
    progressElement: buildElement('progress', '', ''),
    timeElement: buildElement('span', 'time', ''),
  };
  if (song.coverUrl !== null) {
    const image = buildElement('img', '', '');
    image.alt = '';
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
  card.statusElement.setAttribute('role', 'status');
  aboutElement.append(card.statusElement);
  const listen = buildElement('div', 'listen', '');
  if (song.clipUrl !== null) {
    addPlayer(card, listen);
  }
  const hasSongPage = song.songUrl !== null && song.songUrl.startsWith(SONG_PAGE_START);
  if (hasSongPage) {
    listen.append(buildSongLink(song));
  }
  card.element.append(card.positionElement, card.coverElement, aboutElement, listen);
  return card;
}

// What a card says in place of a player.
function findStatus(song) {
  if (song.isMissing) {
    return 'No match in Apple Music';
  }
  return song.clipUrl === null ? 'No clip for this song' : '';
}

// The cover becomes the play button, with its progress and its time next to the song.
function addPlayer(card, listen) {
  card.coverElement.type = 'button';
  card.signElement.setAttribute('aria-hidden', 'true');
  card.coverElement.append(card.signElement);
  card.coverElement.addEventListener('click', () => {
    handleClipPress(card);
  });
  card.progressElement.max = 1;
  card.progressElement.value = 0;
  card.progressElement.setAttribute('aria-label', `How far the clip of ${card.title} has played`);
  listen.append(card.progressElement, card.timeElement);
  showPlaying(card, false);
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
  for (const other of cards.values()) {
    const isOtherPlaying = other !== card && other.clip !== null && !other.clip.paused;
    if (isOtherPlaying) {
      other.clip.pause();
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
  const isUnplayable =
    problem !== null &&
    (problem.name === 'NotSupportedError' || UNPLAYABLE_CODES.includes(problem.code));
  stopClip(card);
  showPlaying(card, false);
  showProblem(card, isUnplayable ? UNPLAYABLE_NOTE : FAILED_NOTE);
}

function showProblem(card, note) {
  card.statusElement.textContent = note;
  card.statusElement.className = note === '' ? 'status' : 'status is-problem';
}

function showPlaying(card, isPlaying) {
  const action = isPlaying ? 'Pause' : 'Play';
  card.signElement.textContent = isPlaying ? '❚❚' : '▶';
  card.coverElement.setAttribute('aria-label', `${action} the clip of ${card.title}`);
  card.coverElement.setAttribute('aria-pressed', String(isPlaying));
  card.element.className = isPlaying ? 'song is-playing' : 'song';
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
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
