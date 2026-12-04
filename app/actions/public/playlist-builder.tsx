import { clientEntry, css, on, type Handle, type RemixNode } from 'remix/component';

import { recordDebugState } from '../../ui/public/debug-state.ts';
import {
  DEFAULT_SONG_COUNT,
  PROMPT_MAX_LENGTH,
  readPlaylistRequest,
  SONG_COUNTS,
  SONG_TEXT_MAX_LENGTH,
  type Song,
} from './playlist-generation.ts';
import {
  AppleMusicError,
  clearAppleMusicSignIn,
  connectAppleMusic,
  loadAppleMusic,
  savePlaylist,
  searchCatalogSong,
  searchCatalogSongs,
  type CatalogSong,
} from './apple-music.ts';
import { sendInviteRemaining } from './invite-quota.ts';
import {
  findAccessRefusal,
  requestPlaylist,
  requestReplacementSong,
  type GenerationPath,
} from './playlist-requests.ts';
import { SongCard } from './song-card.tsx';

interface PlaylistBuilderProps {
  /**
   * How many playlists the session's invite has left today, as the server rendered the page, or
   * null without an invite. Whether the browser holds a key of the visitor's own is known here
   * only, when a playlist is asked for.
   */
  inviteRemainingToday: number | null;
}

/** Where the visitor is, from describing a playlist to having it in their library. */
type Phase = 'input' | 'connecting' | 'generating' | 'searching' | 'review' | 'saving' | 'done';

/** `loading` until Apple's script is configured; `unavailable` when it could not be. */
type AppleMusicStatus = 'loading' | 'ready' | 'unavailable';

/** A song of the review list. The id tells its row apart as songs are replaced and removed. */
interface ReviewSong extends CatalogSong {
  id: number;
}

const SONGS_PER_PAGE = 10;
const FALLBACK_PLAYLIST_NAME = 'Mezcla playlist';
const UNKNOWN_FAILURE_MESSAGE = 'Something went wrong. Try again.';

const PROGRESS_MESSAGES: Partial<Record<Phase, string>> = {
  connecting: 'Connecting to Apple Music…',
  generating: 'Claude is picking songs…',
  searching: 'Searching the Apple Music catalog…',
  saving: 'Creating the playlist in Apple Music…',
};

/**
 * The app's one feature: the visitor describes a playlist, reviews what Claude picked (preview,
 * replace or remove songs, rename it) and saves it to their Apple Music library.
 *
 * Everything with Apple Music happens in this browser (apple-music.ts). The songs come from
 * Claude by one of two ways, the invite or the visitor's own key (playlist-requests.ts).
 */
