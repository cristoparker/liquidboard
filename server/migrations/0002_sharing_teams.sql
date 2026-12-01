-- Liquid Board: sharing + teams
-- Boards get a global id and an owner that is either a user or a team, so they can be shared.
-- Apply with:  npx wrangler d1 migrations apply liquid-board --remote

-- 1) boards: (user_id, id) -> id, with owner_type/owner_id
CREATE TABLE boards_v2 (
  id             TEXT PRIMARY KEY,
  owner_type     TEXT NOT NULL DEFAULT 'user',   -- 'user' | 'team'
  owner_id       TEXT NOT NULL,                  -- users.id or teams.id
  created_by     TEXT NOT NULL DEFAULT '',
  updated_by     TEXT NOT NULL DEFAULT '',
  name           TEXT NOT NULL DEFAULT '',
  rev            INTEGER NOT NULL DEFAULT 0,
  ver            TEXT NOT NULL DEFAULT '',
  size           INTEGER NOT NULL DEFAULT 0,
  created        INTEGER NOT NULL,
  updated        INTEGER NOT NULL,
  server_updated INTEGER NOT NULL,
  deleted        INTEGER NOT NULL DEFAULT 0
);
-- if two users happen to have the same legacy id, the most recently changed one keeps it
-- (the other client re-uploads under a new id when it gets "no_access")
INSERT OR IGNORE INTO boards_v2 (id, owner_type, owner_id, created_by, updated_by, name, rev, ver, size, created, updated, server_updated, deleted)
  SELECT id, 'user', user_id, user_id, user_id, name, rev, ver, size, created, updated, server_updated, deleted
  FROM boards ORDER BY server_updated DESC;

CREATE TABLE board_chunks_v2 (
  board_id TEXT NOT NULL,
  ver      TEXT NOT NULL,
  idx      INTEGER NOT NULL,
  data     TEXT NOT NULL,
  PRIMARY KEY (board_id, ver, idx)
);
INSERT OR IGNORE INTO board_chunks_v2 (board_id, ver, idx, data)
  SELECT c.board_id, c.ver, c.idx, c.data
  FROM board_chunks c JOIN boards_v2 b ON b.id = c.board_id AND b.owner_id = c.user_id AND b.ver = c.ver;

DROP TABLE board_chunks;
DROP TABLE boards;
ALTER TABLE boards_v2 RENAME TO boards;
ALTER TABLE board_chunks_v2 RENAME TO board_chunks;
CREATE INDEX boards_owner ON boards(owner_type, owner_id);

-- 2) teams
CREATE TABLE teams (
  id       TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id),
  created  INTEGER NOT NULL,
  updated  INTEGER NOT NULL
);
CREATE TABLE team_members (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role    TEXT NOT NULL DEFAULT 'member',        -- 'owner' | 'admin' | 'member' | 'viewer'
  created INTEGER NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX team_members_user ON team_members(user_id);

-- 3) a board shared with individual people
CREATE TABLE board_shares (
  board_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL DEFAULT 'viewer',     -- 'viewer' | 'editor'
  invited_by TEXT NOT NULL DEFAULT '',
  created    INTEGER NOT NULL,
  PRIMARY KEY (board_id, user_id)
);
CREATE INDEX board_shares_user ON board_shares(user_id);

-- 4) invites for emails that don't have an account yet (claimed when they sign in)
CREATE TABLE invites (
  kind       TEXT NOT NULL,                      -- 'board' | 'team'
  target_id  TEXT NOT NULL,                      -- boards.id or teams.id
  email      TEXT NOT NULL COLLATE NOCASE,
  role       TEXT NOT NULL,
  invited_by TEXT NOT NULL DEFAULT '',
  created    INTEGER NOT NULL,
  PRIMARY KEY (kind, target_id, email)
);
CREATE INDEX invites_email ON invites(email);
