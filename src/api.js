// The website's API, for signed-in family members. Recipes themselves are added and
// changed through each person's Claude; here people can rate them and leave notes.
import { accessEmail } from './access.js';
import { getMember, allRecipes, getRecipe, listMembers, saveMember, removeMember, listBooks, addBook, ratingSummary, rateRecipe, addNote, deleteNote, activity, listMenus, getMenu, recentActivity } from './recipes.js';

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

import { createShare, getShare, revokeShares } from './share.js';

// Backups live in their own module.
import { exportAll, listSnapshots, getSnapshot } from './backup.js';

// Sign out every Claude this person connected.
async function disconnectAll(env, email) {
  let cursor;
  do {
    const page = await env.OAUTH_PROVIDER.listUserGrants(email, { cursor });
    for (const g of page.items) await env.OAUTH_PROVIDER.revokeGrant(g.id, email);
    cursor = page.cursor;
  } while (cursor);
}

async function connections(env, email) {
  const page = await env.OAUTH_PROVIDER.listUserGrants(email);
  return page.items.length;
}

export async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const email = await accessEmail(request, env);
  const me = await getMember(env, email);
  if (!me) return json({ error: email ? 'Not on the family list' : 'Not signed in', email }, email ? 403 : 401);
  const m = request.method;
  // Writes must come from the site's own pages: a JSON body can't be sent cross-site without CORS.
  if (m !== 'GET' && m !== 'DELETE' && !(request.headers.get('content-type') || '').includes('application/json')) return json({ error: 'Send JSON' }, 415);
  if (m === 'DELETE' && request.headers.get('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin') return json({ error: 'Not allowed' }, 403);

  if (path === '/api/me' && m === 'GET') {
    // connected: has this person ever added the Family recipes connector to their Claude?
    let connected = false;
    try { connected = (await connections(env, me.email)) > 0; } catch {}
    return json({ ...me, connected, site: env.SITE_URL || url.origin });
  }
  if (path === '/api/recipes' && m === 'GET') {
    const [list, ratings] = await Promise.all([allRecipes(env.DB), ratingSummary(env.DB, me.email)]);
    for (const r of list) r.rating = ratings.get(r.id) || { avg: 0, n: 0, mine: 0 };
    return json(list);
  }
  if (path === '/api/books' && m === 'GET') return json(await listBooks(env.DB));
  if (path === '/api/books' && m === 'POST') {
    if (!me.admin) return json({ error: 'Only an admin can add a book' }, 403);
    try { return json(await addBook(env.DB, (await request.json()).name), 201); } catch (e) { return json({ error: e.message }, 400); }
  }
  const rid = path.match(/^\/api\/recipes\/([^/]+)$/);
  if (rid && m === 'GET') {
    const r = await getRecipe(env.DB, decodeURIComponent(rid[1]));
    return r ? json(r) : json({ error: 'Not found' }, 404);
  }
  const sh = path.match(/^\/api\/recipes\/([^/]+)\/share$/);
  if (sh) {
    const id = decodeURIComponent(sh[1]);
    try {
      if (m === 'GET') return json(await getShare(env.DB, id));
      if (m === 'POST') { await createShare(env.DB, id, me); return json(await getShare(env.DB, id), 201); }
      if (m === 'DELETE') { await revokeShares(env.DB, id); return json({ ok: true }); }
    } catch (e) { return json({ error: e.message }, 400); }
  }
  const ra = path.match(/^\/api\/recipes\/([^/]+)\/(activity|rating|notes)$/);
  if (ra) {
    const id = decodeURIComponent(ra[1]);
    try {
      if (ra[2] === 'activity' && m === 'GET') return json(await activity(env.DB, id, me.email));
      if (ra[2] === 'rating' && m === 'PUT') return json(await rateRecipe(env.DB, id, (await request.json()).stars, me));
      if (ra[2] === 'notes' && m === 'POST') return json(await addNote(env.DB, id, (await request.json()).text, me), 201);
    } catch (e) { return json({ error: e.message }, 400); }
  }
  if (path === '/api/recent' && m === 'GET') return json(await recentActivity(env.DB, { days: url.searchParams.get('days') || 60, limit: url.searchParams.get('limit') || 20 }));
  if (path === '/api/menus' && m === 'GET') return json(await listMenus(env.DB));
  const mid = path.match(/^\/api\/menus\/([^/]+)$/);
  if (mid && m === 'GET') {
    const menu = await getMenu(env.DB, decodeURIComponent(mid[1]));
    return menu ? json(menu) : json({ error: 'Not found' }, 404);
  }
  const nd = path.match(/^\/api\/notes\/(\d+)$/);
  if (nd && m === 'DELETE') {
    try { await deleteNote(env.DB, Number(nd[1]), me); return json({ ok: true }); } catch (e) { return json({ error: e.message }, 400); }
  }

  // ---- admin: backups ----
  if (path.startsWith('/api/backups') && m === 'GET') {
    if (!me.admin) return json({ error: 'Only an admin can download backups' }, 403);
    const file = (body, day) => new Response(body, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="family-recipes-${day}.json"` } });
    if (path === '/api/backups') return json(await listSnapshots(env));
    if (path === '/api/backups/now') return file(JSON.stringify(await exportAll(env.DB)), new Date().toISOString().slice(0, 10));
    const day = path.slice('/api/backups/'.length);
    const body = await getSnapshot(env, day);
    return body ? file(body, day) : json({ error: 'No backup for that day' }, 404);
  }

  // ---- admin: the family list ----
  if (path.startsWith('/api/members')) {
    if (!me.admin) return json({ error: 'Only an admin can manage the family list' }, 403);
    if (path === '/api/members' && m === 'GET') {
      const list = await listMembers(env.DB);
      for (const p of list) p.claudes = p.active ? await connections(env, p.email) : 0;
      return json(list);
    }
    if (path === '/api/members' && m === 'POST') {
      try { return json(await saveMember(env.DB, await request.json()), 201); } catch (e) { return json({ error: e.message }, 400); }
    }
    const pm = path.match(/^\/api\/members\/([^/]+)(\/claudes)?$/);
    if (pm && m === 'DELETE') {
      const who = decodeURIComponent(pm[1]).toLowerCase();
      if (!pm[2]) await removeMember(env.DB, who);
      await disconnectAll(env, who);
      return json({ ok: true });
    }
  }
  return json({ error: 'Not found' }, 404);
}
