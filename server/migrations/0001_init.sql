-- Liquid Board: initial D1 schema
-- Apply with:  npx wrangler d1 migrations apply liquid-board --remote   (use --local for the dev DB)

CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  password_hash  TEXT,                       -- NULL for Google-only accounts
  name           TEXT NOT NULL DEFAULT '',
  avatar         TEXT NOT NULL DEFAULT '',
  google_sub     TEXT UNIQUE,
  created        INTEGER NOT NULL,
  updated        INTEGER NOT NULL
);

-- Opaque session tokens; only the SHA-256 of the token is stored.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client     TEXT NOT NULL DEFAULT 'web',    -- 'web' | 'desktop'
  user_agent TEXT NOT NULL DEFAULT '',
  created    INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  expires    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires);

-- Google OAuth round-trip state (PKCE verifier + where to send the user afterwards).
CREATE TABLE IF NOT EXISTS oauth_states (
  state        TEXT PRIMARY KEY,
  verifier     TEXT NOT NULL,
  desktop_hash TEXT,                         -- set when the login was started by the desktop app
  redirect     TEXT NOT NULL DEFAULT '/',
  created      INTEGER NOT NULL
);

-- Desktop "Continue with Google": the browser finishes the login, the app polls for the token.
CREATE TABLE IF NOT EXISTS desktop_logins (
  hash    TEXT PRIMARY KEY,                  -- SHA-256 of the nonce only the desktop app knows
  token   TEXT NOT NULL,
  created INTEGER NOT NULL
);

-- Email verification + password reset tokens (hashed).
CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,                  -- 'verify' | 'reset'
  expires    INTEGER NOT NULL
);

-- Failed login attempts, for brute-force throttling.
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT NOT NULL,
  at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_attempts_key ON login_attempts(key, at);

-- One row per board. The board JSON itself lives in board_chunks (D1 rows are capped at ~2 MB,
-- and boards with pasted images are bigger than that), addressed by a random `ver`.
CREATE TABLE IF NOT EXISTS boards (
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id             TEXT NOT NULL,
  name           TEXT NOT NULL DEFAULT '',
  rev            INTEGER NOT NULL DEFAULT 0,
  ver            TEXT NOT NULL DEFAULT '',
  size           INTEGER NOT NULL DEFAULT 0,
  created        INTEGER NOT NULL,
  updated        INTEGER NOT NULL,           -- client clock (ms) of the last edit, used for display/LWW
  server_updated INTEGER NOT NULL,           -- server clock (ms), used for incremental pulls
  deleted        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS boards_pull ON boards(user_id, server_updated);

CREATE TABLE IF NOT EXISTS board_chunks (
  user_id  TEXT NOT NULL,
  board_id TEXT NOT NULL,
  ver      TEXT NOT NULL,
  idx      INTEGER NOT NULL,
  data     TEXT NOT NULL,
  PRIMARY KEY (user_id, board_id, ver, idx)
);

-- Desktop release policy, one row per platform ('win32', 'darwin', 'linux' or '*' for all).
-- version     = newest published build
-- min_version = oldest build still allowed to run (anything older is blocked until it updates)
CREATE TABLE IF NOT EXISTS app_releases (
  platform    TEXT PRIMARY KEY,
  version     TEXT NOT NULL,
  min_version TEXT NOT NULL,
  notes       TEXT NOT NULL DEFAULT '',
  url         TEXT NOT NULL DEFAULT '',      -- manual download page/link (fallback when auto-update can't run)
  created     INTEGER NOT NULL
);
