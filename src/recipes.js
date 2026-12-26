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

// `ratings` (from ratingSummary) is needed only for the rating filters and the best-rated sort.
export async function searchRecipes(db, { query = '', book = '', category = '', without = [], maxMinutes = 0, limit = 25, ratings = null, minStars = 0, untested = false, sort = '' } = {}) {
  const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const all = await allRecipes(db);
  const hits = all.filter((r) => {
    if (book && r.book.toLowerCase() !== book.toLowerCase()) return false;
    if (category && r.category.toLowerCase() !== category.toLowerCase()) return false;
    if (without.some((t) => (r.contains || []).includes(t))) return false;
    if (maxMinutes && !(Number(r.total) && Number(r.total) <= maxMinutes)) return false;
    const q = ratings?.get(r.id);
    if (untested && q?.n) return false;
    if (minStars && !(q?.n && q.avg >= minStars)) return false;
    const hay = [r.name, r.source, r.category, ...(r.ingredients || []).map((i) => i.name), ...(r.notes || [])].join(' ').toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
  // Name matches first.
  const score = (r) => terms.filter((t) => r.name.toLowerCase().includes(t)).length;
  hits.sort((a, b) => score(b) - score(a));
  if (sort === 'best_rated') hits.sort((a, b) => (ratings?.get(b.id)?.avg || 0) - (ratings?.get(a.id)?.avg || 0) || (ratings?.get(b.id)?.n || 0) - (ratings?.get(a.id)?.n || 0));
  if (sort === 'newest') hits.sort((a, b) => String(b.added || '').localeCompare(String(a.added || '')));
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
    db.prepare("INSERT INTO changes (recipe_id, email, kind, reason) VALUES (?, ?, 'added', ?)").bind(id, member.email, str(input.source, 300)),
  ]);
  return { ...r, id, addedBy: member.name };
}

