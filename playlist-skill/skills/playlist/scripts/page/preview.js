// The preview page's script: draws one card a song from the lists its own server sends, and
// plays Apple's clip of a song when its button is pressed. A new list changes the page in place:
// a card whose song stayed keeps its clip, playing on or paused where it was, whatever else on
// the card changed.
//
// When the list comes with honorable mentions, each card has a Swap button. It opens a dialog
// that pins the song going out, lists the mentions with their clips, and on a confirm that names
// both songs sends the page's one message: a swap, as three numbers (the revision of the list it
// shows, the song's position, the mention's position), to its own origin, with the ticket the
// stream gave it. No song, text or address is ever sent. The list that comes back on the stream
// is what the page then shows.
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
const TICKET_HEADER = 'X-Mezcla-Preview-Ticket';
const EMPTY_SLOT_NOTE = 'Choose an honorable mention below.';
const NO_CHOICE_NOTE = 'Choose a mention first.';
const CHANGED_LIST_NOTE = 'The list changed. These are its songs now.';
const STALE_SWAP_NOTE =
  'The list changed before the swap got there, so nothing was swapped. Look again, then confirm.';
const LOST_SWAP_NOTE =
  'The swap did not reach this page’s server, so nothing was swapped. Say in the conversation which song to swap.';

const nameElement = document.getElementById('name');
const summaryElement = document.getElementById('summary');
const connectionElement = document.getElementById('connection');
const listElement = document.getElementById('songs');
const dialogElement = document.getElementById('swap');
const swapTitleElement = document.getElementById('swap-title');
const swapOutLabelElement = document.getElementById('swap-out-label');
const swapOutElement = document.getElementById('swap-out');
const swapInElement = document.getElementById('swap-in');
const swapMentionsElement = document.getElementById('swap-mentions');
const swapProblemElement = document.getElementById('swap-problem');
const swapConfirmElement = document.getElementById('swap-confirm');

// The cards on the page, by their song's key.
const cards = new Map();
// The stream of lists, and the wait for the next try while there is none.
let stream = null;
let retryTimer = null;
let isAway = false;
// The list the page shows, and what a swap has to carry to be taken: both come on the stream.
let shownList = null;
let ticket = '';
// The dialog: which place of the playlist it replaces, in which list, the mention that is chosen,
// and the songs it shows, each with a clip of its own. `sending` is the swap that is on its way,
// `isRefusalShown` whether the dialog says a swap was refused for a list it has not been drawn
// from yet, and `returnIndex` the place whose card gets the keyboard once the list of a swap that
// was made, the one after `returnRevision`, is drawn.
const swap = {
  index: -1,
  songKey: '',
  revision: -1,
  ticket: '',
  chosenKey: null,
  outPlayer: null,
  inPlayer: null,
  rows: [],
  sending: null,
  isRefusalShown: false,
  returnIndex: null,
  returnRevision: -1,
};

connectStream();
dialogElement.addEventListener('close', clearSwapDialog);
swapConfirmElement.addEventListener('click', handleConfirmPress);
document.getElementById('swap-cancel').addEventListener('click', stopSwapDialog);
document.getElementById('swap-close').addEventListener('click', stopSwapDialog);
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
  newStream.addEventListener('ticket', (event) => {
    ticket = JSON.parse(event.data);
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
  shownList = list;
  const canSwap = list.mentions.length > 0;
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
    const card = takeCard(song, canSwap);
    card.index = index;
    card.positionElement.textContent = String(index + 1);
    const elementInPlace = listElement.children[index] ?? null;
    if (elementInPlace !== card.element) {
      listElement.insertBefore(card.element, elementInPlace);
    }
  });
  keepFocus(focusedCard);
  keepSwapDialog(list);
  giveSwapFocus();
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
function takeCard(song, canSwap) {
  const content = JSON.stringify([song, canSwap]);
  const shownCard = cards.get(song.key);
  if (shownCard === undefined) {
    return addCard(song, canSwap);
  }
  if (shownCard.content === content) {
    return shownCard;
  }
  const hasSameClip = shownCard.clipUrl === song.clipUrl;
  if (hasSameClip) {
    writeCard(shownCard, song, canSwap);
    return shownCard;
  }
  removeCard(shownCard);
  return addCard(song, canSwap);
}

