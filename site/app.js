// Family recipe book front end.
// Live mode: reads the site's own /api (served by the Worker, behind Cloudflare Access).
// Preview mode (no /api available): reads data/recipes.json and keeps the family list in this browser.
// Recipes are never added here: each person's Claude adds them through the Family recipes connector.
{
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PAGE = 60;
  const LS = 'family-recipes-preview';

  const state = { live: false, me: null, recipes: [], bookList: [], book: '', cat: '', shown: PAGE, listY: 0 };

  // ---------- data ----------
  const local = {
    read() { try { return JSON.parse(localStorage.getItem(LS)) || { people: [] }; } catch { return { people: [] }; } },
    write(d) { try { localStorage.setItem(LS, JSON.stringify(d)); } catch {} },
  };

  async function getJSON(url, opts) {
    const r = await fetch(url, opts);
    const type = r.headers.get('content-type') || '';
    if (!type.includes('json')) throw new Error(r.status);
    const body = await r.json();
    if (!r.ok) throw new Error(body.error || r.status);
    return body;
  }

  const api = {
    async init() {
      try { state.me = await getJSON('api/me'); state.live = true; } catch { state.live = false; }
    },
    load: () => getJSON(state.live ? 'api/recipes' : 'data/recipes.json'),
    async books() {
      if (state.live) return (await getJSON('api/books')).map((b) => b.name);
      return [...new Set([...(await getJSON('data/books.json').catch(() => [])), ...local.read().books || []])];
    },
    async addBook(name) {
      if (state.live) return getJSON('api/books', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
      const d = local.read(); d.books = [...(d.books || []), name]; local.write(d);
    },
    async people() {
      if (state.live) return getJSON('api/members');
      return local.read().people;
    },
    async addPerson(p) {
      if (state.live) return getJSON('api/members', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p) });
      const d = local.read();
      d.people = d.people.filter((x) => x.email !== p.email);
      d.people.push({ ...p, active: true, claudes: 0 });
      local.write(d);
    },
    async removePerson(email) {
      if (state.live) return getJSON('api/members/' + encodeURIComponent(email), { method: 'DELETE' });
      const d = local.read();
      d.people = d.people.map((x) => (x.email === email ? { ...x, active: false, claudes: 0 } : x));
      local.write(d);
    },
  };

  // ---------- helpers ----------
  const mins = (m) => { m = Number(m); if (!m) return ''; return m < 60 ? m + ' min' : Math.floor(m / 60) + ' hr' + (m % 60 ? ' ' + (m % 60) + ' min' : ''); };
  const books = () => [...new Set([...state.bookList, ...state.recipes.map((r) => r.book)])];
  const haystack = (r) => (r._h ||= [r.name, r.source, r.category, ...r.ingredients.map((i) => i.name)].join(' ').toLowerCase());
  const siteUrl = () => (state.live ? (state.me.site || location.origin) : 'https://recipes.your-family-address.net').replace(/\/$/, '');

  function filtered() {
    const q = $('q').value.trim().toLowerCase();
    const words = q ? q.split(/\s+/) : [];
    const ng = $('f-gluten').checked, nd = $('f-dairy').checked;
    let list = state.recipes.filter((r) =>
      (!state.book || r.book === state.book) &&
      (!state.cat || r.category === state.cat) &&
      (!ng || !r.contains.includes('gluten')) &&
      (!nd || !r.contains.includes('dairy')) &&
      words.every((w) => haystack(r).includes(w)));
    const s = $('sort').value;
    if (s === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
    if (s === 'new') list = [...list].sort((a, b) => (b.added || '').localeCompare(a.added || ''));
    if (s === 'quick') list = [...list].sort((a, b) => (Number(a.total) || 9999) - (Number(b.total) || 9999));
    return list;
  }

  // ---------- list ----------
  function renderBooks() {
    const all = [['', 'All books'], ...books().map((b) => [b, b])];
    const n = (b) => (b ? state.recipes.filter((r) => r.book === b).length : state.recipes.length);
    $('books').innerHTML = all.map(([v, l]) => `<button role="tab" data-book="${esc(v)}" aria-selected="${state.book === v}">${esc(l)}<small>${n(v)}</small></button>`).join('');
  }
  function renderCats() {
    const inBook = state.recipes.filter((r) => !state.book || r.book === state.book);
    const counts = {};
    for (const r of inBook) counts[r.category] = (counts[r.category] || 0) + 1;
    const cats = Object.keys(counts).sort();
    if (state.cat && !counts[state.cat]) state.cat = '';
    $('cats').innerHTML = [`<button data-cat="" aria-pressed="${!state.cat}">All<small>${inBook.length}</small></button>`,
      ...cats.map((c) => `<button data-cat="${esc(c)}" aria-pressed="${state.cat === c}">${esc(c)}<small>${counts[c]}</small></button>`)].join('');
  }
  function card(r) {
    return `<a class="card rcard" href="#r-${esc(r.id)}">
      <span class="eyebrow">${esc(state.book ? r.category : r.book + ' · ' + r.category)}</span>
      <h3>${esc(r.name)}</h3>
      <div class="meta">
        ${r.total ? `<span>${esc(mins(r.total))}</span>` : ''}
        ${r.serves ? `<span>Serves ${esc(r.serves)}</span>` : ''}
        ${r.contains.map((t) => `<span class="pill">${t === 'gluten' ? 'Gluten' : 'Dairy'}</span>`).join('')}
      </div></a>`;
  }
  function renderList() {
    renderCats();
    const list = filtered();
    $('result-line').textContent = list.length === 1 ? '1 recipe' : list.length + ' recipes';
    const emptyBook = state.book && !state.recipes.some((r) => r.book === state.book);
    $('grid').innerHTML = list.slice(0, state.shown).map(card).join('') || (emptyBook
      ? `<div class="card empty"><h3>No recipes in ${esc(state.book)} yet</h3><p class="hint">Recipes arrive here when someone’s Claude saves them to this book. <a href="#connect">Connect your Claude</a>.</p></div>`
      : '<div class="card empty"><h3>No recipes match</h3><p class="hint">Try fewer words or another filter, or <a href="#connect">ask your Claude to add it</a>.</p></div>');
    $('more').hidden = list.length <= state.shown;
  }

  // ---------- one recipe ----------
  function renderRecipe(id) {
    const r = state.recipes.find((x) => x.id === id);
    const v = $('view-recipe');
    if (!r) { v.innerHTML = '<a class="back" href="#">← All recipes</a><p>That recipe isn’t here.</p>'; return; }
    const ings = r.ingredients.map((i, n) => {
      const g = i.group && i.group !== r.ingredients[n - 1]?.group ? `<li class="grp">${esc(i.group)}</li>` : '';
      return g + `<li><span class="amt">${esc(i.amount || '')}</span>${esc(i.name)}${i.prep ? `<span class="prep">, ${esc(i.prep)}</span>` : ''}</li>`;
    }).join('');
    const list = (title, arr) => arr?.length ? `<div class="box"><h4>${title}</h4><ul>${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '';
    v.innerHTML = `
      <a class="back" href="#">← All recipes</a>
      <div class="r-head">
        <span class="eyebrow">${esc(r.book)} · ${esc(r.category)}</span>
        <h2>${esc(r.name)}</h2>
        ${r.source || r.addedBy ? `<div class="meta">${[r.source && 'From ' + esc(r.source), r.addedBy && 'Added by ' + esc(r.addedBy)].filter(Boolean).join(' · ')}</div>` : ''}
      </div>
      <div class="r-facts card">
        ${r.total ? `<div><b>${esc(mins(r.total))}</b>total</div>` : ''}
        ${r.hands ? `<div><b>${esc(mins(r.hands))}</b>hands-on</div>` : ''}
        ${r.serves ? `<div><b>${esc(r.serves)}</b>serves</div>` : ''}
        ${r.contains.length ? `<div><b>${r.contains.map((t) => (t === 'gluten' ? 'Gluten' : 'Dairy')).join(', ')}</b>contains</div>` : ''}
      </div>
      <div class="r-body">
        <div class="card"><h3>Ingredients</h3><ul class="ings">${ings}</ul></div>
        <div class="card"><h3>Steps</h3><ol class="steps">${r.method.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
          ${list('Notes', r.notes)}${list('Gaps in the original', r.gaps)}</div>
      </div>
      <div class="r-actions">
        <button class="btn" id="print">Print recipe</button>
        <span class="hint">To change this recipe, ask your Claude, like “In the family book, add a note to ${esc(r.name)}…”</span>
        <span class="err" id="r-msg"></span>
      </div>`;
    $('print').onclick = () => { try { window.print(); } catch { $('r-msg').textContent = 'Printing works on the real site.'; } };
  }

  // ---------- connect ----------
  function renderConnect() {
    $('mcp-url').textContent = siteUrl() + '/mcp';
  }
  $('copy-url').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('mcp-url').textContent); $('copy-url').textContent = 'Copied'; setTimeout(() => ($('copy-url').textContent = 'Copy address'), 2000); }
    catch { $('copy-url').textContent = 'Select and copy it'; }
  });

  // ---------- family list ----------
  async function renderPeople() {
    $('book-list').innerHTML = books().map((b) => `<option value="${esc(b)}">`).join('');
    $('b-current').textContent = books().join(' · ');
    let rows = [];
    try { rows = await api.people(); } catch (e) { $('p-err').textContent = e.message; }
    $('p-rows').innerHTML = rows.map((p) => `<tr>
      <td data-l="Name">${esc(p.name)}${p.admin ? ' <span class="pill">Admin</span>' : ''}</td><td data-l="Email">${esc(p.email)}</td>
      <td data-l="Household">${esc(p.household)}</td><td data-l="Book">${esc(p.book)}</td>
      <td data-l="Claudes" class="num">${p.active ? esc(p.claudes ?? 0) : ''}</td>
      <td data-l="">${p.active ? `<button class="btn btn-danger btn-sm" data-remove="${esc(p.email)}">Remove</button>` : '<span class="hint">Removed</span>'}</td></tr>`).join('')
      || '<tr><td colspan="6" class="hint">Nobody yet. Admins named in the site settings can always sign in.</td></tr>';
  }
  $('p-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('p-err').textContent = '';
    try {
      await api.addPerson({ email: $('p-email').value.trim().toLowerCase(), name: $('p-name').value.trim(), household: $('p-household').value.trim(), book: $('p-book').value.trim(), admin: $('p-admin').checked });
      $('p-form').reset();
      renderPeople();
    } catch (err) { $('p-err').textContent = err.message; }
  });
  $('b-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('b-name').value.trim();
    if (!name) return;
    try { await api.addBook(name); state.bookList = await api.books(); $('b-form').reset(); renderBooks(); renderPeople(); }
    catch (err) { $('b-err').textContent = err.message; }
  });
  $('p-rows').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-remove]');
    if (!b) return;
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'Press again to remove'; return; }
    await api.removePerson(b.dataset.remove);
    renderPeople();
  });

  // ---------- routing ----------
  function show(view) {
    for (const v of ['list', 'recipe', 'connect', 'people']) $('view-' + v).hidden = v !== view;
    $('hero').hidden = view !== 'list';
    document.body.classList.toggle('has-hero', view === 'list');
  }
  function route() {
    renderBooks();
    const h = decodeURIComponent(location.hash.slice(1));
    if (!$('view-list').hidden && h) state.listY = scrollY;
    if (h.startsWith('r-')) { show('recipe'); renderRecipe(h.slice(2)); scrollTo(0, 0); }
    else if (h === 'connect') { show('connect'); renderConnect(); scrollTo(0, 0); }
    else if (h === 'people') { show('people'); renderPeople(); scrollTo(0, 0); }
    else { show('list'); renderList(); requestAnimationFrame(() => scrollTo(0, state.listY)); }
  }

  // ---------- events ----------
  $('books').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; state.book = b.dataset.book; state.cat = ''; state.shown = PAGE; if (location.hash) location.hash = ''; else route(); });
  $('cats').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; state.cat = b.dataset.cat; state.shown = PAGE; renderList(); });
  for (const id of ['f-gluten', 'f-dairy', 'sort']) $(id).addEventListener('change', () => { state.shown = PAGE; renderList(); });
  $('q').addEventListener('input', () => { state.shown = PAGE; if (location.hash) { state.listY = 0; location.hash = ''; } else renderList(); });
  $('more').addEventListener('click', () => { state.shown += PAGE; renderList(); });
  addEventListener('hashchange', route);

  // ---------- start ----------
  (async () => {
    $('grid').innerHTML = '<p>Loading recipes…</p>';
    await api.init();
    $('preview-banner').hidden = state.live;
    $('nav-people').hidden = state.live && !state.me?.admin;
    $('who').textContent = state.live ? 'Signed in as ' + (state.me.name || state.me.email) : '';
    try {
      [state.recipes, state.bookList] = await Promise.all([api.load(), api.books().catch(() => [])]);
      $('count-line').textContent = state.recipes.length + ' family recipes, one place to find them';
    } catch {
      $('grid').innerHTML = '<p class="err">Couldn’t load the recipes. Try reloading.</p>';
      return;
    }
    route();
  })();
}
