// Family recipe book front end.
// Live mode: reads the site's own /api (served by the Worker, behind Cloudflare Access).
// Preview mode (no /api available): reads data/recipes.json and keeps the family list in this browser.
// Recipes are never added here: each person's Claude adds them through the Family recipes connector.
{
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PAGE = 60;
  const LS = 'family-recipes-preview';

  const state = { live: false, me: null, recipes: [], bookList: [], menus: [], book: '', cat: '', shown: PAGE, listY: 0 };

  // ---------- data ----------
  const local = {
    read() { try { return { people: [], ratings: {}, notes: {}, ...JSON.parse(localStorage.getItem(LS)) }; } catch { return { people: [], ratings: {}, notes: {} }; } },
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

  const send = (url, method, body) => getJSON(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const api = {
    async init() {
      try { state.me = await getJSON('api/me'); state.live = true; } catch { state.live = false; }
    },
    async load() {
      if (state.live) return getJSON('api/recipes');
      const list = await getJSON('data/recipes.json'), mine = local.read().ratings;
      for (const r of list) r.rating = mine[r.id] ? { avg: mine[r.id], n: 1, mine: mine[r.id] } : { avg: 0, n: 0, mine: 0 };
      return list;
    },
    async activity(id) {
      if (state.live) return getJSON('api/recipes/' + encodeURIComponent(id) + '/activity');
      const d = local.read(), me = 'Preview visitor';
      return { ratings: d.ratings[id] ? [{ name: me, stars: d.ratings[id], mine: true }] : [], notes: d.notes[id] || [], changes: [] };
    },
    async rate(id, stars) {
      if (state.live) return send('api/recipes/' + encodeURIComponent(id) + '/rating', 'PUT', { stars });
      const d = local.read(); if (stars) d.ratings[id] = stars; else delete d.ratings[id]; local.write(d);
    },
    async addNote(id, text) {
      if (state.live) return send('api/recipes/' + encodeURIComponent(id) + '/notes', 'POST', { text });
      const d = local.read(); (d.notes[id] ||= []).unshift({ id: Date.now(), name: 'Preview visitor', text, at: new Date().toISOString().slice(0, 19).replace('T', ' '), mine: true }); local.write(d);
    },
    async deleteNote(id, noteId) {
      if (state.live) return getJSON('api/notes/' + noteId, { method: 'DELETE' });
      const d = local.read(); d.notes[id] = (d.notes[id] || []).filter((n) => n.id !== noteId); local.write(d);
    },
    async menus() {
      if (state.live) return getJSON('api/menus');
      return (await getJSON('data/menus.json').catch(() => [])).map((m) => ({ ...m, items: m.items.length }));
    },
    async menu(id) {
      if (state.live) return getJSON('api/menus/' + encodeURIComponent(id));
      const m = (await getJSON('data/menus.json').catch(() => [])).find((x) => x.id === id);
      if (!m) throw new Error('Not found');
      return { ...m, items: m.items.map((i) => { const r = state.recipes.find((x) => x.id === i.recipeId); return { ...i, recipeName: r?.name || '', missing: !!i.recipeId && !r }; }) };
    },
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
  const when = (at) => { const d = new Date(String(at).replace(' ', 'T') + (String(at).includes('Z') ? '' : 'Z')); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); };
  const starRow = (n) => `<span class="stars" aria-label="${n} of 5 stars">${'★'.repeat(n)}<span class="off">${'★'.repeat(5 - n)}</span></span>`;
  const ratingBadge = (q) => (q?.n ? `<span class="score" title="${q.n} ${q.n === 1 ? 'rating' : 'ratings'}">★ ${q.avg}<small>(${q.n})</small></span>` : '<span class="pill pill-new">Untested</span>');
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
    if (s === 'rated') list = [...list].sort((a, b) => (b.rating?.avg || 0) - (a.rating?.avg || 0) || (b.rating?.n || 0) - (a.rating?.n || 0));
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
        ${ratingBadge(r.rating)}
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
      <div class="r-sheet">
      <div class="r-head">
        <span class="eyebrow">${esc(r.book)} · ${esc(r.category)}</span>
        <h2>${esc(r.name)}</h2>
        <div class="meta">${[ratingBadge(r.rating), r.source && 'From ' + esc(r.source), r.addedBy && 'Added by ' + esc(r.addedBy)].filter(Boolean).join('<span class="dot"> · </span>')}</div>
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
      </div>
      <div class="r-actions">
        <button class="btn" data-print>Print</button>
        <span class="hint">To change the recipe itself, ask your Claude and say what to change and who suggested it, like “Mike says this needs 150 g of flour, not 135.” The change shows below with your name.</span>
      </div>
      <div class="r-family">
        <div class="card panel">
          <h3>Family ratings</h3>
          <div id="rt-list"><p class="hint">Loading…</p></div>
          <div class="rate">
            <span class="rate-label" id="rt-label">Your rating</span>
            <div class="rate-stars" role="group" aria-labelledby="rt-label">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-stars="${n}" aria-label="${n} star${n > 1 ? 's' : ''}" aria-pressed="${n <= (r.rating?.mine || 0)}">★</button>`).join('')}</div>
            <button type="button" class="linkish" id="rt-clear"${r.rating?.mine ? '' : ' hidden'}>Clear</button>
          </div>
        </div>
        <div class="card panel">
          <h3>Notes and changes</h3>
          <form id="n-form" class="n-form">
            <label class="sr" for="n-text">Add a note</label>
            <textarea id="n-text" rows="2" maxlength="2000" placeholder="Add a note for the family, like “Doubled it for 8, worked great”"></textarea>
            <button class="btn btn-primary btn-sm" type="submit">Add note</button>
          </form>
          <p class="err" id="n-err" aria-live="polite"></p>
          <ul class="timeline" id="tl"></ul>
        </div>
      </div>`;
    loadActivity(r);
  }

  async function loadActivity(r) {
    let a;
    try { a = await api.activity(r.id); } catch (e) { $('rt-list').innerHTML = `<p class="err">Couldn’t load ratings and notes (${esc(e.message)}).</p>`; return; }
    if (!$('rt-list') || location.hash !== '#r-' + r.id) return;
    $('rt-list').innerHTML = a.ratings.length
      ? `<ul class="rt-rows">${a.ratings.map((x) => `<li><span>${esc(x.name)}${x.mine ? ' <span class="hint">(you)</span>' : ''}</span>${starRow(x.stars)}</li>`).join('')}</ul>`
      : '<p class="untested"><span class="pill pill-new">Untested</span> Nobody has rated this yet. Made it? Rate it below.</p>';
    const items = [
      ...a.notes.map((n) => ({ at: n.at, html: `<li class="tl-note"><div class="tl-head"><b>${esc(n.name)}</b> <span class="hint">${esc(when(n.at))}</span>${n.mine || state.me?.admin ? `<button class="linkish" data-del-note="${n.id}">Remove</button>` : ''}</div><p>${esc(n.text)}</p></li>` })),
      ...a.changes.map((c) => ({ at: c.at, html: `<li class="tl-change"><div class="tl-head"><b>${esc(c.name)}</b> ${c.kind === 'added' ? 'added this recipe' : 'changed the recipe'} <span class="hint">${esc(when(c.at))}</span></div>${c.reason && c.kind !== 'added' ? `<p>“${esc(c.reason)}”</p>` : ''}${c.details.length ? `<ul class="tl-details">${c.details.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}</li>` })),
    ].sort((x, y) => String(y.at).localeCompare(String(x.at)));
    $('tl').innerHTML = items.map((i) => i.html).join('') || '<li class="hint">No notes or changes yet.</li>';
  }

  async function setRating(r, stars) {
    const before = r.rating;
    try {
      await api.rate(r.id, stars);
      const was = before?.mine || 0, n = (before?.n || 0) + (stars && !was ? 1 : 0) - (!stars && was ? 1 : 0);
      const total = (before?.avg || 0) * (before?.n || 0) - was + stars;
      r.rating = { n, mine: stars, avg: n ? Math.round((total / n) * 10) / 10 : 0 };
      renderRecipe(r.id);
    } catch (e) { $('n-err').textContent = 'Couldn’t save your rating: ' + e.message; }
  }

  $('view-recipe').addEventListener('click', async (e) => {
    const r = state.recipes.find((x) => '#r-' + x.id === decodeURIComponent(location.hash));
    if (!r) return;
    const st = e.target.closest('[data-stars]');
    if (st) return setRating(r, Number(st.dataset.stars));
    if (e.target.closest('#rt-clear')) return setRating(r, 0);
    const del = e.target.closest('[data-del-note]');
    if (del) {
      if (del.dataset.confirm !== '1') { del.dataset.confirm = '1'; del.textContent = 'Press again to remove'; return; }
      try { await api.deleteNote(r.id, Number(del.dataset.delNote)); loadActivity(r); } catch (err) { $('n-err').textContent = err.message; }
    }
  });
  $('view-recipe').addEventListener('submit', async (e) => {
    if (e.target.id !== 'n-form') return;
    e.preventDefault();
    const r = state.recipes.find((x) => '#r-' + x.id === decodeURIComponent(location.hash));
    const text = $('n-text').value.trim();
    if (!r || !text) return;
    $('n-err').textContent = '';
    try { await api.addNote(r.id, text); $('n-text').value = ''; loadActivity(r); } catch (err) { $('n-err').textContent = 'Couldn’t add the note: ' + err.message; }
  });

  // ---------- menus ----------
  function renderMenuLine() {
    const top = state.menus.slice(0, 4);
    $('menu-line').innerHTML = `<span class="ml-label">Menus</span>` + (top.length
      ? top.map((m) => `<a href="#m-${esc(m.id)}">${esc(m.name)}</a>`).join('') + `<a class="ml-all" href="#menus">All menus →</a>`
      : `<a class="ml-all" href="#menus">Plan an occasion with Claude →</a>`);
  }
  function renderMenus() {
    $('menus-grid').innerHTML = state.menus.map((m) => `<a class="card rcard" href="#m-${esc(m.id)}">
        <span class="eyebrow">Menu · ${m.items} ${m.items === 1 ? 'item' : 'items'}</span>
        <h3>${esc(m.name)}</h3>
        ${m.description ? `<p class="hint">${esc(m.description)}</p>` : ''}
        <div class="meta"><span>By ${esc(m.createdBy)}</span>${m.updatedAt ? `<span>${esc(when(m.updatedAt))}</span>` : ''}</div></a>`).join('')
      || '<div class="card empty"><h3>No menus yet</h3><p class="hint">Ask your Claude to make one from family recipes, like the examples above.</p></div>';
  }
  async function renderMenu(id) {
    const v = $('view-menu');
    v.innerHTML = '<a class="back" href="#menus">← All menus</a><p>Loading…</p>';
    let m;
    try { m = await api.menu(id); } catch { v.innerHTML = '<a class="back" href="#menus">← All menus</a><p>That menu isn’t here.</p>'; return; }
    if (location.hash !== '#m-' + id) return;
    const days = [];
    for (const i of m.items) { let d = days.find((x) => x.name === i.day); if (!d) days.push((d = { name: i.day, items: [] })); d.items.push(i); }
    const item = (i) => {
      const r = i.recipeId && state.recipes.find((x) => x.id === i.recipeId);
      const what = i.recipeId ? (r ? `<a href="#r-${esc(i.recipeId)}">${esc(r.name)}</a>` : `<span>${esc(i.recipeName || i.recipeId)}</span> <span class="hint">(no longer in the book)</span>`) : `<span>${esc(i.text)}</span>`;
      const facts = r ? [r.total && mins(r.total), r.serves && 'serves ' + r.serves].filter(Boolean).join(' · ') : '';
      return `<li>${i.meal ? `<span class="m-meal">${esc(i.meal)}</span>` : ''}<div class="m-what">${what}${r ? ' ' + ratingBadge(r.rating) : ''}${facts || i.note ? `<div class="m-sub">${esc([facts, i.note].filter(Boolean).join(' · '))}</div>` : ''}</div></li>`;
    };
    v.innerHTML = `
      <a class="back" href="#menus">← All menus</a>
      <div class="r-sheet">
        <div class="r-head">
          <span class="eyebrow">Menu</span>
          <h2>${esc(m.name)}</h2>
          ${m.description ? `<p class="lede">${esc(m.description)}</p>` : ''}
          <div class="meta">Made by ${esc(m.createdBy)}${m.updatedBy && m.updatedBy !== m.createdBy ? ` · changed by ${esc(m.updatedBy)}` : ''}${m.updatedAt ? ` · ${esc(when(m.updatedAt))}` : ''}</div>
        </div>
        <div class="m-days${days.length === 1 ? ' one' : ''}">
          ${days.map((d) => `<div class="card m-day">${d.name ? `<h3>${esc(d.name)}</h3>` : ''}<ul class="m-items">${d.items.map(item).join('')}</ul></div>`).join('') || '<div class="card empty"><p class="hint">Nothing on this menu yet.</p></div>'}
        </div>
      </div>
      <div class="r-actions">
        <button class="btn" data-print>Print</button>
        <span class="hint">To change this menu, ask your Claude, like “Add the pumpkin tart to ${esc(m.name)} in the family book.”</span>
      </div>`;
  }

  // ---------- printing: one page whenever it fits ----------
  // Letter paper with half-inch margins leaves 7.5 × 10 in. Shrink the sheet in small steps
  // until it fits one page; if it would get too small to read, let it run onto a second page.
  const PAGE_W = 7.5 * 96, PAGE_H = 9.7 * 96;
  function fitForPrint() {
    document.body.classList.add('printing');
    const sheet = document.querySelector('main > section:not([hidden]) .r-sheet');
    if (!sheet) return;
    const box = sheet.parentElement;
    sheet.style.transform = ''; box.style.height = '';
    let s = 1;
    sheet.style.width = PAGE_W + 'px';
    while (s > 0.62 && sheet.offsetHeight * s > PAGE_H) { s = Math.round((s - 0.03) * 100) / 100; sheet.style.width = PAGE_W / s + 'px'; }
    if (sheet.offsetHeight * s > PAGE_H) { s = 1; sheet.style.width = PAGE_W + 'px'; }
    if (s < 1) { sheet.style.transform = `scale(${s})`; box.style.height = Math.ceil(sheet.offsetHeight * s) + 'px'; }
  }
  function unfit() {
    document.body.classList.remove('printing');
    for (const el of document.querySelectorAll('.r-sheet')) { el.style.transform = ''; el.style.width = ''; el.parentElement.style.height = ''; }
  }
  addEventListener('beforeprint', fitForPrint);
  addEventListener('afterprint', unfit);
  document.addEventListener('click', (e) => {
    if (!e.target.closest('[data-print]')) return;
    fitForPrint();
    try { window.print(); } catch { unfit(); }
  });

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
    renderBackups();
    $('book-list').innerHTML = books().map((b) => `<option value="${esc(b)}">`).join('');
    $('b-current').textContent = books().join(' · ');
    let rows = [];
    try { rows = await api.people(); } catch (e) { $('p-err').textContent = e.message; }
    $('p-rows').innerHTML = rows.map((p) => `<tr>
      <td data-l="Name">${esc(p.name)}${p.admin ? ' <span class="pill">Admin</span>' : ''}</td><td data-l="Email">${esc(p.email)}</td>
      <td data-l="Household">${esc(p.household)}</td><td data-l="Book">${esc(p.book)}</td>
      <td data-l="Claudes" class="num">${p.active ? esc(p.claudes ?? 0) : ''}</td>
      <td data-l="">${p.active ? `<span class="row-actions"><button class="btn btn-outline btn-sm" data-invite="${esc(p.email)}" data-name="${esc(p.name)}">Invite</button><button class="btn btn-danger btn-sm" data-remove="${esc(p.email)}">Remove</button></span>` : '<span class="hint">Removed</span>'}</td></tr>`).join('')
      || '<tr><td colspan="6" class="hint">Nobody yet. Admins named in the site settings can always sign in.</td></tr>';
  }
  // The site doesn't send email itself; this gives the admin a message to send from their own email or phone.
  function showInvite(email, name) {
    const first = (name || '').split(' ')[0] || 'there';
    const site = siteUrl();
    const text = `Hi ${first},\n\nYou're on our family recipe book: ${site}\n\nOpen it and enter this email address (${email}). It emails you a code; type that in and you're in. After that you'll only need a new code now and then.\n\nIf you use Claude, it can save and find recipes for you too. The steps are on the site under "Add with Claude": ${site}/#connect`;
    $('invite-h').textContent = `Send ${name || email} this`;
    $('invite-text').value = text;
    $('invite-mail').href = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent('Our family recipe book')}&body=${encodeURIComponent(text)}`;
    $('invite').hidden = false;
    $('invite').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  $('invite-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('invite-text').value); $('invite-copy').textContent = 'Copied'; }
    catch { $('invite-text').select(); $('invite-copy').textContent = 'Press Ctrl+C or ⌘C'; }
    setTimeout(() => ($('invite-copy').textContent = 'Copy message'), 2500);
  });
  $('invite-close').addEventListener('click', () => { $('invite').hidden = true; });

  async function renderBackups() {
    if (!state.live) { $('bk-list').innerHTML = '<li class="hint">Backups appear here on the real site.</li>'; return; }
    try {
      const list = await getJSON('api/backups');
      $('bk-list').innerHTML = list.slice(0, 10).map((b) => `<li><a href="api/backups/${esc(b.day)}" download>${esc(new Date(b.day + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }))}</a> <span class="hint">${(b.bytes / 1048576).toFixed(1)} MB</span></li>`).join('')
        + (list.length > 10 ? `<li class="hint">and ${list.length - 10} older copies</li>` : '')
        || '<li class="hint">The first daily copy is made tomorrow morning. “Download everything now” works any time.</li>';
    } catch (e) { $('bk-list').innerHTML = `<li class="err">${esc(e.message)}</li>`; }
  }

  $('p-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('p-err').textContent = '';
    try {
      const person = { email: $('p-email').value.trim().toLowerCase(), name: $('p-name').value.trim(), household: $('p-household').value.trim(), book: $('p-book').value.trim(), admin: $('p-admin').checked };
      await api.addPerson(person);
      $('p-form').reset();
      showInvite(person.email, person.name);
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
    const inv = e.target.closest('[data-invite]');
    if (inv) return showInvite(inv.dataset.invite, inv.dataset.name);
    const b = e.target.closest('[data-remove]');
    if (!b) return;
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'Press again to remove'; return; }
    await api.removePerson(b.dataset.remove);
    renderPeople();
  });

  // ---------- routing ----------
  function show(view) {
    for (const v of ['list', 'recipe', 'connect', 'people', 'menus', 'menu']) $('view-' + v).hidden = v !== view;
    $('hero').hidden = view !== 'list';
    document.body.classList.toggle('has-hero', view === 'list');
  }
  function route() {
    renderBooks();
    const h = decodeURIComponent(location.hash.slice(1));
    if (!$('view-list').hidden && h) state.listY = scrollY;
    if (h.startsWith('r-')) { show('recipe'); renderRecipe(h.slice(2)); scrollTo(0, 0); }
    else if (h.startsWith('m-')) { show('menu'); renderMenu(h.slice(2)); scrollTo(0, 0); }
    else if (h === 'menus') { show('menus'); renderMenus(); scrollTo(0, 0); }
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
      [state.recipes, state.bookList, state.menus] = await Promise.all([api.load(), api.books().catch(() => []), api.menus().catch(() => [])]);
      renderMenuLine();
      $('count-line').textContent = state.recipes.length + ' family recipes, one place to find them';
    } catch {
      $('grid').innerHTML = '<p class="err">Couldn’t load the recipes. Try reloading.</p>';
      return;
    }
    route();
  })();
}
