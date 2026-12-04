import { clientEntry, on, type Handle } from 'remix/component';

import { recordDebugState } from '../../ui/public/debug-state.ts';
import {
  buildMaskedKey,
  isOwnKey,
  readOwnKey,
  removeOwnKey,
  writeOwnKey,
} from './own-key-storage.ts';

interface OwnKeyPanelProps {
  /** Whether the server found an invite on the session: the invite is used while it is there. */
  isInviteActive: boolean;
  invitePageUrl: string;
}

/** `unknown` until the browser has looked in its local storage: the server never can. */
type OwnKeyStatus = 'unknown' | 'missing' | 'saved';

const INVALID_KEY_MESSAGE =
  'That does not look like an Anthropic API key. A key starts with sk-ant- and has no spaces.';
const STORAGE_REFUSED_MESSAGE =
  'This browser refused to store the key. Private browsing windows often do.';

/**
 * Saves, shows masked and removes the visitor's own Anthropic API key (own-key-storage.ts), and
 * says which way in the visitor has. The key never leaves the browser, which is why the field is
 * not in a `<form>` and has no `name`: a form would send it to the server when it is submitted
 * before this component has hydrated.
 */
export const OwnKeyPanel = clientEntry(
  '/assets/app/actions/public/own-key-panel.js#OwnKeyPanel',
  function OwnKeyPanel(handle: Handle<OwnKeyPanelProps>) {
    let status: OwnKeyStatus = 'unknown';
    let maskedKey = '';
    let errorMessage = '';
    // What is in the key field. It is not rendered: the field keeps its own text.
    let typedKey = '';
    const signal = handle.signal;

    // A queued task runs in the browser only, once the component is in the page.
    handle.queueTask(() => {
      recordDebugState({
        name: 'ownKey',
        readState: () => ({ status, maskedKey, errorMessage }),
        signal,
      });
      showStoredKey();
    });

    function showStoredKey(): void {
      const key = readOwnKey();
      status = key === null ? 'missing' : 'saved';
      maskedKey = key === null ? '' : buildMaskedKey(key);
      void handle.update();
    }

    function handleSave(): void {
      const key = typedKey.trim();
      if (!isOwnKey(key)) {
        errorMessage = INVALID_KEY_MESSAGE;
        void handle.update();
        return;
      }
      if (!writeOwnKey(key)) {
        errorMessage = STORAGE_REFUSED_MESSAGE;
        void handle.update();
        return;
      }
      typedKey = '';
      errorMessage = '';
      showStoredKey();
    }

    function handleRemove(): void {
      removeOwnKey();
      errorMessage = '';
      showStoredKey();
    }

    return () => {
      if (status === 'unknown') {
        return (
          <section data-own-key="unknown">
            <p>Looking for an Anthropic API key saved in this browser…</p>
          </section>
        );
      }
      if (status === 'saved') {
        return (
          <section data-own-key="saved">
            <p>
              {handle.props.isInviteActive
                ? 'Your own Anthropic API key is saved too, but the invite is used while it is active: '
                : 'You are using your own Anthropic API key: '}
              <code data-own-key-masked>{maskedKey}</code>. The key is kept in this browser only and
              is never sent to Mezcla.
            </p>
            <button type="button" mix={on('click', handleRemove)}>
              Remove the key from this browser
            </button>
          </section>
        );
      }
      return (
        <section data-own-key="missing">
          {handle.props.isInviteActive ? (
            <p>You can also save an Anthropic API key of your own, for when the invite ends.</p>
          ) : (
            <p data-access="none">
              You have no access yet. There are two ways in: save an Anthropic API key of your own
              here, or <a href={handle.props.invitePageUrl}>redeem an invite</a>.
            </p>
          )}
          <label>
            Anthropic API key{' '}
            <input
              type="password"
              autocomplete="off"
              spellcheck={false}
              aria-invalid={errorMessage === '' ? undefined : true}
              mix={on('input', (event) => {
                typedKey = event.currentTarget.value;
              })}
            />
          </label>{' '}
          <button type="button" mix={on('click', handleSave)}>
            Save the key in this browser
          </button>
          <p>The key is kept in this browser only and is never sent to Mezcla.</p>
          {errorMessage === '' ? null : <p role="alert">{errorMessage}</p>}
        </section>
      );
    };
  },
);
