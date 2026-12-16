-- Listen Along v2: cross-room data. Everything inside a room lives in its RoomDO.

CREATE TABLE users (
  id                TEXT PRIMARY KEY,          -- Spotify user id
  display_name      TEXT NOT NULL,
  image_url         TEXT,
  refresh_token_enc TEXT NOT NULL,             -- AES-GCM, key = TOKEN_ENC_KEY secret
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE sessions (
  id_hash    TEXT PRIMARY KEY,                 -- SHA-256 of the cookie value; raw id never stored
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE rooms (
  slug       TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  owner_id   TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX rooms_owner ON rooms(owner_id);

CREATE TABLE room_members (
  slug           TEXT NOT NULL REFERENCES rooms(slug) ON DELETE CASCADE,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_joined_at INTEGER NOT NULL,
  PRIMARY KEY (slug, user_id)
);
CREATE INDEX room_members_user ON room_members(user_id, last_joined_at);
