-- One row per browser session that has stored something. `id` is the value the signed session
-- cookie carries. `data` is the session's JSON as remix/session stores it. A row past its
-- `expires_at` is treated as missing.
create table sessions (
  id text primary key,
  data text not null,
  expires_at integer not null,
  created_at integer not null,
  updated_at integer not null
);

create index sessions_expires_at_idx on sessions (expires_at);