export const PlaylistBuilder = clientEntry(
  '/assets/app/actions/public/playlist-builder.js#PlaylistBuilder',
  function PlaylistBuilder(handle: Handle<PlaylistBuilderProps>) {
    let phase: Phase = 'input';
    let prompt = '';
    let songCount = DEFAULT_SONG_COUNT;
    let songs: ReviewSong[] = [];
    let playlistName = '';
    let playlistDescription = '';
    let page = 0;
    let replacingId: number | null = null;
    let playingId: number | null = null;
    let errorMessage = '';
    let appleMusicStatus: AppleMusicStatus = 'loading';
    let appleMusicNotice = '';
    let isAppleMusicNotConfigured = false;
    let generationPath: GenerationPath | null = null;
    let savedPlaylistId: string | null = null;
    // Null without an invite. It follows what the server says after each request.
    let inviteRemaining = handle.props.inviteRemainingToday;
    let nextSongId = 1;
    let audio: HTMLAudioElement | undefined;
    const signal = handle.signal;

    // A queued task runs in the browser only, once the component is in the page.
    handle.queueTask(() => {
      recordDebugState({ name: 'playlistBuilder', readState: readBuilderState, signal });
      signal.addEventListener('abort', () => audio?.pause());
      void initAppleMusic();
    });

    /** What a verification script reads. Never a key or a token. */
    function readBuilderState() {
      return {
        phase,
        appleMusicStatus,
        generationPath,
        inviteRemaining,
        songCount,
        playlistName,
        songs: songs.map((song) => ({
          artist: song.artist,
          title: song.title,
          isMatched: song.isMatched,
        })),
        matchedCount: countMatchedSongs(),
        page,
        pageCount: countPages(),
        replacingIndex: findSongIndex(replacingId),
        playingIndex: findSongIndex(playingId),
        savedPlaylistId,
        errorMessage,
      };
    }

    function updateView(): void {
      if (!signal.aborted) {
        void handle.update();
      }
    }

    async function initAppleMusic(): Promise<void> {
      try {
        await loadAppleMusic();
        appleMusicStatus = 'ready';
        appleMusicNotice = '';
      } catch (error) {
        appleMusicStatus = 'unavailable';
        isAppleMusicNotConfigured =
          error instanceof AppleMusicError && error.kind === 'not_configured';
        appleMusicNotice =
          error instanceof AppleMusicError ? error.message : UNKNOWN_FAILURE_MESSAGE;
      }
      updateView();
    }

    function countMatchedSongs(): number {
      return songs.filter((song) => song.isMatched).length;
    }

    function countPages(): number {
      return Math.max(1, Math.ceil(songs.length / SONGS_PER_PAGE));
    }

    function findSongIndex(id: number | null): number | null {
      const index = songs.findIndex((song) => song.id === id);
      return index === -1 ? null : index;
    }

    function addSongId(song: CatalogSong): ReviewSong {
      nextSongId += 1;
      return { ...song, id: nextSongId };
    }

    function updateInviteRemaining(remaining: number | null): void {
      const hasChanged = remaining !== inviteRemaining;
      inviteRemaining = remaining;
      const shouldSend = hasChanged && remaining !== null;
      if (shouldSend) {
        sendInviteRemaining(remaining as number);
      }
    }

    function stopPreview(): void {
      audio?.pause();
      playingId = null;
    }

    /** Shows why something failed, and puts the visitor back where they can try again. */
    async function showFailure(error: unknown, nextPhase: Phase): Promise<void> {
      if (error instanceof AppleMusicError) {
        errorMessage = error.message;
        if (error.kind === 'session_ended') {
          await clearAppleMusicSignIn();
          errorMessage = `${error.message} Try again to sign in again.`;
        }
      } else {
        console.error('The playlist builder failed:', error);
        errorMessage = UNKNOWN_FAILURE_MESSAGE;
      }
      phase = nextPhase;
      updateView();
    }

    async function handleCreate(): Promise<void> {
      const request = readPlaylistRequest({ prompt, songCount });
      const canCreate = request !== null && phase === 'input';
      if (!canCreate) {
        return;
      }
      const accessRefusal = findAccessRefusal(inviteRemaining);
      if (accessRefusal !== null) {
        errorMessage = accessRefusal;
        updateView();
        return;
      }
      errorMessage = '';
      phase = 'connecting';
      updateView();
      try {
        // First, and straight from the click: signing in opens a window of Apple's.
        const session = await connectAppleMusic();
        appleMusicStatus = 'ready';
        appleMusicNotice = '';
        phase = 'generating';
        updateView();
        const result = await requestPlaylist(request!, inviteRemaining);
        updateInviteRemaining(result.inviteRemaining);
        if (!result.isAnswered) {
          errorMessage = result.message;
          phase = 'input';
          updateView();
          return;
        }
        generationPath = result.path;
        playlistName = result.answer.name;
        playlistDescription = result.answer.description;
        phase = 'searching';
        updateView();
        const catalogSongs = await searchCatalogSongs(session, result.answer.songs);
        songs = catalogSongs.map(addSongId);
        page = 0;
        phase = 'review';
        updateView();
      } catch (error) {
        await showFailure(error, 'input');
      }
    }

    async function handleReplace(id: number): Promise<void> {
      const rejectedSong = songs.find((song) => song.id === id);
      const canReplace = rejectedSong !== undefined && replacingId === null;
      if (!canReplace) {
        return;
      }
      if (playingId === id) {
        stopPreview();
      }
      errorMessage = '';
      replacingId = id;
      updateView();
      try {
        const session = await connectAppleMusic();
        const result = await requestReplacementSong(
          {
            prompt: prompt.trim(),
            currentSongs: songs.map(buildRequestSong),
            rejectedSong: buildRequestSong(rejectedSong!),
          },
          inviteRemaining,
        );
        updateInviteRemaining(result.inviteRemaining);
        if (result.isAnswered) {
          const replacement = addSongId(await searchCatalogSong(session, result.answer));
          songs = songs.map((song) => (song.id === id ? replacement : song));
        } else {
          errorMessage = result.message;
        }
        replacingId = null;
        updateView();
      } catch (error) {
        replacingId = null;
        await showFailure(error, 'review');
      }
    }

    function handleRemove(id: number): void {
      if (playingId === id) {
        stopPreview();
      }
      songs = songs.filter((song) => song.id !== id);
      // Removing the last song of the last page leaves that page empty.
      page = Math.min(page, countPages() - 1);
      updateView();
    }

    function handlePreview(id: number): void {
      const song = songs.find((candidate) => candidate.id === id);
      const previewUrl = song?.previewUrl ?? null;
      if (previewUrl === null) {
        return;
      }
      if (playingId === id) {
        stopPreview();
        updateView();
        return;
      }
      if (audio === undefined) {
        audio = new Audio();
        audio.addEventListener('ended', () => {
          playingId = null;
          updateView();
        });
      }
      // Setting the source stops whatever preview was playing.
      audio.src = previewUrl;
      playingId = id;
      audio.play().catch(() => {
        // The browser refused to play, or the preview could not be loaded.
        if (playingId === id) {
          playingId = null;
          updateView();
        }
      });
      updateView();
    }

    function handlePageChange(nextPage: number): void {
      const isPage = nextPage >= 0 && nextPage < countPages();
      if (!isPage) {
        return;
      }
      // A preview does not go on playing for a song that is no longer shown.
      stopPreview();
      page = nextPage;
      updateView();
    }

    async function handleSave(): Promise<void> {
      const trackIds = songs
        .map((song) => song.appleMusicId)
        .filter((appleMusicId) => appleMusicId !== null);
      // Not while a song is being replaced: the list that is saved is the list that is shown.
      const canSave = trackIds.length > 0 && phase === 'review' && replacingId === null;
      if (!canSave) {
        return;
      }
      stopPreview();
      errorMessage = '';
      phase = 'saving';
      updateView();
      try {
        const session = await connectAppleMusic();
        const name = playlistName.trim();
        savedPlaylistId = await savePlaylist(session, {
          name: name === '' ? FALLBACK_PLAYLIST_NAME : name,
          description: playlistDescription,
          trackIds,
        });
        phase = 'done';
        updateView();
      } catch (error) {
        await showFailure(error, 'review');
      }
    }

    function handleReset(): void {
      // A replacement on its way would land in the next playlist.
      if (replacingId !== null) {
        return;
      }
      stopPreview();
      phase = 'input';
      prompt = '';
      songCount = DEFAULT_SONG_COUNT;
      songs = [];
      playlistName = '';
      playlistDescription = '';
      page = 0;
      replacingId = null;
      generationPath = null;
      savedPlaylistId = null;
      errorMessage = '';
      updateView();
    }

    function buildInputView(): RemixNode {
      const isPromptEmpty = prompt.trim() === '';
      return (
        <div>
          <textarea
            aria-label="Describe the playlist"
            placeholder="e.g., Chill lo-fi beats for studying, 90s alternative rock anthems, Happy songs for a road trip..."
            rows={4}
            maxLength={PROMPT_MAX_LENGTH}
            value={prompt}
            mix={[
              on('input', (event) => {
                prompt = event.currentTarget.value;
                updateView();
              }),
              css({ ...FIELD_STYLE, width: '100%', padding: '0.75rem 1rem', resize: 'vertical' }),
            ]}
          />
          <div mix={css({ marginTop: '0.25rem', textAlign: 'right', ...MUTED_TEXT_STYLE })}>
            <span data-prompt-length>{prompt.length}</span>/{PROMPT_MAX_LENGTH}
          </div>
          <div
            mix={css({
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: '0.75rem',
              marginTop: '1rem',
              fontSize: '0.875rem',
              color: '#4b5563',
            })}
          >
            <label htmlFor={`${handle.id}-song-count`}>Number of songs</label>
            <select
              id={`${handle.id}-song-count`}
              mix={[
                on('change', (event) => {
                  songCount = Number(event.currentTarget.value);
                  updateView();
                }),
                css({ ...FIELD_STYLE, padding: '0.375rem 0.75rem' }),
              ]}
            >
              {SONG_COUNTS.map((count) => (
                <option key={count} value={count} selected={count === songCount}>
                  {count}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            data-create-playlist
            // A server without a MusicKit key cannot be fixed by trying again. Anything else
            // can: the click loads what did not load.
            disabled={isPromptEmpty || isAppleMusicNotConfigured}
            mix={[
              on('click', handleCreate),
              css({
                ...PRIMARY_BUTTON_STYLE,
                width: '100%',
                marginTop: '1rem',
                padding: '0.75rem',
              }),
            ]}
          >
            Create Music Playlist
          </button>
        </div>
      );
    }

    function buildReviewView(): RemixNode {
      const matchedCount = countMatchedSongs();
      const pageCount = countPages();
      const pageStart = page * SONGS_PER_PAGE;
      const pageSongs = songs.slice(pageStart, pageStart + SONGS_PER_PAGE);
      return (
        <div>
          <label
            htmlFor={`${handle.id}-name`}
            mix={css({ display: 'block', fontWeight: 500, ...MUTED_TEXT_STYLE })}
          >
            Playlist name
          </label>
          <input
            id={`${handle.id}-name`}
            type="text"
            value={playlistName}
            mix={[
              on('input', (event) => {
                playlistName = event.currentTarget.value;
                updateView();
              }),
              css({
                ...FIELD_STYLE,
                width: '100%',
                marginTop: '0.25rem',
                padding: '0.5rem 0.75rem',
              }),
            ]}
          />
          <p
            data-song-summary
            mix={css({ margin: '1rem 0', fontSize: '0.875rem', color: '#6b7280' })}
          >
            {songs.length} songs ({matchedCount} found in Apple Music)
          </p>
          <div mix={css({ display: 'flex', gap: '0.75rem', marginBottom: '1rem' })}>
            <button
              type="button"
              data-start-over
              disabled={replacingId !== null}
              mix={[on('click', handleReset), css({ ...SECONDARY_BUTTON_STYLE, flex: 1 })]}
            >
              Start over
            </button>
            <button
              type="button"
              data-save-playlist
              disabled={matchedCount === 0 || replacingId !== null}
              mix={[on('click', handleSave), css({ ...PRIMARY_BUTTON_STYLE, flex: 1 })]}
            >
              Save to Apple Music ({matchedCount})
            </button>
          </div>
          <ol
            mix={css({ display: 'grid', gap: '0.5rem', margin: 0, padding: 0, listStyle: 'none' })}
          >
            {pageSongs.map((song, index) => (
              <SongCard
                key={song.id}
                song={song}
                position={pageStart + index + 1}
                isReplacing={replacingId === song.id}
                isPlaying={playingId === song.id}
                canReplace={replacingId === null}
                handleReplace={() => void handleReplace(song.id)}
                handleRemove={() => handleRemove(song.id)}
                handlePreview={() => handlePreview(song.id)}
              />
            ))}
          </ol>
          {songs.length === 0 ? (
            <p mix={css({ marginTop: '2rem', textAlign: 'center', ...MUTED_TEXT_STYLE })}>
              All songs removed. Start over to build another list.
            </p>
          ) : null}
          {pageCount > 1 ? (
            <nav
              aria-label="Pages of songs"
              mix={css({
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.75rem',
                marginTop: '1rem',
                fontSize: '0.875rem',
                color: '#6b7280',
              })}
            >
              <button
                type="button"
                data-page-previous
                disabled={page === 0}
                mix={[on('click', () => handlePageChange(page - 1)), css(SECONDARY_BUTTON_STYLE)]}
              >
                Previous
              </button>
              <span data-page-status>
                Page {page + 1} of {pageCount}
              </span>
              <button
                type="button"
                data-page-next
                disabled={page >= pageCount - 1}
                mix={[on('click', () => handlePageChange(page + 1)), css(SECONDARY_BUTTON_STYLE)]}
              >
                Next
              </button>
            </nav>
          ) : null}
        </div>
      );
    }

    function buildDoneView(): RemixNode {
      return (
        <div mix={css({ marginTop: '3rem', textAlign: 'center' })}>
          <h3 mix={css({ margin: 0, fontSize: '1.125rem' })}>Playlist created!</h3>
          <p mix={css({ fontSize: '0.875rem', color: '#6b7280' })}>
            “{playlistName.trim() === '' ? FALLBACK_PLAYLIST_NAME : playlistName.trim()}” has been
            added to the mezcla folder of your Apple Music library with {countMatchedSongs()} songs.
          </p>
          <button
            type="button"
            data-start-over
            mix={[on('click', handleReset), css({ ...SECONDARY_BUTTON_STYLE, marginTop: '1rem' })]}
          >
            Create another playlist
          </button>
        </div>
      );
    }

    function buildPhaseView(): RemixNode {
      if (phase === 'input') {
        return buildInputView();
      }
      if (phase === 'review') {
        return buildReviewView();
      }
      if (phase === 'done') {
        return buildDoneView();
      }
      return (
        <p
          role="status"
          mix={css({
            marginTop: '3rem',
            textAlign: 'center',
            fontSize: '0.875rem',
            color: '#6b7280',
          })}
        >
          {PROGRESS_MESSAGES[phase]}
        </p>
      );
    }

    return () => (
      <section data-playlist-builder={phase} mix={css({ marginBlock: '1.5rem' })}>
        <h2 mix={css({ margin: 0, fontSize: '1.5rem' })}>Create a playlist</h2>
        <p mix={css({ margin: '0.25rem 0 1.5rem', fontSize: '0.875rem', color: '#6b7280' })}>
          Describe the playlist you want and Claude will build it for your Apple Music library.
        </p>
        {appleMusicNotice === '' ? null : (
          <p data-apple-music-notice mix={css(NOTICE_STYLE)}>
            {appleMusicNotice}
          </p>
        )}
        {errorMessage === '' ? null : (
          <p role="alert" mix={css(ERROR_STYLE)}>
            {errorMessage}
          </p>
        )}
        {buildPhaseView()}
      </section>
    );
  },
);

/** A song as a request carries it: the catalog spells some titles longer than a request may. */
function buildRequestSong(song: Song): Song {
  return {
    artist: song.artist.slice(0, SONG_TEXT_MAX_LENGTH),
    title: song.title.slice(0, SONG_TEXT_MAX_LENGTH),
  };
}

const MUTED_TEXT_STYLE = { fontSize: '0.75rem', color: '#9ca3af' };

const FIELD_STYLE = {
  boxSizing: 'border-box',
  border: '1px solid #d1d5db',
  borderRadius: '0.5rem',
  font: 'inherit',
  fontSize: '0.875rem',
  '&:focus': { borderColor: '#6b7280', outline: '1px solid #6b7280' },
};

const BUTTON_STYLE = {
  padding: '0.625rem 1rem',
  borderRadius: '0.5rem',
  font: 'inherit',
  fontSize: '0.875rem',
  fontWeight: 500,
  cursor: 'pointer',
  '&:disabled': { opacity: 0.5, cursor: 'not-allowed' },
};

const PRIMARY_BUTTON_STYLE = {
  ...BUTTON_STYLE,
  border: '1px solid #111827',
  background: '#111827',
  color: 'white',
  '&:hover:not(:disabled)': { background: '#1f2937' },
};

const SECONDARY_BUTTON_STYLE = {
  ...BUTTON_STYLE,
  border: '1px solid #d1d5db',
  background: 'white',
  color: '#374151',
  '&:hover:not(:disabled)': { background: '#f9fafb' },
};

const MESSAGE_STYLE = {
  margin: '0 0 1rem',
  padding: '0.75rem 1rem',
  borderRadius: '0.5rem',
  fontSize: '0.875rem',
};

const NOTICE_STYLE = {
  ...MESSAGE_STYLE,
  border: '1px solid #fde68a',
  background: '#fffbeb',
  color: '#92400e',
};

const ERROR_STYLE = {
  ...MESSAGE_STYLE,
  border: '1px solid #fecaca',
  background: '#fef2f2',
  color: '#b91c1c',
};
