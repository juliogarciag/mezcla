// The sign-in page's script: configures Apple's MusicKit with the developer token the local
// server put in the page, signs the user in on a click, and posts the Music User Token back to
// that server. The token goes to this page's own origin only, and is never shown or logged.

const session = JSON.parse(document.getElementById('session').textContent);
const connectButton = document.getElementById('connect');
const statusText = document.getElementById('status');

let musicKitInstance;

document.addEventListener('musickitloaded', () => {
  initMusicKit();
});

connectButton.addEventListener('click', () => {
  connectAppleMusic();
});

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
  const response = await sendMessage('/token', { userToken });
  if (response.ok) {
    statusText.textContent = 'Connected. You can close this window.';
    return;
  }
  statusText.textContent = `The script did not take the sign-in (status ${response.status}).`;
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

function sendMessage(path, message) {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...message, state: session.state }),
  });
}
