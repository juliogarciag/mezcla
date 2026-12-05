import { css, on, type Handle } from 'remix/component';

import type { CatalogSong } from './apple-music.ts';

interface SongCardProps {
  song: CatalogSong;
  /** The song's place in the whole list, from 1. */
  position: number;
  isReplacing: boolean;
  isPlaying: boolean;
  /** False while another song is being replaced: one replacement at a time. */
  canReplace: boolean;
  handleReplace: () => void;
  handleRemove: () => void;
  handlePreview: () => void;
}

/**
 * One song of the review list: its artwork, which plays a 30-second preview when clicked, its
 * title and artist, and the buttons that replace or remove it. It renders inside the playlist
 * builder, which owns the list.
 */
export function SongCard(handle: Handle<SongCardProps>) {
  return () => {
    const song = handle.props.song;
    const hasPreview = song.previewUrl !== null;
    const canPreview = hasPreview && !handle.props.isReplacing;
    return (
      <li
        data-song={song.isMatched ? 'matched' : 'not-found'}
        aria-busy={handle.props.isReplacing ? true : undefined}
        mix={css({
          display: 'flex',
          alignItems: 'center',
          gap: '0.75rem',
          padding: '0.75rem',
          border: '1px solid #e5e7eb',
          borderRadius: '0.5rem',
          background: 'white',
          '&[data-song="not-found"]': { borderColor: '#fde68a', background: '#fffbeb' },
          '&[aria-busy="true"]': { opacity: 0.5 },
        })}
      >
        <span
          mix={css({ width: '1.5rem', textAlign: 'right', fontSize: '0.75rem', color: '#9ca3af' })}
        >
          {handle.props.position}
        </span>
        <button
          type="button"
          data-song-preview
          disabled={!canPreview}
          aria-pressed={hasPreview ? handle.props.isPlaying : undefined}
          aria-label={handle.props.isPlaying ? 'Pause the preview' : 'Play a preview'}
          mix={[
            on('click', handle.props.handlePreview),
            css({
              position: 'relative',
              flexShrink: 0,
              width: '2.5rem',
              height: '2.5rem',
              padding: 0,
              border: 0,
              borderRadius: '0.25rem',
              overflow: 'hidden',
              background: '#f3f4f6',
              color: 'white',
              cursor: 'pointer',
              '&:disabled': { cursor: 'default' },
              '& img': { display: 'block', width: '100%', height: '100%' },
              // The play or pause sign, over the artwork: shown while playing, or on hover.
              '& span': {
                position: 'absolute',
                inset: 0,
                display: 'grid',
                placeItems: 'center',
                background: 'rgb(0 0 0 / 0.4)',
                opacity: 0,
              },
              '&:not(:disabled):hover span, &[aria-pressed="true"] span': { opacity: 1 },
            }),
          ]}
        >
          {song.artworkUrl === null ? null : <img src={song.artworkUrl} alt="" />}
          {hasPreview ? (
            <span aria-hidden="true">{handle.props.isPlaying ? '❚❚' : '▶'}</span>
          ) : null}
        </button>
        <div mix={css({ flex: 1, minWidth: 0 })}>
          <p
            data-song-title
            mix={css({
              margin: 0,
              fontSize: '0.875rem',
              fontWeight: 500,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            })}
          >
            {song.title}
          </p>
          <p
            data-song-artist
            mix={css({
              margin: 0,
              fontSize: '0.75rem',
              color: '#6b7280',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            })}
          >
            {song.artist}
          </p>
        </div>
        {song.isMatched ? null : (
          <span
            mix={css({
              padding: '0.125rem 0.375rem',
              borderRadius: '0.25rem',
              background: '#fef3c7',
              color: '#b45309',
              fontSize: '0.75rem',
              whiteSpace: 'nowrap',
            })}
          >
            Not found
          </span>
        )}
        <button
          type="button"
          data-song-replace
          disabled={!handle.props.canReplace}
          mix={[on('click', handle.props.handleReplace), css(SONG_ACTION_STYLE)]}
        >
          {handle.props.isReplacing ? 'Replacing…' : 'Replace'}
        </button>
        <button
          type="button"
          data-song-remove
          disabled={handle.props.isReplacing}
          mix={[on('click', handle.props.handleRemove), css(SONG_ACTION_STYLE)]}
        >
          Remove
        </button>
      </li>
    );
  };
}

const SONG_ACTION_STYLE = {
  padding: '0.25rem 0.5rem',
  border: '1px solid #d1d5db',
  borderRadius: '0.375rem',
  background: 'white',
  color: '#4b5563',
  font: 'inherit',
  fontSize: '0.75rem',
  cursor: 'pointer',
  '&:hover:not(:disabled)': { background: '#f3f4f6' },
  '&:disabled': { opacity: 0.5, cursor: 'default' },
};
