// The sign-in page's script: loads Apple's MusicKit, configures it with the developer token the
// local server put in the page, signs the user in on a click, and posts the Music User Token back
// to that server. The token goes to this page's own origin only, and is never shown or logged.

const MUSICKIT_SCRIPT_URL = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';

const session = JSON.parse(document.getElementById('session').textContent);
const connectButton = document.getElementById('connect');
const statusText = document.getElementById('status');

let musicKitInstance;

// MusicKit keeps a sign-in in this site's storage. Nothing else of this site is kept there, so
// it is emptied before and after: every sign-in is a new one from Apple, and no copy of the token
// stays in the browser for whatever is served on this port next.
clearBrowserStorage();
loadMusicKit();

connectButton.addEventListener('click', () => {
  connectAppleMusic();
});

function loadMusicKit() {
  // MusicKit announces itself with this event once its global is ready.
  document.addEventListener('musickitloaded', () => {
    initMusicKit();
  });
  const script = document.createElement('script');
  script.src = MUSICKIT_SCRIPT_URL;
  script.async = true;
  script.addEventListener('error', () => {
    showProblem("Apple's MusicKit script did not load: check the connection and reload", null);
  });
  document.head.append(script);
}

async function initMusicKit() {
  try {
    musicKitInstance = await window.MusicKit.configure({
      developerToken: session.developerToken,
      app: { name: 'Mezcla', build: '1.0.0' },
    });
  } catch (error) {
    await showProblem('MusicKit did not accept the developer token', error);
    return;
  }
  connectButton.disabled = false;
  statusText.textContent = 'Ready. Click the button: Apple opens a window to sign you in.';
}

async function connectAppleMusic() {
  connectButton.disabled = true;
  statusText.textContent = 'Waiting for Apple…';
  let userToken;
  try {
    // Opens Apple's window, which a browser allows only right after a click.
    userToken = (await musicKitInstance.authorize()) ?? musicKitInstance.musicUserToken;
  } catch (error) {
    await showProblem('Apple did not sign you in', error);
    connectButton.disabled = false;
    return;
  }
  const hasUserToken = typeof userToken === 'string' && userToken !== '';
  if (!hasUserToken) {
    await showProblem('Apple signed you in and gave no Music User Token', null);
    connectButton.disabled = false;
    return;
  }
  const status = await sendMessage('/token', { userToken });
  clearBrowserStorage();
  if (status === 204) {
    statusText.textContent = 'Connected. You can close this window.';
    return;
  }
  statusText.textContent =
    status === null
      ? 'The script that opened this page is no longer running. Run connect.mjs again.'
      : `The script did not take the sign-in (status ${status}).`;
  connectButton.disabled = false;
}

// Says what went wrong here and in the terminal that opened the page.
async function showProblem(summary, error) {
  const detail = summarizeError(error);
  const message = detail === '' ? summary : `${summary}: ${detail}`;
  statusText.textContent = `${message}.`;
  await sendMessage('/problem', { message });
}

// MusicKit's own words for an error: its code and message. Neither holds a token.
function summarizeError(error) {
  const hasError = error !== null && error !== undefined;
  if (!hasError) {
    return '';
  }
  const parts = [error.errorCode, error.name, error.message].filter(
    (part) => typeof part === 'string' && part !== '',
  );
  return parts.length > 0 ? parts.join(' / ') : String(error);
}

// Posts to the script that served this page. Returns the status, or null when it is gone.
async function sendMessage(path, message) {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...message, state: session.state }),
    });
    return response.status;
  } catch {
    return null;
  }
}

function clearBrowserStorage() {
  try {
    window.localStorage.clear();
    window.sessionStorage.clear();
  } catch {
    // A browser that gives this page no storage keeps nothing in it either.
  }
}