// `reason` says why, and who suggested it if that wasn't the person making the change.
export async function updateRecipe(db, id, changes, member, reason = '') {
  const row = await db.prepare('SELECT id, data, added_by FROM recipes WHERE id = ? AND deleted = 0').bind(id).first();
  if (!row) throw new Error(`No recipe with id "${id}".`);
  const before = JSON.parse(row.data);
  const merged = cleanRecipe({ ...before, ...changes });
  const details = describeChanges(before, merged);
  if (!details.length) throw new Error('That is the same as the recipe already says, so nothing changed.');
  await db.batch([
    db.prepare('INSERT INTO recipe_versions (recipe_id, data, edited_by) VALUES (?, ?, ?)').bind(row.id, row.data, member.name),
    db.prepare("UPDATE recipes SET book = ?, category = ?, name = ?, data = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(merged.book, merged.category, merged.name, JSON.stringify(merged), row.id),
    db.prepare('INSERT OR IGNORE INTO books (name) VALUES (?)').bind(merged.book),
    db.prepare("INSERT INTO changes (recipe_id, email, kind, reason, details) VALUES (?, ?, 'changed', ?, ?)")
      .bind(row.id, member.email, str(reason, 500), JSON.stringify(details)),
  ]);
  return { ...merged, id: row.id, addedBy: row.added_by, details };
}

// Plain-language lines saying what changed, like "flour: 135 g → 150 g".
export function describeChanges(a, b) {
  const out = [];
  const show = (v, k) => (v === '' || v == null ? '(none)' : k === 'total' || k === 'hands' ? v + ' min' : String(v));
  const labels = { name: 'Name', book: 'Book', category: 'Category', serves: 'Serves', total: 'Total time', hands: 'Hands-on time', source: 'Source' };
  for (const [k, l] of Object.entries(labels)) if ((a[k] ?? '') !== (b[k] ?? '')) out.push(`${l}: ${show(a[k], k)} → ${show(b[k], k)}`);
  const ing = (i) => [i.amount, i.name].filter(Boolean).join(' ') + (i.prep ? ', ' + i.prep : '');
  const key = (i) => (i.group || '') + '|' + i.name.toLowerCase();
  const was = new Map((a.ingredients || []).map((i) => [key(i), i]));
  const now = new Map((b.ingredients || []).map((i) => [key(i), i]));
  for (const [k, i] of now) {
    const o = was.get(k);
    if (!o) out.push(`Added ingredient: ${ing(i)}`);
    else if ((o.amount || '') !== (i.amount || '')) out.push(`${i.name}: ${o.amount || '(no amount)'} → ${i.amount || '(no amount)'}`);
    else if ((o.prep || '') !== (i.prep || '')) out.push(`${i.name}: “${o.prep || ''}” → “${i.prep || ''}”`);
  }
  for (const [k, i] of was) if (!now.has(k)) out.push(`Removed ingredient: ${ing(i)}`);
  const cut = (t) => (t.length > 140 ? t.slice(0, 137) + '…' : t);
  const ma = a.method || [], mb = b.method || [];
  for (let n = 0; n < Math.max(ma.length, mb.length); n++) {
    if (ma[n] === mb[n]) continue;
    if (mb[n] == null) out.push(`Removed step ${n + 1}`);
    else if (ma[n] == null) out.push(`Added step ${n + 1}: ${cut(mb[n])}`);
    else out.push(`Step ${n + 1} now reads: ${cut(mb[n])}`);
  }
  for (const [k, l] of [['notes', 'note'], ['gaps', 'gap']]) {
    const x = new Set(a[k] || []), y = new Set(b[k] || []);
    for (const t of y) if (!x.has(t)) out.push(`Added ${l}: ${cut(t)}`);
    for (const t of x) if (!y.has(t)) out.push(`Removed ${l}: ${cut(t)}`);
  }
  if ((a.contains || []).join() !== (b.contains || []).join()) out.push(`Contains: ${(a.contains || []).join(', ') || '(nothing listed)'} → ${(b.contains || []).join(', ') || '(nothing listed)'}`);
  return out.length > 15 ? [...out.slice(0, 14), `…and ${out.length - 14} more changes`] : out;
}

// ---------- ratings, notes and history ----------

async function names(db) {
  const { results } = await db.prepare('SELECT email, name FROM members').all();
  const map = new Map(results.map((m) => [m.email, m.name]));
  return (email) => map.get(email) || String(email).split('@')[0];
}

// Per recipe: average stars, how many people rated it, and this person's own rating.
export async function ratingSummary(db, email) {
  const { results } = await db.prepare('SELECT recipe_id, AVG(stars) AS avg, COUNT(*) AS n, MAX(CASE WHEN email = ? THEN stars END) AS mine FROM ratings GROUP BY recipe_id').bind(email || '').all();
  return new Map(results.map((r) => [r.recipe_id, { avg: Math.round(r.avg * 10) / 10, n: r.n, mine: r.mine || 0 }]));
}

export async function rateRecipe(db, id, stars, member) {
  if (!(await db.prepare('SELECT 1 FROM recipes WHERE id = ? AND deleted = 0').bind(id).first())) throw new Error(`No recipe with id "${id}".`);
  stars = Math.round(Number(stars));
  if (!stars) {
    await db.prepare('DELETE FROM ratings WHERE recipe_id = ? AND email = ?').bind(id, member.email).run();
    return { stars: 0 };
  }
  if (!(stars >= 1 && stars <= 5)) throw new Error('Stars must be 1 to 5 (or 0 to clear).');
  await db.prepare(`INSERT INTO ratings (recipe_id, email, stars) VALUES (?, ?, ?)
      ON CONFLICT(recipe_id, email) DO UPDATE SET stars = excluded.stars, updated_at = datetime('now')`).bind(id, member.email, stars).run();
  return { stars };
}

export async function addNote(db, id, text, member) {
  text = str(text, 2000);
  if (!text) throw new Error('The note is empty.');
  if (!(await db.prepare('SELECT 1 FROM recipes WHERE id = ? AND deleted = 0').bind(id).first())) throw new Error(`No recipe with id "${id}".`);
  const r = await db.prepare('INSERT INTO notes (recipe_id, email, text) VALUES (?, ?, ?) RETURNING id, created_at').bind(id, member.email, text).first();
  return { id: r.id, text, name: member.name, at: r.created_at, mine: true };
}

// Notes can be taken down by whoever wrote them, or by an admin.
export async function deleteNote(db, noteId, member) {
  const n = await db.prepare('SELECT email FROM notes WHERE id = ? AND deleted = 0').bind(noteId).first();
  if (!n) throw new Error('That note is already gone.');
  if (n.email !== member.email && !member.admin) throw new Error('Only the person who wrote a note, or an admin, can remove it.');
  await db.prepare('UPDATE notes SET deleted = 1 WHERE id = ?').bind(noteId).run();
}

// Everything the family has said and done about one recipe.
export async function activity(db, id, email) {
  const who = await names(db);
  const [r, n, c] = await db.batch([
    db.prepare('SELECT email, stars, updated_at FROM ratings WHERE recipe_id = ? ORDER BY updated_at').bind(id),
    db.prepare('SELECT id, email, text, created_at FROM notes WHERE recipe_id = ? AND deleted = 0 ORDER BY created_at DESC, id DESC').bind(id),
    db.prepare('SELECT email, kind, reason, details, at FROM changes WHERE recipe_id = ? ORDER BY at DESC, id DESC').bind(id),
  ]);
  return {
    ratings: r.results.map((x) => ({ name: who(x.email), stars: x.stars, at: x.updated_at, mine: x.email === email })),
    notes: n.results.map((x) => ({ id: x.id, name: who(x.email), text: x.text, at: x.created_at, mine: x.email === email })),
    changes: c.results.map((x) => ({ name: who(x.email), kind: x.kind, reason: x.reason, details: JSON.parse(x.details || '[]'), at: x.at })),
  };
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

// ---------- menus ----------

export async function listMenus(db) {
  const who = await names(db);
  const { results } = await db.prepare(`SELECT m.id, m.name, m.description, m.created_by, m.updated_by, m.updated_at,
      (SELECT COUNT(*) FROM menu_items i WHERE i.menu_id = m.id) AS items
      FROM menus m WHERE m.deleted = 0 ORDER BY m.updated_at DESC`).all();
  return results.map((m) => ({ id: m.id, name: m.name, description: m.description, items: m.items, createdBy: who(m.created_by), updatedBy: who(m.updated_by), updatedAt: m.updated_at }));
}

export async function getMenu(db, id) {
  const who = await names(db);
  const m = await db.prepare('SELECT * FROM menus WHERE id = ? AND deleted = 0').bind(id).first();
  if (!m) return null;
  const { results } = await db.prepare(`SELECT i.day, i.meal, i.recipe_id, i.text, i.note, r.name AS recipe_name, r.book
      FROM menu_items i LEFT JOIN recipes r ON r.id = i.recipe_id AND r.deleted = 0 WHERE i.menu_id = ? ORDER BY i.position`).bind(id).all();
  return {
    id: m.id, name: m.name, description: m.description, createdBy: who(m.created_by), updatedBy: who(m.updated_by), createdAt: m.created_at, updatedAt: m.updated_at,
    items: results.map((i) => ({ day: i.day, meal: i.meal, recipeId: i.recipe_id || '', recipeName: i.recipe_name || '', book: i.book || '', text: i.text, note: i.note, missing: !!i.recipe_id && !i.recipe_name })),
  };
}

// Create a menu, or replace an existing one's details and items. Every recipe_id must exist.
export async function saveMenu(db, input, member) {
  const name = str(input.name, 120);
  let id = str(input.id, 80);
  const items = (Array.isArray(input.items) ? input.items : []).slice(0, 200).map((i) => ({
    day: str(i.day, 60), meal: str(i.meal, 60), recipe_id: str(i.recipe_id ?? i.recipeId, 80), text: str(i.text, 200), note: str(i.note, 300),
  })).filter((i) => i.recipe_id || i.text);
  const ids = [...new Set(items.map((i) => i.recipe_id).filter(Boolean))];
  const missing = [];
  for (const rid of ids) if (!(await db.prepare('SELECT 1 FROM recipes WHERE id = ? AND deleted = 0').bind(rid).first())) missing.push(rid);
  if (missing.length) throw new Error(`No recipe with id ${missing.map((x) => `"${x}"`).join(', ')}. Use search_recipes to find the right id, or put it in as a plain "text" item.`);
  const stmts = [];
  if (id) {
    const m = await db.prepare('SELECT name, description FROM menus WHERE id = ? AND deleted = 0').bind(id).first();
    if (!m) throw new Error(`No menu with id "${id}".`);
    stmts.push(db.prepare("UPDATE menus SET name = ?, description = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(name || m.name, input.description == null ? m.description : str(input.description, 1000), member.email, id));
  } else {
    if (!name) throw new Error('Give the menu a name.');
    id = slug(name); let n = 2;
    while (await db.prepare('SELECT 1 FROM menus WHERE id = ?').bind(id).first()) id = slug(name) + '-' + n++;
    stmts.push(db.prepare('INSERT INTO menus (id, name, description, created_by, updated_by) VALUES (?, ?, ?, ?, ?)')
      .bind(id, name, str(input.description, 1000), member.email, member.email));
  }
  if (input.items != null) {
    stmts.push(db.prepare('DELETE FROM menu_items WHERE menu_id = ?').bind(id));
    items.forEach((i, n) => stmts.push(db.prepare('INSERT INTO menu_items (menu_id, position, day, meal, recipe_id, text, note) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, n, i.day, i.meal, i.recipe_id, i.text, i.note)));
  }
  await db.batch(stmts);
  return getMenu(db, id);
}

export async function deleteMenu(db, id) {
  await db.prepare("UPDATE menus SET deleted = 1, updated_at = datetime('now') WHERE id = ?").bind(id).run();
}

// ---------- what's new ----------

// The latest things the family did: recipes added or changed, notes, ratings and menus, newest first.
export async function recentActivity(db, { days = 60, limit = 20 } = {}) {
  const who = await names(db);
  const since = `-${Math.min(Math.max(Number(days) || 60, 1), 365)} days`;
  const { results } = await db.prepare(`
      SELECT * FROM (
        SELECT c.kind AS type, c.recipe_id AS id, r.name AS title, c.email, c.at, c.reason AS text, NULL AS stars
          FROM changes c JOIN recipes r ON r.id = c.recipe_id AND r.deleted = 0 WHERE c.at >= datetime('now', ?1)
        UNION ALL
        SELECT 'note', n.recipe_id, r.name, n.email, n.created_at, n.text, NULL
          FROM notes n JOIN recipes r ON r.id = n.recipe_id AND r.deleted = 0 WHERE n.deleted = 0 AND n.created_at >= datetime('now', ?1)
        UNION ALL
        SELECT 'rating', g.recipe_id, r.name, g.email, g.updated_at, NULL, g.stars
          FROM ratings g JOIN recipes r ON r.id = g.recipe_id AND r.deleted = 0 WHERE g.updated_at >= datetime('now', ?1)
        UNION ALL
        SELECT 'menu', m.id, m.name, m.updated_by, m.updated_at, NULL, NULL
          FROM menus m WHERE m.deleted = 0 AND m.updated_at >= datetime('now', ?1)
      ) ORDER BY at DESC LIMIT ?2`).bind(since, Math.min(Math.max(Number(limit) || 20, 1), 100)).all();
  return results.map((x) => ({ type: x.type, id: x.id, title: x.title, name: who(x.email), at: x.at, text: x.text || '', stars: x.stars || 0 }));
}
