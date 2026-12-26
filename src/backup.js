// Backups that need no terminal: once a day the Worker saves a full copy of the
// database as JSON, kept for 35 days, and admins can download any copy (or a fresh
// one) from the Family list page. Cloudflare's own D1 Time Travel also keeps 7 days,
// but restoring from it needs the command line.
const TABLES = ['recipes', 'recipe_versions', 'members', 'books', 'ratings', 'notes', 'changes', 'menus', 'menu_items', 'shares'];
const KEEP_DAYS = 35;
const PREFIX = 'backup:'; // stored beside the connector's sign-in records, under its own prefix

export async function exportAll(db) {
  const out = { exportedAt: new Date().toISOString(), tables: {} };
  const results = await db.batch(TABLES.map((t) => db.prepare(`SELECT * FROM ${t}`)));
  TABLES.forEach((t, i) => { out.tables[t] = results[i].results; });
  return out;
}

export async function saveSnapshot(env) {
  const data = JSON.stringify(await exportAll(env.DB));
  const day = new Date().toISOString().slice(0, 10);
  await env.OAUTH_KV.put(PREFIX + day, data, { expirationTtl: KEEP_DAYS * 86400, metadata: { bytes: data.length } });
  return day;
}

export async function listSnapshots(env) {
  const { keys } = await env.OAUTH_KV.list({ prefix: PREFIX });
  return keys.map((k) => ({ day: k.name.slice(PREFIX.length), bytes: k.metadata?.bytes || 0 })).sort((a, b) => b.day.localeCompare(a.day));
}

export async function getSnapshot(env, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  return env.OAUTH_KV.get(PREFIX + day);
}
