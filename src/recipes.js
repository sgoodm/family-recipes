// Recipes and members in D1. Shared by the website API and the Claude connector.

const str = (v, max = 500) => (v == null ? '' : String(v).slice(0, max).trim());
const strList = (a, max = 2000) => (Array.isArray(a) ? a.map((x) => str(x, max)).filter(Boolean).slice(0, 80) : []);

export const slug = (s) =>
  String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 70) || 'recipe';

const words = (s) => slug(s).split('-').filter((w) => w.length > 2 && !['the', 'and', 'with'].includes(w));

// Accept only the fields the book uses, with sane sizes. Throws with a message Claude can act on.
export function cleanRecipe(r) {
  if (!r || typeof r !== 'object') throw new Error('No recipe was sent.');
  const out = {
    name: str(r.name, 200), book: str(r.book, 80), category: str(r.category, 80),
    serves: str(r.serves, 60), total: Number(r.total) || null, hands: Number(r.hands) || null,
    ingredients: (Array.isArray(r.ingredients) ? r.ingredients : []).slice(0, 150).map((i) => {
      const o = typeof i === 'string' ? { name: str(i, 300) } : { amount: str(i.amount, 80), name: str(i.name, 300), prep: str(i.prep, 300), group: str(i.group, 80) };
      for (const k of Object.keys(o)) if (!o[k]) delete o[k];
      return o;
    }).filter((i) => i.name),
    method: strList(r.method), notes: strList(r.notes), gaps: strList(r.gaps),
    contains: [...new Set(strList(r.contains, 20).map((t) => t.toLowerCase()))].filter((t) => t === 'gluten' || t === 'dairy'),
    source: str(r.source, 300), added: str(r.added, 10),
  };
  const missing = ['name', 'book', 'category'].filter((k) => !out[k]);
  if (missing.length) throw new Error(`Missing ${missing.join(', ')}.`);
  if (!out.ingredients.length) throw new Error('A recipe needs at least one ingredient.');
  if (!out.method.length) throw new Error('A recipe needs at least one step in "method".');
  return out;
}

const toRecipe = (row) => ({ ...JSON.parse(row.data), id: row.id, addedBy: row.added_by, updatedAt: row.updated_at });

export async function allRecipes(db) {
  const { results } = await db.prepare('SELECT id, data, added_by, updated_at FROM recipes WHERE deleted = 0 ORDER BY created_at, rowid').all();
  return results.map(toRecipe);
}

export async function getRecipe(db, id) {
  const row = await db.prepare('SELECT id, data, added_by, updated_at FROM recipes WHERE id = ? AND deleted = 0').bind(id).first();
  return row ? toRecipe(row) : null;
}

