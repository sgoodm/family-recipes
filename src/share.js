// Share links: a family member can make a link that opens ONE recipe for someone outside
// the family, without signing in. The page shows only the recipe and the notes that
// belong to it, never who added it, ratings, or the comments family members left on the site) and stops working as soon as the link is turned off.
// Cloudflare Access must let /s/* through (a public path, like /mcp); see the README.
import { getRecipe } from './recipes.js';

const newToken = () => {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

// One live link per recipe: sharing again returns the same link.
export async function createShare(db, recipeId, me) {
  if (!(await getRecipe(db, recipeId))) throw new Error('No such recipe');
  const live = await db.prepare('SELECT token, created_by, created_at FROM shares WHERE recipe_id = ? AND revoked = 0').bind(recipeId).first();
  if (live) return live;
  const token = newToken();
  await db.prepare('INSERT INTO shares (token, recipe_id, created_by) VALUES (?, ?, ?)').bind(token, recipeId, me.email).run();
  return { token, created_by: me.email, created_at: new Date().toISOString().slice(0, 19).replace('T', ' ') };
}

export async function getShare(db, recipeId) {
  return db.prepare(`SELECT s.token, s.created_at, COALESCE(m.name, s.created_by) AS by FROM shares s
    LEFT JOIN members m ON m.email = s.created_by WHERE s.recipe_id = ? AND s.revoked = 0`).bind(recipeId).first();
}

// Any family member can turn a link off.
export async function revokeShares(db, recipeId) {
  await db.prepare('UPDATE shares SET revoked = 1 WHERE recipe_id = ? AND revoked = 0').bind(recipeId).run();
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const mins = (m) => (m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);

const page = (title, body, status = 200) => new Response(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<style>
:root { color-scheme: light dark; --bg: #f3f5f4; --card: #fff; --fg: #00231b; --muted: #495965; --line: #d8dcdb; --gold: #b79257; --eyebrow: #806536; --hero: #00231b; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1714; --card: #15211d; --fg: #e9efec; --muted: #a9b6b1; --line: #2a3833; --eyebrow: #c9aa76; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 1.0625rem/1.6 "Barlow", "Helvetica Neue", Arial, sans-serif; }
header { background: var(--hero); color: #fcfbfa; border-bottom: 3px solid var(--gold); padding: 14px 20px; font: 600 1.0625rem "Avenir Next", Avenir, "Helvetica Neue", Arial, sans-serif; }
main { max-width: 880px; margin: 0 auto; padding: 24px 20px 48px; }
h1, h2 { font-family: "Avenir Next", Avenir, "Helvetica Neue", Arial, sans-serif; line-height: 1.2; }
h1 { font-size: 2rem; margin: 4px 0 12px; }
h2 { font-size: 1.25rem; margin: 0 0 12px; }
.eyebrow { color: var(--eyebrow); font-size: .875rem; font-weight: 600; }
.facts { display: flex; flex-wrap: wrap; gap: 8px 28px; color: var(--muted); margin-bottom: 20px; }
.facts b { color: var(--fg); }
.cols { display: grid; grid-template-columns: 1fr 1.4fr; gap: 20px; }
@media (max-width: 680px) { .cols { grid-template-columns: 1fr; } h1 { font-size: 1.625rem; } }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 20px; }
ul, ol { margin: 0; padding-left: 1.2em; } li { margin: 0 0 8px; }
.grp { list-style: none; margin: 12px 0 6px -1.2em; font-weight: 600; color: var(--eyebrow); }
.amt { font-weight: 600; margin-right: .35em; } .prep { color: var(--muted); }
.box { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--line); }
footer { color: var(--muted); font-size: .875rem; margin-top: 28px; }
button { font: inherit; font-size: .9375rem; padding: 6px 14px; border-radius: 6px; border: 1px solid var(--line); background: var(--card); color: var(--fg); cursor: pointer; }
@media print { header, button { display: none; } body { background: #fff; color: #000; } .card { border: 0; padding: 0; } }
</style></head><body><header>Shared from a family recipe book</header><main>${body}</main></body></html>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:" } });

export async function sharePage(db, token) {
  const gone = () => page('Link turned off', '<h1>This link isn’t available</h1><p>The family turned this link off, or it was copied wrong. Ask whoever sent it for a new one.</p>', 404);
  if (!/^[\w-]{16,40}$/.test(token)) return gone();
  const s = await db.prepare('SELECT recipe_id FROM shares WHERE token = ? AND revoked = 0').bind(token).first();
  const r = s && (await getRecipe(db, s.recipe_id));
  if (!r) return gone();
  const ings = (r.ingredients || []).map((i, n, a) => (i.group && i.group !== a[n - 1]?.group ? `<li class="grp">${esc(i.group)}</li>` : '')
    + `<li>${i.amount ? `<span class="amt">${esc(i.amount)}</span>` : ''}${esc(i.name)}${i.prep ? `<span class="prep">, ${esc(i.prep)}</span>` : ''}</li>`).join('');
  const facts = [r.total && `<span><b>${esc(mins(r.total))}</b> total</span>`, r.hands && `<span><b>${esc(mins(r.hands))}</b> hands-on</span>`,
    r.serves && `<span>Serves <b>${esc(r.serves)}</b></span>`, r.contains?.length && `<span>Contains <b>${esc(r.contains.join(', '))}</b></span>`].filter(Boolean).join('');
  return page(r.name, `
    <span class="eyebrow">${esc(r.category)}</span>
    <h1>${esc(r.name)}</h1>
    <div class="facts">${facts}${r.source ? `<span>From ${esc(r.source)}</span>` : ''}</div>
    <div class="cols">
      <div class="card"><h2>Ingredients</h2><ul>${ings}</ul></div>
      <div class="card"><h2>Steps</h2><ol>${(r.method || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
        ${r.notes?.length ? `<div class="box"><h2>Notes on the recipe</h2><ul>${r.notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}</div>
    </div>
    <footer><button type="button" onclick="print()">Print</button></footer>`);
}
