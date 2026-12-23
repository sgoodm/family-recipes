// The website's API, for signed-in family members. Read-only for recipes:
// recipes are added and changed through each person's Claude.
import { accessEmail } from './access.js';
import { getMember, allRecipes, getRecipe, listMembers, saveMember, removeMember, listBooks, addBook } from './recipes.js';

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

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

  if (path === '/api/me' && m === 'GET') return json({ ...me, site: env.SITE_URL || url.origin });
  if (path === '/api/recipes' && m === 'GET') return json(await allRecipes(env.DB));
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