function addCard(song, canSwap) {
  const card = { key: song.key, clip: null, element: document.createElement('li') };
  writeCard(card, song, canSwap);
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
function writeCard(card, song, canSwap) {
  card.content = JSON.stringify([song, canSwap]);
  card.title = song.title;
  card.clipUrl = song.clipUrl;
  card.className = song.isMissing ? 'song is-missing' : 'song';
  card.positionElement = buildElement('span', 'position', '');
  card.coverElement = buildCover(song);
  card.signElement = buildElement('span', 'sign', PLAY_SIGN);
  // What a card said of a clip that did not play is still true of it when the card is redrawn.
  const problem = card.problemElement === undefined ? '' : card.problemElement.textContent;
  card.problemElement = buildElement('p', 'problem', problem);
  card.linkElement = null;
  card.progressElement = buildElement('input', 'progress', '');
  card.timeElement = buildElement('span', 'time', '');
  card.swapElement = null;
  const aboutElement = buildElement('div', 'about', '');
  aboutElement.append(
    buildElement('p', 'title', song.title),
    buildElement('p', 'credit', song.credit),
  );
  if (song.asked !== null) {
    aboutElement.append(buildElement('p', 'asked', song.asked));
  }
  if (song.swapNote !== null) {
    aboutElement.append(buildElement('p', 'swap-note', song.swapNote));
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
  if (canSwap) {
    card.swapElement = buildSwapButton(card);
    listenElement.append(card.swapElement);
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

// A song's cover: the play button of a song that has a clip.
function buildCover(song) {
  const coverElement = buildElement(song.clipUrl === null ? 'div' : 'button', 'cover', '');
  if (song.coverUrl !== null) {
    const image = buildElement('img', '', '');
    image.alt = '';
    // A long list asks Apple only for the covers that are in view.
    image.loading = 'lazy';
    image.decoding = 'async';
    image.src = song.coverUrl;
    coverElement.append(image);
  }
  return coverElement;
}

// The button that opens the dialog to replace a card's song. The place it replaces is the one
// the card is at when it is pressed.
function buildSwapButton(card) {
  const button = buildElement('button', 'swap', 'Swap');
  button.type = 'button';
  button.setAttribute('aria-label', `Swap ${card.title} for an honorable mention`);
  button.addEventListener('click', () => {
    openSwapDialog(card);
  });
  return button;
}

// What a card says in place of a player.
function findStatus(song) {
  if (song.isMissing) {
    return 'No match in Apple Music';
  }
  return song.clipUrl === null ? 'No clip for this song' : '';
}

// The cover becomes the play button, with its bar and its time next to the song. The bar is a
// slider, so a drag, a press or an arrow key on it moves the clip.
function addPlayer(card, listenElement) {
  card.coverElement.type = 'button';
  card.signElement.setAttribute('aria-hidden', 'true');
  card.coverElement.append(card.signElement);
  card.coverElement.addEventListener('click', () => {
    handleClipPress(card);
  });
  card.progressElement.type = 'range';
  card.progressElement.min = 0;
  card.progressElement.max = 1;
  card.progressElement.step = 'any';
  card.progressElement.value = 0;
  // Nothing to move in until the clip was started and its length is known.
  card.progressElement.disabled = true;
  card.progressElement.setAttribute('aria-label', `Position in the clip of ${card.title}`);
  card.progressElement.addEventListener('input', () => {
    handleSeek(card);
  });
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

// Everything on the page that plays a clip: the cards, and the songs of the dialog while it is
// open. One of them plays at a time.
function getPlayers() {
  const swapPlayers = [swap.outPlayer, swap.inPlayer, ...swap.rows];
  return [...cards.values(), ...swapPlayers.filter((player) => player !== null)];
}

// Plays a card's clip, from where it stopped, and pauses whichever other one was playing; or
// pauses it when it is the one playing. A song of the dialog is played the same way.
function handleClipPress(card) {
  const clip = takeClip(card);
  if (!clip.paused) {
    clip.pause();
    return;
  }
  for (const otherCard of getPlayers()) {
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

// Moves a card's clip to where its bar was put, playing or paused.
function handleSeek(card) {
  const clip = card.clip;
  const canSeek = clip !== null && hasLength(clip);
  if (!canSeek) {
    return;
  }
  clip.currentTime = Number(card.progressElement.value) * clip.duration;
  showProgress(card, clip);
}

function stopClip(card) {
  const clip = card.clip;
  if (clip === null) {
    return;
  }
  card.clip = null;
  card.progressElement.value = 0;
  card.progressElement.disabled = true;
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
  card.element.className = isPlaying ? `${card.className} is-playing` : card.className;
}

function showProgress(card, clip) {
  const isSeekable = hasLength(clip);
  card.progressElement.value = isSeekable ? clip.currentTime / clip.duration : 0;
  card.progressElement.disabled = !isSeekable;
  card.timeElement.textContent = isSeekable
    ? `${buildTime(clip.currentTime)} / ${buildTime(clip.duration)}`
    : buildTime(clip.currentTime);
  // A slider is read as a share of its length otherwise.
  card.progressElement.setAttribute('aria-valuetext', card.timeElement.textContent);
}

// Whether a clip's length is known, which it is not before it starts to load.
function hasLength(clip) {
  return Number.isFinite(clip.duration) && clip.duration > 0;
}

// Seconds as the minutes and seconds a player shows: 0:07.
function buildTime(seconds) {
  const wholeSeconds = Math.floor(seconds);
  return `${Math.floor(wholeSeconds / 60)}:${String(wholeSeconds % 60).padStart(2, '0')}`;
}

// Opens the dialog that replaces a card's song with an honorable mention. Nothing is chosen yet.
function openSwapDialog(card) {
  swap.index = card.index;
  swap.songKey = card.key;
  swap.chosenKey = null;
  swap.sending = null;
  swap.isRefusalShown = false;
  showSwapProblem('');
  writeSwapDialog(shownList);
  dialogElement.showModal();
}

// Draws the dialog from a list: the song going out, the mentions, and the song coming in. The
// clips the dialog had are stopped: its songs are drawn anew.
function writeSwapDialog(list) {
  stopSwapClips();
  swap.revision = list.revision;
  swap.ticket = ticket;
  const place = swap.index + 1;
  swapTitleElement.textContent = `Replace song ${place}`;
  swapOutLabelElement.textContent = `Going out · song ${place}`;
  swap.outPlayer = buildSwapPlayer(list.songs[swap.index], false);
  swapOutElement.replaceChildren(swap.outPlayer.element);
  swap.rows = list.mentions.map((mention) => buildSwapPlayer(mention, true));
  swapMentionsElement.replaceChildren(...swap.rows.map((row) => row.element));
  showChoice();
}

// A song of the dialog with a clip of its own: one of the two at the top, or a mention's row,
// whose texts are the button that chooses it. The cover plays and never chooses.
function buildSwapPlayer(song, isChoice) {
  const player = {
    key: song.key,
    clip: null,
    clipUrl: song.clipUrl,
    title: song.title,
    className: isChoice ? 'mention' : 'tile',
    element: document.createElement(isChoice ? 'li' : 'div'),
    coverElement: buildCover(song),
    signElement: buildElement('span', 'sign', PLAY_SIGN),
    progressElement: buildElement('input', 'progress', ''),
    timeElement: buildElement('span', 'time', ''),
    problemElement: buildElement('p', 'problem', ''),
    chooseElement: null,
  };
  const aboutElement = buildElement(isChoice ? 'button' : 'div', isChoice ? 'choose' : 'about', '');
  aboutElement.append(
    buildElement('span', 'title', song.title),
    buildElement('span', 'credit', song.credit),
  );
  const notes = [
    ['asked', song.asked],
    ['swap-note', song.swapNote],
    ['status', findStatus(song)],
  ];
  for (const [className, note] of notes) {
    const hasNote = note !== null && note !== '';
    if (hasNote) {
      aboutElement.append(buildElement('span', className, note));
    }
  }
  if (isChoice) {
    player.chooseElement = aboutElement;
    aboutElement.type = 'button';
    aboutElement.addEventListener('click', () => {
      handleChoicePress(player);
    });
  }
  const listenElement = buildElement('div', 'listen', '');
  if (song.clipUrl !== null) {
    player.problemElement.setAttribute('role', 'status');
    addPlayer(player, listenElement);
  }
  player.element.append(player.coverElement, aboutElement, listenElement, player.problemElement);
  showPlaying(player, false);
  return player;
}

// Choosing a mention fills the slot of the song coming in and nothing else: no clip starts or
// stops for it, and nothing is sent.
function handleChoicePress(row) {
  // Choosing the one that is chosen changes nothing: its clip in the slot plays on.
  const isChosen = row.key === swap.chosenKey;
  if (isChosen) {
    return;
  }
  swap.chosenKey = row.key;
  showSwapProblem('');
  showChoice();
}

// Shows which mention is chosen: its row marked, the song in the slot, and both songs named on
// the button that confirms. With none chosen the slot is empty and says so.
function showChoice() {
  if (swap.inPlayer !== null) {
    stopClip(swap.inPlayer);
  }
  const list = shownList;
  const chosenMention = list.mentions.find((mention) => mention.key === swap.chosenKey) ?? null;
  for (const row of swap.rows) {
    const isChosen = row.key === swap.chosenKey;
    row.className = isChosen ? 'mention is-chosen' : 'mention';
    row.chooseElement.setAttribute('aria-pressed', String(isChosen));
    const isPlaying = row.clip !== null && !row.clip.paused;
    showPlaying(row, isPlaying);
  }
  if (chosenMention === null) {
    swap.inPlayer = null;
    swapInElement.className = 'slot is-empty';
    swapInElement.replaceChildren(buildElement('p', 'empty', EMPTY_SLOT_NOTE));
    swapConfirmElement.textContent = 'Swap';
    return;
  }
  swap.inPlayer = buildSwapPlayer(chosenMention, false);
  swapInElement.className = 'slot';
  swapInElement.replaceChildren(swap.inPlayer.element);
  swapConfirmElement.textContent = `Swap ${swap.outPlayer.title} for ${chosenMention.title}`;
}

// Confirming sends the swap. With no mention chosen it says to choose one, and sends nothing.
function handleConfirmPress() {
  const isSending = swap.sending !== null;
  if (isSending) {
    return;
  }
  const mentionIndex = shownList.mentions.findIndex((mention) => mention.key === swap.chosenKey);
  if (mentionIndex === -1) {
    showSwapProblem(NO_CHOICE_NOTE);
    return;
  }
  sendSwap(mentionIndex);
}

// Sends the page's one message: which place of the playlist takes which mention, in the list
// the dialog shows. Three numbers: every song is the server's own, by its position.
async function sendSwap(mentionIndex) {
  const sending = { index: swap.index, revision: swap.revision, hasNewList: false };
  swap.sending = sending;
  const status = await requestSwap({
    revision: swap.revision,
    songPosition: swap.index + 1,
    mentionPosition: mentionIndex + 1,
  });
  // Only a swap that was made moves the keyboard to its card, once its list is drawn.
  if (status === 204) {
    swap.returnIndex = sending.index;
    swap.returnRevision = sending.revision;
  }
  // A dialog that was closed, or opened again, while the swap was on its way is not this one's:
  // nothing is said in it, and it is not closed for it.
  const isCurrent = swap.sending === sending;
  if (!isCurrent) {
    giveSwapFocus();
    return;
  }
  swap.sending = null;
  if (status === 204) {
    stopSwapDialog();
    giveSwapFocus();
    return;
  }
  const note = status === 409 ? STALE_SWAP_NOTE : LOST_SWAP_NOTE;
  // A refusal that got here before the list it was refused for: that list is drawn with it.
  swap.isRefusalShown = status === 409 && !sending.hasNewList;
  // The list that came while the swap was on its way was kept from the dialog until now.
  if (sending.hasNewList) {
    showNewList(shownList, note);
    return;
  }
  showSwapProblem(note);
}

// The status the server answered a swap with, or 0 when nothing answered.
async function requestSwap(body) {
  try {
    const response = await fetch('/swap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [TICKET_HEADER]: swap.ticket },
      body: JSON.stringify(body),
    });
    return response.status;
  } catch {
    return 0;
  }
}

// Once a swap was made and its list is drawn, the keyboard goes to the card at the place that
// was swapped: the button that opened the dialog went with the card of the song that left.
function giveSwapFocus() {
  const isDrawn =
    swap.returnIndex !== null && !dialogElement.open && shownList.revision !== swap.returnRevision;
  if (!isDrawn) {
    return;
  }
  const song = shownList.songs[swap.returnIndex];
  const card = song === undefined ? undefined : cards.get(song.key);
  swap.returnIndex = null;
  const hasButton = card !== undefined && card.swapElement !== null;
  if (hasButton) {
    card.swapElement.focus();
  }
}

// Keeps an open dialog true to a new list. While a swap is on its way the dialog waits: the list
// may be that swap's own, and only the answer says whether it was made. Otherwise, when the song
// it replaces is no longer at its place, or there is nothing left to swap in, it closes; and when
// that song is still there it is drawn again from the new list and says that the list changed.
function keepSwapDialog(list) {
  const isSameList = list.revision === swap.revision && ticket === swap.ticket;
  const isKept = !dialogElement.open || isSameList;
  if (isKept) {
    return;
  }
  if (swap.sending !== null) {
    swap.sending.hasNewList = true;
    return;
  }
  // The list a swap was just refused for: the dialog stays, and goes on saying so.
  if (swap.isRefusalShown) {
    swap.isRefusalShown = false;
    showNewList(list, STALE_SWAP_NOTE);
    return;
  }
  const song = list.songs[swap.index];
  const hasSong = song !== undefined && song.key === swap.songKey;
  if (!hasSong) {
    stopSwapDialog();
    return;
  }
  showNewList(list, CHANGED_LIST_NOTE);
}

// Draws the open dialog again from a new list, for the song that is at its place now, with the
// mention that was chosen when that one is still there, and says why. With no song at that place
// or nothing to swap in, it closes.
function showNewList(list, note) {
  const song = list.songs[swap.index];
  const canSwap = song !== undefined && list.mentions.length > 0;
  if (!canSwap) {
    stopSwapDialog();
    return;
  }
  swap.songKey = song.key;
  const isChoiceKept = list.mentions.some((mention) => mention.key === swap.chosenKey);
  if (!isChoiceKept) {
    swap.chosenKey = null;
  }
  writeSwapDialog(list);
  showSwapProblem(note);
  // Drawing the songs anew took the keyboard off the one it was on: it stays in the dialog.
  const isFocusKept = dialogElement.contains(document.activeElement);
  if (!isFocusKept) {
    swapTitleElement.focus();
  }
}

function stopSwapDialog() {
  if (dialogElement.open) {
    dialogElement.close();
  }
  clearSwapDialog();
}

// What closing the dialog does, however it was closed: its clips stop and its songs are let go
// of, and a swap that was on its way is no longer waited for.
function clearSwapDialog() {
  stopSwapClips();
  swap.outPlayer = null;
  swap.inPlayer = null;
  swap.rows = [];
  swap.sending = null;
  swap.isRefusalShown = false;
  swapOutElement.replaceChildren();
  swapInElement.replaceChildren();
  swapMentionsElement.replaceChildren();
}

function stopSwapClips() {
  const swapPlayers = [swap.outPlayer, swap.inPlayer, ...swap.rows];
  for (const player of swapPlayers) {
    if (player !== null) {
      stopClip(player);
    }
  }
}

function showSwapProblem(note) {
  swapProblemElement.textContent = note;
}
