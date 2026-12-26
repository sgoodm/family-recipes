// Family recipe book front end.
// Live mode: reads the site's own /api (served by the Worker, behind Cloudflare Access).
// Preview mode (no /api available): reads data/recipes.json and keeps the family list in this browser.
// Recipes are never added here: each person's Claude adds them through the Family recipes connector.
{
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PAGE = 60;
  const LS = 'family-recipes-preview';

  const state = { live: false, me: null, recipes: [], bookList: [], menus: [], book: '', cat: '', shown: PAGE, listY: 0, scale: 1, scaleFor: '', cooking: '' };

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
    // Live site: /api/me answers with JSON. Preview (no Worker behind the page): it doesn't.
    // A refusal from the live site is shown as such, never as the preview.
    async init() {
      let r = null;
      try { r = await fetch('api/me', { redirect: 'manual', cache: 'no-store' }); } catch {}
      // Cloudflare Access answers a signed-out visitor with a redirect to its login page.
      // That happens when a phone or browser reopens a saved copy of this page: go to the login.
      if (r && (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400))) return goSignIn();
      if (r && (r.status === 401 || r.status === 403)) {
        let body = {};
        try { body = await r.json(); } catch {}
        state.live = true;
        state.blocked = { status: r.status, email: body.email || '' };
        return;
      }
      if (r && r.ok && (r.headers.get('content-type') || '').includes('json')) {
        state.me = await r.json(); state.live = true;
        // Arriving from a family link (?r=) or back from signing in: open that recipe.
        const want = linkTarget();
        if (want && !location.hash) history.replaceState(null, '', location.pathname + '?' + want.k + '=' + encodeURIComponent(want.id) + '#' + want.k + '-' + encodeURIComponent(want.id));
        else if (location.search.includes('signin=')) history.replaceState(null, '', location.pathname + location.hash);
        return;
      }
      state.live = false;
    },
    cacheKey: () => 'fr-cache:' + (state.me?.email || ''),
    cached() { try { return JSON.parse(localStorage.getItem(api.cacheKey())); } catch { return null; } },
    async load() {
      if (state.live) {
        const list = await getJSON('api/recipes');
        try { localStorage.setItem(api.cacheKey(), JSON.stringify(list)); } catch {}
        return list;
      }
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
    // Share links (live site only): one recipe, open to anyone with the link.
    getShare: (id) => getJSON('api/recipes/' + encodeURIComponent(id) + '/share'),
    share: (id) => send('api/recipes/' + encodeURIComponent(id) + '/share', 'POST', {}),
    unshare: (id) => getJSON('api/recipes/' + encodeURIComponent(id) + '/share', { method: 'DELETE' }),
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
  const haystack = (r) => (r._h ||= [r.name, r.source, r.category, ...r.ingredients.map((i) => i.name), ...(r.notes || [])].join(' ').toLowerCase());
  const when = (at) => { const d = new Date(String(at).replace(' ', 'T') + (String(at).includes('Z') ? '' : 'Z')); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); };
  const starRow = (n) => `<span class="stars" aria-label="${n} of 5 stars">${'★'.repeat(n)}<span class="off">${'★'.repeat(5 - n)}</span></span>`;
  const ratingBadge = (q) => (q?.n ? `<span class="score" title="${q.n} ${q.n === 1 ? 'rating' : 'ratings'}">★ ${q.avg}<small>(${q.n})</small></span>` : '<span class="pill pill-new">Untested</span>');
  const siteUrl = () => (state.live ? (state.me.site || location.origin) : 'https://recipes.your-family-address.net').replace(/\/$/, '');

  function ratingOk(r, f) {
    const q = r.rating || {};
    if (f === '4') return q.n > 0 && q.avg >= 4;
    if (f === 'untested') return !q.n;
    if (f === 'mine') return q.mine > 0;
    if (f === 'notmine') return !q.mine;
    return true;
  }
  function filtered() {
    const q = $('q').value.trim().toLowerCase();
    const words = q ? q.split(/\s+/) : [];
    const ng = $('f-gluten').checked, nd = $('f-dairy').checked;
    let list = state.recipes.filter((r) =>
      (!state.book || r.book === state.book) &&
      (!state.cat || r.category === state.cat) &&
      (!ng || !r.contains.includes('gluten')) &&
      (!nd || !r.contains.includes('dairy')) &&
      words.every((w) => haystack(r).includes(w)) &&
      ratingOk(r, $('f-rating').value));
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
    $('books').innerHTML = all.map(([v, l]) => `<button type="button" data-book="${esc(v)}" aria-pressed="${state.book === v}">${esc(l)}<small>${n(v)}</small></button>`).join('');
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
  // ---------- lately in the family book ----------
  let recent = null, recentOpen = false;
  async function renderRecent() {
    const box = $('recent');
    const browsing = !state.book && !state.cat && !$('q').value.trim() && !$('f-rating').value && !$('f-gluten').checked && !$('f-dairy').checked;
    if (!browsing) { box.hidden = true; return; }
    if (recent === null) { recent = []; try { recent = state.live ? await getJSON('api/recent?limit=12') : []; } catch {} }
    box.hidden = !recent.length;
    const what = (x) => ({
      added: `added <a href="#r-${esc(x.id)}">${esc(x.title)}</a>`,
      changed: `changed <a href="#r-${esc(x.id)}">${esc(x.title)}</a>${x.text ? ` <span class="hint">“${esc(x.text)}”</span>` : ''}`,
      note: `left a note on <a href="#r-${esc(x.id)}">${esc(x.title)}</a> <span class="hint">“${esc(x.text.length > 90 ? x.text.slice(0, 88) + '…' : x.text)}”</span>`,
      rating: `rated <a href="#r-${esc(x.id)}">${esc(x.title)}</a> ${starRow(x.stars)}`,
      menu: `updated the menu <a href="#m-${esc(x.id)}">${esc(x.title)}</a>`,
    }[x.type] || '');
    const shown = recentOpen ? recent : recent.slice(0, 4);
    $('recent-list').innerHTML = shown.map((x) => `<li><b>${esc(x.name)}</b> ${what(x)} <span class="when">${esc(when(x.at))}</span></li>`).join('');
    $('recent-more').hidden = recentOpen || recent.length <= 4;
  }
  $('recent-more').addEventListener('click', () => { recentOpen = true; renderRecent(); });

  function renderList() {
    renderRecent();
    renderCats();
    const list = filtered();
    $('result-line').textContent = list.length === 1 ? '1 recipe' : list.length + ' recipes';
    const emptyBook = state.book && !state.recipes.some((r) => r.book === state.book);
    $('grid').innerHTML = list.slice(0, state.shown).map(card).join('') || (emptyBook
      ? `<div class="card empty"><h3>No recipes in ${esc(state.book)} yet</h3><p class="hint">Recipes arrive here when someone’s Claude saves them to this book. <a href="#connect">Connect your Claude</a>.</p></div>`
      : '<div class="card empty"><h3>No recipes match</h3><p class="hint">Try fewer words or another filter, or <a href="#connect">ask your Claude to add it</a>.</p></div>');
    $('more').hidden = list.length <= state.shown;
  }

  // ---------- scaling amounts ----------
  // Only the number at the start of an amount changes ("1 1/2 cups", "2 (15 oz) cans", "2-3 cloves").
  // Anything else ("to taste", "a pinch") is left as written.
  const FR = { '½': 1 / 2, '¼': 1 / 4, '¾': 3 / 4, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 1 / 8, '⅜': 3 / 8, '⅝': 5 / 8, '⅞': 7 / 8 };
  const NUM = '(\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d*\\s?[½¼¾⅓⅔⅛⅜⅝⅞]|\\d*\\.\\d+|\\d+)';
  const LEAD = new RegExp('^(\\s*)' + NUM + '(?:(\\s*(?:-|–|to)\\s*)' + NUM + ')?');
  function parseNum(t) {
    t = t.trim(); let m;
    if ((m = t.match(/^(\d+)\s+(\d+)\/(\d+)$/))) return +m[1] + m[2] / m[3];
    if ((m = t.match(/^(\d+)\/(\d+)$/))) return m[1] / m[2];
    if ((m = t.match(/^(\d*)\s?([½¼¾⅓⅔⅛⅜⅝⅞])$/))) return (+m[1] || 0) + FR[m[2]];
    return parseFloat(t);
  }
  function fmtNum(x) {
    if (x >= 10) return String(Math.round(x));
    const whole = Math.floor(x), rest = x - whole;
    const opts = [[0, ''], [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [3 / 8, '⅜'], [1 / 2, '½'], [5 / 8, '⅝'], [2 / 3, '⅔'], [3 / 4, '¾'], [7 / 8, '⅞'], [1, '']];
    const [v, f] = opts.reduce((a, b) => (Math.abs(b[0] - rest) < Math.abs(a[0] - rest) ? b : a));
    const w = whole + (v === 1 ? 1 : 0);
    return (w || !f ? String(w) : '') + f || '0';
  }
  function scaleAmount(a, k) {
    if (!a || k === 1) return a;
    const m = a.match(LEAD);
    if (!m) return a;
    const one = fmtNum(parseNum(m[2]) * k);
    const two = m[4] ? m[3] + fmtNum(parseNum(m[4]) * k) : '';
    return m[1] + one + two + a.slice(m[0].length);
  }
  const scaleServes = (s, k) => (k === 1 ? s : String(s).replace(/\d+(\.\d+)?/g, (n) => fmtNum(n * k)));
  const SCALES = [[0.5, '½×'], [1, '1×'], [1.5, '1½×'], [2, '2×'], [3, '3×']];

  // ---------- cooking mode: big text, tap to tick things off, screen stays on ----------
  let wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && 'wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen');
      else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch { wakeLock = null; }
    const note = $('awake-note');
    if (note) note.textContent = on ? (wakeLock ? 'Your screen will stay on while you cook.' : 'This browser can’t keep the screen on, so it may dim as usual.') : '';
  }
  document.addEventListener('visibilitychange', () => { if (state.cooking && document.visibilityState === 'visible') keepAwake(true); });
  const ticksKey = (id) => 'fr-ticks:' + id;
  const readTicks = (id) => { try { return JSON.parse(sessionStorage.getItem(ticksKey(id))) || []; } catch { return []; } };
  const saveTicks = (id, t) => { try { sessionStorage.setItem(ticksKey(id), JSON.stringify(t)); } catch {} };

  // ---------- header: Open with Claude ----------
  // Someone who has connected their Claude gets "Open with Claude": a new chat that already
  // asks about the recipe on screen (or the book in general). Until then it's "Add with Claude",
  // the steps for connecting, which stay linked from the footer afterwards.
  function claudeNav() {
    const a = $('nav-add'), connected = !!state.me?.connected;
    $('foot-add').hidden = !connected;
    if (!connected) { a.href = '#connect'; a.textContent = 'Add with Claude'; a.removeAttribute('target'); return; }
    const h = decodeURIComponent(location.hash.slice(1));
    const r = h.startsWith('r-') && state.recipes.find((x) => x.id === h.slice(2));
    const q = r
      ? `Open "${r.name}" from our Family recipes book (recipe id ${r.id}). ${state.cooking === r.id ? 'I’m cooking it now, so keep answers short.' : ''}`.trim()
      : 'Let’s use our Family recipes book.';
    a.href = 'https://claude.ai/new?q=' + encodeURIComponent(q);
    a.target = '_blank'; a.rel = 'noopener';
    a.innerHTML = 'Open with Claude <span aria-hidden="true">↗</span><span class="sr"> (opens a new tab)</span>';
  }

  // ---------- one recipe ----------
  function renderRecipe(id) {
    const r = state.recipes.find((x) => x.id === id);
    const v = $('view-recipe');
    if (!r) { v.innerHTML = '<a class="back" href="#">← All recipes</a><p>That recipe isn’t here.</p>'; return; }
    if (state.scaleFor !== id) { state.scale = 1; state.scaleFor = id; }
    if (state.cooking && state.cooking !== id) stopCooking();
    const k = state.scale, cooking = state.cooking === id, ticks = new Set(readTicks(id));
    const ings = r.ingredients.map((i, n) => {
      const g = i.group && i.group !== r.ingredients[n - 1]?.group ? `<li class="grp">${esc(i.group)}</li>` : '';
      const amt = scaleAmount(i.amount || '', k);
      return g + `<li data-tick="i${n}" class="${ticks.has('i' + n) ? 'done' : ''}"><span class="amt${amt !== (i.amount || '') ? ' scaled' : ''}">${esc(amt)}</span>${esc(i.name)}${i.prep ? `<span class="prep">, ${esc(i.prep)}</span>` : ''}</li>`;
    }).join('');
    document.body.classList.toggle('cooking', cooking);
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
        ${r.serves ? `<div><b>${esc(scaleServes(r.serves, k))}</b>serves</div>` : ''}
        ${r.contains.length ? `<div><b>${r.contains.map((t) => (t === 'gluten' ? 'Gluten' : 'Dairy')).join(', ')}</b>contains</div>` : ''}
      </div>
      <div class="r-tools">
        <div class="scale" role="group" aria-labelledby="scale-label">
          <span class="rate-label" id="scale-label">Amounts</span>
          ${SCALES.map(([x, l]) => `<button type="button" data-scale="${x}" aria-pressed="${x === k}" aria-label="${x === 1 ? 'As written' : l.replace('×', ' times')}">${l}</button>`).join('')}
        </div>
        <button type="button" class="btn ${cooking ? '' : 'btn-primary'}" id="cook-toggle">${cooking ? 'Done cooking' : 'Start cooking'}</button>
      </div>
      ${k !== 1 ? `<p class="hint scale-note">Amounts are ${esc(SCALES.find((s) => s[0] === k)[1])} the recipe. Cooking times and pan sizes aren’t changed.</p>` : ''}
      ${cooking ? '<p class="hint cook-note"><span id="awake-note"></span> Tap an ingredient or step to tick it off.</p>' : ''}
      <div class="r-body">
        <div class="card"><h3>Ingredients</h3><ul class="ings">${ings}</ul></div>
        <div class="card"><h3>Steps</h3><ol class="steps">${r.method.map((s, n) => `<li data-tick="s${n}" class="${ticks.has('s' + n) ? 'done' : ''}">${esc(s)}</li>`).join('')}</ol>
          ${list('Notes', r.notes)}${list('Gaps in the original', r.gaps)}</div>
      </div>
      </div>
      <div class="r-actions">
        <button class="btn" data-print>Print</button>
        <button class="btn" type="button" id="copy-link">Copy link</button>
        ${state.live ? '<button class="btn" type="button" id="share-out" aria-expanded="false" aria-controls="share-box">Share outside the family</button>' : ''}
      </div>
      <div class="card panel share-box" id="share-box" hidden></div>
      <div class="r-actions r-actions-hint">
        <span class="hint">To change the recipe itself, ask your Claude and say what to change and who suggested it, like “Mike says this needs 150 g of flour, not 135.” The change shows below with your name.</span>
      </div>
      <div class="r-family">
        <div class="card panel">
          <h3>Family ratings</h3>
          <div id="rt-list"><p class="hint">Loading…</p></div>
          <div class="rate">
            <span class="rate-label" id="rt-label">Your rating</span>
            <div class="rate-stars" role="group" aria-labelledby="rt-label">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-stars="${n}" aria-label="${n} star${n > 1 ? 's' : ''}" aria-pressed="${n === (r.rating?.mine || 0)}" class="${n <= (r.rating?.mine || 0) ? 'on' : ''}">★</button>`).join('')}</div>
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
    if (cooking) keepAwake(true);
    loadActivity(r);
  }

  function stopCooking() {
    if (state.cooking) sessionStorage.removeItem(ticksKey(state.cooking));
    state.cooking = '';
    document.body.classList.remove('cooking');
    keepAwake(false);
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
    const sc = e.target.closest('[data-scale]');
    if (sc) { state.scale = Number(sc.dataset.scale); return renderRecipe(r.id); }
    if (e.target.closest('#cook-toggle')) {
      if (state.cooking === r.id) stopCooking(); else state.cooking = r.id;
      renderRecipe(r.id); claudeNav();
      return scrollTo(0, $('view-recipe').querySelector('.r-tools').offsetTop - 70);
    }
    const tick = state.cooking === r.id && e.target.closest('[data-tick]');
    if (tick) {
      tick.classList.toggle('done');
      saveTicks(r.id, [...$('view-recipe').querySelectorAll('[data-tick].done')].map((x) => x.dataset.tick));
      return;
    }
    if (e.target.closest('#copy-link')) return copyText(e.target.closest('#copy-link'), recipeLink(r.id), 'Copy link');
    if (e.target.closest('#share-out')) return toggleShare(r);
    if (e.target.closest('#share-make')) return makeShare(r);
    if (e.target.closest('#share-copy')) return copyText($('share-copy'), $('share-url').value, 'Copy');
    if (e.target.closest('#share-stop')) return stopShare(r);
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

  // ---------- links and sharing ----------
  // A family link uses ?r= rather than #r- because the part after # is lost on the way
  // through the Cloudflare sign-in; the page turns ?r= back into the recipe.
  const recipeLink = (id) => siteUrl() + '/?r=' + encodeURIComponent(id);
  async function copyText(btn, text, label) {
    try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied'; }
    catch { prompt('Copy this link:', text); }
    setTimeout(() => (btn.textContent = label), 2000);
  }
  const shareUrl = (token) => siteUrl() + '/s/' + token;
  async function toggleShare(r) {
    const box = $('share-box'), btn = $('share-out');
    if (!box.hidden) { box.hidden = true; btn.setAttribute('aria-expanded', 'false'); return; }
    box.hidden = false; btn.setAttribute('aria-expanded', 'true');
    box.innerHTML = '<p class="hint">Loading…</p>';
    let s = null;
    try { s = await api.getShare(r.id); } catch (e) { box.innerHTML = `<p class="err">Couldn’t check for a share link (${esc(e.message)}).</p>`; return; }
    renderShare(r, s);
  }
  function renderShare(r, s) {
    const box = $('share-box');
    box.innerHTML = `<h3>Share outside the family</h3>` + (s
      ? `<p>Anyone with this link can see this recipe without signing in. They see the recipe and its own notes, but not who added it, ratings, or family comments.</p>
         <div class="share-row"><label class="sr" for="share-url">Share link</label><input id="share-url" readonly value="${esc(shareUrl(s.token))}" onfocus="this.select()">
           <button class="btn btn-primary btn-sm" type="button" id="share-copy">Copy</button></div>
         <p class="hint">Made by ${esc(s.by)} ${esc(when(s.created_at))}. <button class="linkish" type="button" id="share-stop">Turn this link off</button></p>`
      : `<p>Make a link that opens just this recipe for a friend, without signing in. They see the recipe and its own notes, but not who added it, ratings, or family comments. Anyone in the family can turn the link off later.</p>
         <p><button class="btn btn-primary btn-sm" type="button" id="share-make">Make a share link</button></p>`)
      + '<p class="err" id="share-err" aria-live="polite"></p>';
  }
  async function makeShare(r) {
    try { renderShare(r, await api.share(r.id)); $('share-copy').focus(); } catch (e) { $('share-err').textContent = 'Couldn’t make the link: ' + e.message; }
  }
  async function stopShare(r) {
    const b = $('share-stop');
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'Press again to turn it off'; return; }
    try { await api.unshare(r.id); renderShare(r, null); } catch (e) { $('share-err').textContent = e.message; }
  }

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
    arrive(m.name);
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
    if (view !== 'recipe' && state.cooking) stopCooking();
    for (const v of ['list', 'recipe', 'connect', 'people', 'menus', 'menu']) $('view-' + v).hidden = v !== view;
    $('hero').hidden = view !== 'list';
    document.body.classList.toggle('has-hero', view === 'list');
  }
  // After moving to another page, say so: update the tab title and move keyboard and
  // screen-reader focus to the new page's heading (not on first load, and not for the list).
  let navigated = false;
  function arrive(title) {
    document.title = title ? `${title} · Family recipe book` : 'Family recipe book';
    if (!navigated) return;
    const h = document.querySelector('main > section:not([hidden]) h2');
    if (h && !$('view-list').contains(h)) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
  }
  addEventListener('hashchange', () => { navigated = true; }, { capture: true });

  function route() {
    renderBooks();
    const h = decodeURIComponent(location.hash.slice(1));
    // Keep ?r= in the address bar in step with the recipe on screen, so a link copied
    // from the address bar still opens the recipe after someone signs in.
    const want = /^[rm]-/.test(h) ? '?' + h[0] + '=' + encodeURIComponent(h.slice(2)) : '';
    if (location.search !== want) history.replaceState(history.state, '', location.pathname + want + location.hash);
    if (!$('view-list').hidden && h) state.listY = scrollY;
    if (h.startsWith('r-')) { show('recipe'); renderRecipe(h.slice(2)); scrollTo(0, 0); arrive(state.recipes.find((x) => x.id === h.slice(2))?.name); }
    else if (h.startsWith('m-')) { show('menu'); renderMenu(h.slice(2)); scrollTo(0, 0); }
    else if (h === 'menus') { show('menus'); renderMenus(); scrollTo(0, 0); arrive('Menus'); }
    else if (h === 'connect') { show('connect'); renderConnect(); scrollTo(0, 0); arrive('Add recipes with Claude'); }
    else if (h === 'people') { show('people'); renderPeople(); scrollTo(0, 0); arrive('Family list'); }
    else { show('list'); renderList(); requestAnimationFrame(() => scrollTo(0, state.listY)); arrive(''); }
    claudeNav();
  }

  // ---------- events ----------
  $('books').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; state.book = b.dataset.book; state.cat = ''; state.shown = PAGE; if (location.hash) location.hash = ''; else route(); });
  $('cats').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; state.cat = b.dataset.cat; state.shown = PAGE; renderList(); });
  for (const id of ['f-gluten', 'f-dairy', 'sort', 'f-rating']) $(id).addEventListener('change', () => { state.shown = PAGE; renderList(); });
  $('q').addEventListener('input', () => { state.shown = PAGE; if (location.hash) { state.listY = 0; location.hash = ''; } else renderList(); });
  $('more').addEventListener('click', () => { state.shown += PAGE; renderList(); });
  addEventListener('hashchange', route);

  // ---------- signing in ----------
  // Links to one recipe (?r=) or menu (?m=), which survive the sign-in where #r- doesn't.
  function linkTarget() {
    const q = new URLSearchParams(location.search);
    for (const k of ['r', 'm']) if (q.get(k)) return { k, id: q.get(k) };
    return null;
  }
  // A fresh page load goes through Cloudflare Access, which shows its login. If that
  // somehow brings us straight back here still signed out, stop and offer a link instead.
  function goSignIn() {
    state.signingIn = true;
    let last = 0;
    try { last = Number(sessionStorage.getItem('fr-signin')) || 0; } catch {}
    if (Date.now() - last < 60000) { state.signingIn = false; state.blocked = { status: 401, email: '' }; return; }
    try { sessionStorage.setItem('fr-signin', String(Date.now())); } catch {}
    const h = decodeURIComponent(location.hash.slice(1));
    const t = /^[rm]-/.test(h) ? { k: h[0], id: h.slice(2) } : linkTarget();
    location.replace(location.pathname + '?' + (t ? t.k + '=' + encodeURIComponent(t.id) + '&' : '') + 'signin=' + Date.now());
  }
  // Coming back to a page the browser kept in memory: check the sign-in again.
  addEventListener('pageshow', (e) => { if (e.persisted && state.live) api.init().then(() => { if (state.blocked) showBlocked(state.blocked); }); });

  // ---------- signed in, but not let in ----------
  function showBlocked({ status, email }) {
    $('hero').hidden = true;
    $('preview-banner').hidden = true;
    $('nav-add').hidden = true;
    $('nav-people').hidden = true;
    for (const v of ['list', 'recipe', 'connect', 'people', 'menus', 'menu']) $('view-' + v).hidden = true;
    const box = document.createElement('section');
    box.className = 'page';
    box.innerHTML = status === 403
      ? `<h2>You’re not on the family list yet</h2>
         <div class="card panel">
           <p>You signed in as <b>${esc(email || 'this email address')}</b>, but that address isn’t on the family recipe list.</p>
           <p>Ask whoever sent you the link to add exactly this address on the site’s <i>Family list</i> page, then reload this page.</p>
           <p class="hint">Used a different email address before? <a href="/cdn-cgi/access/logout">Sign out</a> and sign in with that one.</p>
         </div>`
      : `<h2>Please sign in again</h2>
         <div class="card panel">
           <p>You’re signed out. Sign in again with the code we email you.</p>
           <p><a class="btn btn-primary" href="/?signin=again">Sign in</a></p>
           <p class="hint">Still stuck? <a href="/cdn-cgi/access/logout">Sign out completely</a>, then open the site again.</p>
         </div>`;
    if (document.getElementById('blocked')) return;
    box.id = 'blocked';
    document.querySelector('main').appendChild(box);
    document.title = 'Family recipe book';
  }

  // ---------- staying fresh ----------
  // Phones keep a tab open for days. Coming back to it fetches the list again, so a recipe
  // someone's Claude added in the meantime shows up in the list and in search.
  async function refresh() {
    if (!state.live || !state.loadedAt || Date.now() - state.loadedAt < 30000) return;
    state.loadedAt = Date.now();
    try {
      const [list, menus] = await Promise.all([api.load(), api.menus().catch(() => state.menus)]);
      const added = list.length !== state.recipes.length;
      state.recipes = list; state.menus = menus;
      renderMenuLine(); renderBooks();
      $('count-line').textContent = state.recipes.length + ' family recipes, one place to find them';
      if (!$('view-list').hidden && (added || document.activeElement?.id !== 'q')) renderList();
      else if (!$('view-recipe').hidden && !$('view-recipe').querySelector('.r-sheet')) route();
    } catch {}
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  addEventListener('focus', refresh);

  // ---------- start ----------
  (async () => {
    $('grid').innerHTML = '<p>Loading recipes…</p>';
    await api.init();
    if (state.signingIn) return;
    if (state.blocked) return showBlocked(state.blocked);
    $('preview-banner').hidden = state.live;
    $('nav-people').hidden = state.live && !state.me?.admin;
    $('who').textContent = state.live ? 'Signed in as ' + (state.me.name || state.me.email) : '';
    // Show the copy saved on this device straight away, then swap in the fresh list.
    const cached = state.live && api.cached();
    if (cached?.length) { state.recipes = cached; route(); }
    try {
      const fresh = await Promise.all([api.load(), api.books().catch(() => []), api.menus().catch(() => [])]);
      [state.recipes, state.bookList, state.menus] = fresh;
      renderMenuLine();
      state.loadedAt = Date.now();
      if (cached?.length) {
        $('count-line').textContent = state.recipes.length + ' family recipes, one place to find them';
        renderBooks();
        if (!$('view-list').hidden) renderList();
        else if (!$('view-recipe').querySelector('.r-sheet')) route(); // a recipe newer than the saved copy
        return;
      }
      $('count-line').textContent = state.recipes.length + ' family recipes, one place to find them';
    } catch {
      state.loadedAt = Date.now();
      if (cached?.length) return; // keep showing the saved copy
      $('grid').innerHTML = '<p class="err">Couldn’t load the recipes. Try reloading.</p>';
      return;
    }
    route();
  })();
}