export async function searchRecipes(db, { query = '', book = '', category = '', without = [], maxMinutes = 0, limit = 25 } = {}) {
  const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const all = await allRecipes(db);
  const hits = all.filter((r) => {
    if (book && r.book.toLowerCase() !== book.toLowerCase()) return false;
    if (category && r.category.toLowerCase() !== category.toLowerCase()) return false;
    if (without.some((t) => (r.contains || []).includes(t))) return false;
    if (maxMinutes && !(Number(r.total) && Number(r.total) <= maxMinutes)) return false;
    const hay = [r.name, r.source, r.category, ...(r.ingredients || []).map((i) => i.name), ...(r.notes || [])].join(' ').toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
  // Name matches first.
  const score = (r) => terms.filter((t) => r.name.toLowerCase().includes(t)).length;
  hits.sort((a, b) => score(b) - score(a));
  return { total: hits.length, recipes: hits.slice(0, Math.min(Math.max(limit, 1), 100)) };
}

// Every book, with how many recipes it holds (0 for a new book).
export async function listBooks(db) {
  const { results } = await db.prepare(`SELECT b.name, COUNT(r.id) AS count FROM books b
      LEFT JOIN recipes r ON r.book = b.name AND r.deleted = 0 GROUP BY b.name ORDER BY b.rowid`).all();
  return results;
}

export async function addBook(db, name) {
  name = str(name, 80);
  if (!name) throw new Error('Name the book.');
  await db.prepare('INSERT OR IGNORE INTO books (name) VALUES (?)').bind(name).run();
  return { name };
}

export async function catalogue(db) {
  const { results } = await db.prepare('SELECT book, category, COUNT(*) AS n FROM recipes WHERE deleted = 0 GROUP BY book, category ORDER BY book, category').all();
  return results;
}

// Recipes whose names share most of their words with this one.
export async function similarNames(db, name) {
  const mine = new Set(words(name));
  if (!mine.size) return [];
  const { results } = await db.prepare('SELECT id, name, book FROM recipes WHERE deleted = 0').all();
  return results.filter((r) => {
    const theirs = words(r.name);
    const shared = theirs.filter((w) => mine.has(w)).length;
    return shared >= Math.max(1, Math.ceil(Math.max(mine.size, theirs.length) * 0.6));
  });
}

export async function addRecipe(db, input, member) {
  const r = cleanRecipe(input);
  r.added ||= new Date().toISOString().slice(0, 10);
  let id = slug(r.name), n = 2;
  while (await db.prepare('SELECT 1 FROM recipes WHERE id = ?').bind(id).first()) id = slug(r.name) + '-' + n++;
  await db.batch([
    db.prepare('INSERT INTO recipes (id, book, category, name, data, added_by) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, r.book, r.category, r.name, JSON.stringify(r), member.name),
    db.prepare('INSERT OR IGNORE INTO books (name) VALUES (?)').bind(r.book),
  ]);
  return { ...r, id, addedBy: member.name };
}

export async function updateRecipe(db, id, changes, member) {
  const row = await db.prepare('SELECT id, data, added_by FROM recipes WHERE id = ? AND deleted = 0').bind(id).first();
  if (!row) throw new Error(`No recipe with id "${id}".`);
  const merged = cleanRecipe({ ...JSON.parse(row.data), ...changes });
  await db.batch([
    db.prepare('INSERT INTO recipe_versions (recipe_id, data, edited_by) VALUES (?, ?, ?)').bind(row.id, row.data, member.name),
    db.prepare("UPDATE recipes SET book = ?, category = ?, name = ?, data = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(merged.book, merged.category, merged.name, JSON.stringify(merged), row.id),
    db.prepare('INSERT OR IGNORE INTO books (name) VALUES (?)').bind(merged.book),
  ]);
  return { ...merged, id: row.id, addedBy: row.added_by };
}

// ---------- members (the invite list) ----------

const adminList = (env) => (env.ADMIN_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);

// The active member for this email, or null. Emails in ADMIN_EMAILS are always admins and always members.
export async function getMember(env, email) {
  if (!email) return null;
  email = email.toLowerCase();
  const row = await env.DB.prepare('SELECT email, name, household, book, admin FROM members WHERE email = ? AND active = 1').bind(email).first();
  const isBootstrapAdmin = adminList(env).includes(email);
  if (!row && !isBootstrapAdmin) return null;
  return {
    email,
    name: row?.name || email.split('@')[0],
    household: row?.household || '',
    book: row?.book || '',
    admin: isBootstrapAdmin || !!row?.admin,
  };
}

export async function listMembers(db) {
  const { results } = await db.prepare('SELECT email, name, household, book, admin, active, added_at AS addedAt FROM members ORDER BY active DESC, household, name').all();
  return results.map((m) => ({ ...m, admin: !!m.admin, active: !!m.active }));
}

export async function saveMember(db, m) {
  const email = str(m.email, 200).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('That email address doesn’t look right.');
  const name = str(m.name, 80) || email.split('@')[0];
  await db.prepare(`INSERT INTO members (email, name, household, book, admin, active) VALUES (?, ?, ?, ?, ?, 1)
      ON CONFLICT(email) DO UPDATE SET name = excluded.name, household = excluded.household, book = excluded.book, admin = excluded.admin, active = 1`)
    .bind(email, name, str(m.household, 80), str(m.book, 80), m.admin ? 1 : 0).run();
  return { email, name };
}

export async function removeMember(db, email) {
  await db.prepare('UPDATE members SET active = 0 WHERE email = ?').bind(String(email).toLowerCase()).run();
}
