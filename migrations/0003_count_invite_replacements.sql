-- How many replacement songs an invite asked for on one UTC day. Replacing a song in a playlist
-- does not use up a playlist, so it has a count and a daily limit of its own
-- (app/data/invites.ts). A day's row can now exist with `playlist_count` 0: a song replaced
-- after midnight UTC in a playlist built the day before.
alter table invite_usage
  add column replacement_count integer not null default 0 check (replacement_count >= 0);
