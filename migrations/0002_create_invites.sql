-- An invite lets its holder build playlists on the owner's Anthropic key. `code_hash` is the
-- SHA-256 of the code in hex: the code itself is shown once, when the invite is created, and is
-- never stored. `label` says who the invite is for. A row with `revoked_at` set gives no access.
-- `id` is never reused (autoincrement), so a session that holds a deleted invite's id cannot
-- match a later invite.
create table invites (
  id integer primary key autoincrement,
  code_hash text not null unique,
  label text not null,
  daily_quota integer not null default 20 check (daily_quota >= 0),
  created_at integer not null,
  revoked_at integer
);

-- How many playlists an invite built on one UTC day (`usage_day` is YYYY-MM-DD). A day without
-- a row is a day without playlists.
create table invite_usage (
  invite_id integer not null references invites (id),
  usage_day text not null,
  playlist_count integer not null check (playlist_count >= 0),
  primary key (invite_id, usage_day)
) without rowid;
