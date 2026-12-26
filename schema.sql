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

-- Each person's rating of a recipe (1 to 5 stars). No ratings yet = untested.
CREATE TABLE IF NOT EXISTS ratings (
  recipe_id  TEXT NOT NULL,
  email      TEXT NOT NULL,
  stars      INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (recipe_id, email)
);

-- Family notes on a recipe, with who wrote them and when.
CREATE TABLE IF NOT EXISTS notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id  TEXT NOT NULL,
  email      TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS notes_recipe ON notes(recipe_id);

-- Who added or changed a recipe, when, why, and what changed (a JSON list of lines).
CREATE TABLE IF NOT EXISTS changes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id  TEXT NOT NULL,
  email      TEXT NOT NULL,
  kind       TEXT NOT NULL,
  reason     TEXT NOT NULL DEFAULT '',
  details    TEXT NOT NULL DEFAULT '[]',
  at         TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS changes_recipe ON changes(recipe_id);

-- Menus: collections for an occasion (Christmas dinner, a week's visit), outside the books.
CREATE TABLE IF NOT EXISTS menus (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by  TEXT NOT NULL,
  updated_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  deleted     INTEGER NOT NULL DEFAULT 0
);

-- What's on a menu, in order. An item is a family recipe or a plain line ("store-bought rolls").
CREATE TABLE IF NOT EXISTS menu_items (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  menu_id   TEXT NOT NULL,
  position  INTEGER NOT NULL,
  day       TEXT NOT NULL DEFAULT '',
  meal      TEXT NOT NULL DEFAULT '',
  recipe_id TEXT NOT NULL DEFAULT '',
  text      TEXT NOT NULL DEFAULT '',
  note      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS menu_items_menu ON menu_items(menu_id, position);

-- Share links: one recipe that anyone with the link can open without signing in (/s/<token>).
-- Only the recipe itself is shown there, never family names, ratings or notes.
CREATE TABLE IF NOT EXISTS shares (
  token      TEXT PRIMARY KEY,
  recipe_id  TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS shares_recipe ON shares(recipe_id, revoked);
