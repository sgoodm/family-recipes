-- Family recipe book: Cloudflare D1 schema
CREATE TABLE IF NOT EXISTS recipes (
  id         TEXT PRIMARY KEY,
  book       TEXT NOT NULL,
  category   TEXT NOT NULL,
  name       TEXT NOT NULL,
  data       TEXT NOT NULL,          -- the whole recipe as JSON
  added_by   TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS recipes_book ON recipes(book, category);

-- Every change keeps the previous version, so nothing is lost.
CREATE TABLE IF NOT EXISTS recipe_versions (
  rowid_     INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id  TEXT NOT NULL,
  data       TEXT NOT NULL,
  edited_by  TEXT NOT NULL,
  edited_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The invite list. Only active members can use the site or connect a Claude.
CREATE TABLE IF NOT EXISTS members (
  email      TEXT PRIMARY KEY,       -- lowercase
  name       TEXT NOT NULL,
  household  TEXT NOT NULL DEFAULT '',
  book       TEXT NOT NULL DEFAULT '', -- the book this person's Claude adds to by default
  admin      INTEGER NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1,
  added_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Books can exist before they have any recipes (one per household or relative).
CREATE TABLE IF NOT EXISTS books (
  name       TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
