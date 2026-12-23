// First-run setup, so nothing has to be run by hand: the Worker creates its
// tables and, only when the recipe table is completely empty, loads the
// starting recipes bundled from data/recipes.json. Later edits are never overwritten.
import schema from '../schema.sql';
import starter from '../data/recipes.json';
import bookNames from '../data/books.json';

let ready;

async function setUp(db) {
  const statements = schema.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
  await db.batch(statements.map((s) => db.prepare(s)));
  const { n } = await db.prepare('SELECT COUNT(*) AS n FROM recipes').first();
  if (n > 0) return ensureBooks(db);
  const insert = 'INSERT OR IGNORE INTO recipes (id, book, category, name, data, added_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)';
  for (let i = 0; i < starter.length; i += 50) {
    await db.batch(starter.slice(i, i + 50).map((r, k) => {
      const { id, addedBy, ...rest } = r;
      const at = `${rest.added || '2026-11-04'} 00:${String(Math.floor((i + k) / 60) % 60).padStart(2, '0')}:${String((i + k) % 60).padStart(2, '0')}`;
      return db.prepare(insert).bind(id, rest.book, rest.category, rest.name, JSON.stringify(rest), addedBy || '', at, at);
    }));
  }
  await ensureBooks(db);
}

// Every book named in data/books.json, plus every book that already has recipes.
// Adding a name to data/books.json and pushing creates it; nothing is ever removed here.
async function ensureBooks(db) {
  await db.batch([
    ...bookNames.map((b) => db.prepare('INSERT OR IGNORE INTO books (name) VALUES (?)').bind(b)),
    db.prepare('INSERT OR IGNORE INTO books (name) SELECT DISTINCT book FROM recipes WHERE deleted = 0'),
  ]);
}

export function ensureReady(env) {
  // Once per Worker instance; retried on the next request if it failed.
  return (ready ||= setUp(env.DB).catch((e) => { ready = null; throw e; }));
}
