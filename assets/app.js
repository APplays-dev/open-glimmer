/* ==========================================================================
   Open Glimmer — app.js
   Vanilla JS, no build step, no dependencies. Data comes from data/stories.json,
   rebuilt every 30 minutes by a scheduled GitHub Action.
   ========================================================================== */
(function () {
  'use strict';

  /* ---------- tiny helpers ---------- */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const PAGE = 24;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const abs = (path) => new URL(path, document.baseURI).href;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  };

  /* ---------- icons (24px stroke set) ---------- */
  const ICON_PATHS = {
    all: '<path d="M12 3c.7 5 3 7.3 8 8-5 .7-7.3 3-8 8-.7-5-3-7.3-8-8 5-.7 7.3-3 8-8Z"/><circle cx="19" cy="19" r="1.6"/>',
    kindness: '<path d="M12 20.2s-7.2-4.4-7.2-9.8A4.1 4.1 0 0 1 12 7.7a4.1 4.1 0 0 1 7.2 2.7c0 5.4-7.2 9.8-7.2 9.8Z"/><path d="M9.3 12.1c.2 1.4 1.3 2.4 2.7 2.6"/>',
    breakthroughs: '<path d="M9.2 18h5.6M10.2 21h3.6M12 3a6.2 6.2 0 0 0-3.7 11.2c.7.5 1.1 1.2 1.1 2.1h5.2c0-.9.4-1.6 1.1-2.1A6.2 6.2 0 0 0 12 3Z"/><path d="M12 9.4v3.4M10.3 11.1h3.4"/>',
    planet: '<path d="M5 19c0-8.2 5-13.2 14.2-13.2C19.2 15 14.2 20 5 19Z"/><path d="M5 19c3-5.2 6.4-8.4 10.6-10.4"/>',
    community: '<circle cx="9" cy="8.2" r="3"/><circle cx="17" cy="9.4" r="2.3"/><path d="M3.4 19.2c.5-3.3 2.7-5.2 5.6-5.2s5.1 1.9 5.6 5.2"/><path d="M15.2 14.3c2.6.1 4.6 1.8 5.2 4.5"/>',
    creatures: '<circle cx="7" cy="9.2" r="1.8"/><circle cx="11" cy="6.6" r="1.8"/><circle cx="15.4" cy="7.4" r="1.8"/><circle cx="18.2" cy="10.8" r="1.5"/><path d="M12.6 11.6c-3 0-6 2.7-6 5.4 0 1.6 1.3 2.4 2.8 2.1 1.1-.2 2.1-.6 3.2-.6s2.1.4 3.2.6c1.5.3 2.8-.5 2.8-2.1 0-2.7-3-5.4-6-5.4Z"/>',
    culture: '<path d="M9 17.6V6l10-2v11.6"/><circle cx="6.4" cy="17.8" r="2.6"/><circle cx="16.4" cy="15.8" r="2.6"/>',
    location: '<path d="M12 21s6.3-5.5 6.3-10.8a6.3 6.3 0 1 0-12.6 0C5.7 15.5 12 21 12 21Z"/><circle cx="12" cy="10.2" r="2.2"/>',
    heart: '<path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7C19.5 15.9 12 20.5 12 20.5Z"/>',
    share: '<circle cx="6" cy="12" r="2.4"/><circle cx="17.5" cy="5.5" r="2.4"/><circle cx="17.5" cy="18.5" r="2.4"/><path d="m8.2 10.9 7.1-4.1M8.2 13.1l7.1 4.1"/>'
  };
  function icon(name, cls, size) {
    const s = size ? ` width="${size}" height="${size}"` : '';
    return `<svg viewBox="0 0 24 24"${s}${cls ? ` class="${cls}"` : ''} aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name] || ICON_PATHS.all}</svg>`;
  }

  /* ---------- state ---------- */
  const state = {
    doc: null, stories: [], archive: null, catMap: {},
    filtered: [], visible: PAGE,
    query: '', category: 'all', region: '', country: '', countryName: '', sort: 'bright', savedOnly: false,
    saved: new Set(String(store.get('glimmer.jar.v1', '')).split(',').filter(Boolean)),
    modalId: null, globe: null
  };
  let pushedForModal = false;
  let closingFromHistory = false;

  /* ---------- time ---------- */
  function timeAgo(iso) {
    const t = new Date(iso).getTime();
    if (!t) return '';
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 90) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + 'h ago';
    if (s < 172800) return 'yesterday';
    if (s < 86400 * 14) return Math.round(s / 86400) + 'd ago';
    return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  function fullDate(iso) {
    const d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  /* ---------- shared snippets ---------- */
  function catInfo(id) {
    return state.catMap[id] || { id: 'community', name: 'Community', color: '#FFCF7A' };
  }
  function posterHTML(cat) {
    return `<div class="poster poster-${esc(cat.id)}" aria-hidden="true">${icon(cat.id, 'poster-icon')}</div>`;
  }
  function imgHTML(s, cls) {
    if (!s.image) return '';
    return `<img class="${cls}" src="${esc(safeUrl(s.image))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-img>`;
  }
  function metaHTML(s, opts) {
    const o = opts || {};
    const loc = s.location ? `<span class="dot">·</span><span class="loc">${icon('location', '', 12)}${esc(s.location.name)}</span>` : '';
    const fresh = s.firstSeen && (Date.now() - new Date(s.firstSeen).getTime()) < 36 * 3600 * 1000;
    const tag = fresh && !o.hideNew ? '<span class="tag-new">New</span>' : '';
    return `<p class="meta"><span class="src">${esc(s.source.name)}</span><span class="dot">·</span><time datetime="${esc(s.publishedAt)}" title="${esc(fullDate(s.publishedAt))}">${esc(o.longDate ? fullDate(s.publishedAt) : timeAgo(s.publishedAt))}</time>${loc}${tag}</p>`;
  }
  function hydrateImages(scope) {
    $$('img[data-img]', scope || document).forEach((img) => {
      if (img.dataset.bound) return;
      img.dataset.bound = '1';
      const ok = () => img.classList.add('loaded');
      const fail = () => img.classList.add('is-broken');
      if (img.complete) { if (img.naturalWidth > 0) ok(); else if (img.loading !== 'lazy' || img.getBoundingClientRect().top < window.innerHeight * 2) fail(); }
      img.addEventListener('load', ok, { once: true });
      img.addEventListener('error', fail, { once: true });
    });
  }

  /* ---------- toast ---------- */
  let toastTimer = null;
  function showToast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  async function copyText(text, okMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); showToast(okMsg); return; }
    } catch (e) { /* fall through */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); showToast(okMsg);
    } catch (e) { showToast('Could not copy automatically. Long-press the link to copy.'); }
  }

  /* ---------- story lookup, sharing, saving ---------- */
  function shareUrlFor(s) { return new URL('s/' + s.id + '/', document.baseURI).href; }
  function findLive(id) { return state.stories.find((s) => s.id === id); }
  function findAny(id) { return findLive(id) || ((state.archive && state.archive.stories) || []).find((s) => s.id === id); }

  async function ensureArchive() {
    if (state.archive) return state.archive;
    try { const r = await fetch(abs('data/archive.json'), { cache: 'force-cache' }); state.archive = r.ok ? await r.json() : { stories: [] }; }
    catch (e) { state.archive = { stories: [] }; }
    return state.archive;
  }

  async function shareStory(s) {
    if (!s) return;
    const url = shareUrlFor(s);
    const data = { title: s.title, text: s.title + ' — a good thing via Open Glimmer', url: url };
    if (navigator.share) {
      try { await navigator.share(data); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    copyText(url, 'Story link copied — go spread the good ✨');
  }

  function syncSaveButtons() {
    $$('[data-save]').forEach((btn) => {
      const id = btn.dataset.save;
      const on = state.saved.has(id);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (btn.classList.contains('save-btn')) {
        btn.setAttribute('aria-label', (on ? 'Remove from' : 'Save to') + ' your jar');
        btn.title = on ? 'Saved in your jar' : 'Save to your jar';
      } else if (btn.classList.contains('dlg-save')) {
        btn.textContent = on ? 'In your jar ✓' : 'Save to my jar';
      }
    });
    const count = state.stories.filter((s) => state.saved.has(s.id)).length;
    const badge = $('#jarCount');
    badge.textContent = String(count);
    badge.hidden = count === 0;
    $('#jarBtn').setAttribute('aria-pressed', state.savedOnly ? 'true' : 'false');
  }

  function toggleSave(id) {
    if (!id) return;
    if (state.saved.has(id)) { state.saved.delete(id); showToast('Removed from your jar'); }
    else { state.saved.add(id); showToast('Saved to your jar ✨'); }
    store.set('glimmer.jar.v1', Array.from(state.saved).join(','));
    syncSaveButtons();
    if (state.savedOnly && state.doc) applyFilters();
  }

  /* ---------- feed rendering ---------- */
  function renderSkeletons() {
    const grid = $('#feedGrid');
    let html = '';
    for (let i = 0; i < 6; i++) {
      html += '<div class="skeleton" aria-hidden="true"><div class="sk-media"></div><div class="sk-line w40"></div><div class="sk-line w85"></div><div class="sk-line w95"></div><div class="sk-line w70"></div></div>';
    }
    grid.innerHTML = html;
  }

  function cardHTML(s) {
    const cat = catInfo(s.category);
    const saved = state.saved.has(s.id);
    const summary = s.summary ? `<p class="card-summary">${esc(s.summary)}</p>` : '';
    return `<article class="card cat-${esc(cat.id)}" data-id="${esc(s.id)}">
      <div class="card-media">
        ${posterHTML(cat)}
        ${imgHTML(s, 'card-img')}
        <span class="chip-cat">${icon(cat.id, 'cat-icon')}${esc(cat.name)}</span>
        <button class="icon-btn save-btn" type="button" data-save="${esc(s.id)}" aria-pressed="${saved}" aria-label="${saved ? 'Remove from' : 'Save to'} your jar" title="Save to your jar">${icon('heart', '', 17)}</button>
      </div>
      <div class="card-body">
        ${metaHTML(s)}
        <h3 class="card-title"><button class="title-btn" type="button" data-open="${esc(s.id)}">${esc(s.title)}</button></h3>
        ${summary}
        <div class="card-foot">
          <a class="src-link" href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener nofollow"><span>Read at ${esc(s.source.name)}</span> ↗</a>
          <div class="card-actions">
            <button class="icon-btn share-btn" type="button" data-share="${esc(s.id)}" aria-label="Share this story" title="Share this story">${icon('share', '', 16)}</button>
          </div>
        </div>
      </div>
    </article>`;
  }

  function renderFeed(reset) {
    const grid = $('#feedGrid');
    const slice = state.filtered.slice(0, state.visible);
    if (reset) {
      grid.innerHTML = slice.map(cardHTML).join('');
      grid.setAttribute('aria-busy', 'false');
    } else {
      const start = grid.children.length;
      if (slice.length > start) grid.insertAdjacentHTML('beforeend', slice.slice(start).map(cardHTML).join(''));
    }
    hydrateImages(grid);
    $('#feedEmpty').hidden = state.filtered.length > 0;
    $('#loadMore').hidden = state.filtered.length <= state.visible;
    $('#endNote').hidden = !(state.filtered.length > 0 && state.filtered.length <= state.visible);
  }

  function renderChips() {
    const counts = (state.doc && state.doc.meta.categoryCounts) || {};
    const cats = (state.doc && state.doc.categories) || [];
    let html = `<button class="chip" type="button" data-cat="all" aria-pressed="${state.category === 'all'}" style="--chip:#FFD27D">${icon('all', 'cat-icon')} All <span class="count">${state.stories.length}</span></button>`;
    cats.forEach((c) => {
      html += `<button class="chip" type="button" data-cat="${esc(c.id)}" aria-pressed="${state.category === c.id}" style="--chip:${esc(c.color)}"><span class="cat-icon">${icon(c.id)}</span>${esc(c.name)} <span class="count">${counts[c.id] || 0}</span></button>`;
    });
    const savedCount = state.stories.filter((s) => state.saved.has(s.id)).length;
    html += `<button class="chip" type="button" data-saved-chip aria-pressed="${state.savedOnly}" style="--chip:#FFD27D">${icon('heart', 'cat-icon')} Saved by you <span class="count">${savedCount}</span></button>`;
    $('#catChips').innerHTML = html;
  }

  function renderActiveFilters() {
    const box = $('#activeFilters');
    const pills = [];
    if (state.country) pills.push(`<span class="filter-pill">${esc(state.countryName)} <button type="button" data-clear="country" aria-label="Remove location filter">×</button></span>`);
    if (state.region) pills.push(`<span class="filter-pill">${esc(state.region)} <button type="button" data-clear="region" aria-label="Remove region filter">×</button></span>`);
    if (state.category !== 'all') pills.push(`<span class="filter-pill">${esc(catInfo(state.category).name)} <button type="button" data-clear="category" aria-label="Remove category filter">×</button></span>`);
    if (state.savedOnly) pills.push('<span class="filter-pill">Your jar <button type="button" data-clear="saved" aria-label="Remove saved filter">×</button></span>');
    if (state.query) pills.push(`<span class="filter-pill">“${esc(state.query)}” <button type="button" data-clear="query" aria-label="Clear search">×</button></span>`);
    if (pills.length) {
      box.innerHTML = pills.join('') + `<button class="clear-all" type="button" data-clear="all">Clear all</button>`;
      box.hidden = false;
    } else { box.innerHTML = ''; box.hidden = true; }
  }

  function updateStatus() {
    const total = state.stories.length;
    const n = state.filtered.length;
    const parts = [];
    if (state.query) parts.push(`matching “${state.query}”`);
    if (state.country) parts.push(`from ${state.countryName}`);
    else if (state.region) parts.push(`in ${state.region}`);
    if (state.category !== 'all') parts.push(`in ${catInfo(state.category).name}`);
    if (state.savedOnly) parts.push('in your jar');
    const labels = { bright: 'brightest first', new: 'newest first', old: 'oldest first' };
    const scope = parts.length ? ` ${parts.join(' · ')}` : '';
    const of = parts.length ? ` of ${total}` : '';
    $('#feedStatus').innerHTML = `<b>${n}</b> ${n === 1 ? 'story' : 'stories'}${scope}${of} · sorted by ${labels[state.sort] || labels.bright}`;
  }

  function applyFilters() {
    if (!state.doc) return;
    const words = state.query.toLowerCase().split(/\s+/).filter(Boolean);
    const list = state.stories.filter((s) => {
      if (state.category !== 'all' && s.category !== state.category) return false;
      if (state.region && (!s.location || s.location.region !== state.region)) return false;
      if (state.country && (!s.location || s.location.code !== state.country)) return false;
      if (state.savedOnly && !state.saved.has(s.id)) return false;
      if (words.length) {
        const hay = (s.title + ' ' + (s.summary || '') + ' ' + s.source.name + ' ' + (s.location ? s.location.name : '') + ' ' + s.category).toLowerCase();
        for (const w of words) if (hay.indexOf(w) === -1) return false;
      }
      return true;
    });
    const sorters = {
      bright: (a, b) => (b.score - a.score) || (new Date(b.publishedAt) - new Date(a.publishedAt)),
      new: (a, b) => new Date(b.publishedAt) - new Date(a.publishedAt),
      old: (a, b) => new Date(a.publishedAt) - new Date(b.publishedAt)
    };
    list.sort(sorters[state.sort] || sorters.bright);
    state.filtered = list;
    state.visible = PAGE;
    renderChips();
    renderActiveFilters();
    renderFeed(true);
    updateStatus();
    syncSaveButtons();
  }

  function clearFilter(which) {
    if (which === 'all') {
      state.query = ''; state.category = 'all'; state.region = ''; state.country = ''; state.countryName = ''; state.savedOnly = false;
      const input = $('#searchInput'); input.value = ''; $('#searchClear').hidden = true;
      $('#regionSelect').value = '';
    } else if (which === 'country') { state.country = ''; state.countryName = ''; }
    else if (which === 'region') { state.region = ''; $('#regionSelect').value = ''; }
    else if (which === 'category') state.category = 'all';
    else if (which === 'saved') state.savedOnly = false;
    else if (which === 'query') { state.query = ''; $('#searchInput').value = ''; $('#searchClear').hidden = true; }
    applyFilters();
  }

  /* ---------- ticker, spotlight, stats, sources ---------- */
  function renderTicker() {
    const items = state.stories.slice().sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt)).slice(0, 12);
    if (!items.length) return;
    const one = items.map((s) => `<button class="ticker-item" type="button" data-open="${esc(s.id)}"><span class="t-star" aria-hidden="true">✦</span><span class="t-src">${esc(s.source.name)}</span><span class="t-title">${esc(s.title)}</span></button>`).join('');
    const two = items.map((s) => `<button class="ticker-item" type="button" data-open="${esc(s.id)}" tabindex="-1" aria-hidden="true"><span class="t-star" aria-hidden="true">✦</span><span class="t-src">${esc(s.source.name)}</span><span class="t-title">${esc(s.title)}</span></button>`).join('');
    $('#tickerTrack').innerHTML = one + two;
  }

  function pickSpotlight() {
    const now = Date.now();
    const cands = state.stories.filter((s) => s.image && s.location && s.title.length >= 38 && s.title.length <= 135 && (now - new Date(s.publishedAt).getTime()) < 6 * 86400 * 1000);
    cands.sort((a, b) => (b.score - a.score) || (new Date(b.publishedAt) - new Date(a.publishedAt)));
    let pick = cands[0];
    if (!pick) {
      const loose = state.stories.slice().sort((a, b) => b.score - a.score);
      pick = loose[0];
    }
    return pick || null;
  }

  function renderSpotlight() {
    const s = pickSpotlight();
    if (!s) return;
    const cat = catInfo(s.category);
    $('#spotlightCard').className = 'spotlight-card cat-' + cat.id;
    $('#spotlightCard').innerHTML = `
      <div class="spot-media">
        ${posterHTML(cat)}
        ${imgHTML(s, 'spot-img')}
        <span class="chip-cat">${icon(cat.id, 'cat-icon')}${esc(cat.name)}</span>
      </div>
      <div class="spot-body">
        <p class="eyebrow"><span class="pulse-dot" aria-hidden="true"></span> Today’s brightest glimmer</p>
        <h2 class="spot-title" id="spotlight-title"><button type="button" data-open="${esc(s.id)}">${esc(s.title)}</button></h2>
        ${s.summary ? `<p class="spot-summary">${esc(s.summary)}</p>` : ''}
        ${metaHTML(s)}
        <div class="spot-cta">
          <button class="btn btn-primary" type="button" data-open="${esc(s.id)}">Read the story</button>
          <a class="btn btn-ghost" href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener nofollow">Read at ${esc(s.source.name)} ↗</a>
        </div>
      </div>`;
    $('#spotlight').hidden = false;
    const img = $('#spotlightCard img[data-img]');
    if (img) { img.loading = 'eager'; }
    hydrateImages($('#spotlightCard'));
  }

  function animateNumber(el, target) {
    if (reduceMotion) { el.textContent = String(target); return; }
    const start = performance.now(); const dur = 900; const from = 0;
    function tick(now) {
      const p = clamp((now - start) / dur, 0, 1); const e = 1 - Math.pow(1 - p, 3);
      el.textContent = String(Math.round(from + (target - from) * e));
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  function renderSources() {
    const srcs = state.doc.sources || [];
    const ok = srcs.filter((s) => s.ok).length;
    const mins = state.doc.meta.refreshMinutes || 30;
    $('#sourcesStatus').textContent = `${ok} of ${srcs.length} newsrooms answered at the last refresh (${timeAgo(state.doc.generatedAt)}). Next refresh within ${mins} minutes.`;
    $('#sourcesList').innerHTML = srcs.map((s) => {
      const count = s.ok ? `${s.kept} ${s.kept === 1 ? 'story' : 'stories'} in the feed` : 'temporarily unreachable — try again after the next refresh';
      return `<li class="source-item"><span class="source-dot${s.ok ? '' : ' off'}" title="${s.ok ? 'Answered at the last refresh' : 'Did not answer at the last refresh'}"></span><div class="source-main"><a class="source-name" href="${esc(safeUrl(s.homepage))}" target="_blank" rel="noopener">${esc(s.name)} <small>${esc(count)}</small></a><p class="source-about">${esc(s.about || '')}</p></div></li>`;
    }).join('');
    const f = state.doc.meta.filteredOut || {};
    const labels = [['doom', 'led with danger or outrage'], ['bait', 'hype or engagement bait'], ['nonstory', 'filler, ads or listicles'], ['no_signal', 'not clearly good news'], ['dup_title', 'duplicate headlines'], ['dup_url', 'same link twice']];
    const total = ['doom', 'bait', 'nonstory', 'no_signal', 'dup_title', 'dup_url'].reduce((a, k) => a + (f[k] || 0), 0);
    $('#filterStats').innerHTML = `<span class="fstat">The gate removed <b>${total}</b> headlines at the last refresh</span>` + labels.filter(([k]) => f[k]).map(([k, l]) => `<span class="fstat">${esc(l)}: <b>${f[k]}</b></span>`).join('');
  }

  function setupStaticShareLinks() {
    const pageUrl = abs('./').replace(/\/$/, '/');
    const text = 'Open Glimmer — a living atlas of real, good news from around the world. No doom. No bait. ✨';
    $('#shareX').href = 'https://twitter.com/intent/tweet?text=' + encodeURIComponent(text) + '&url=' + encodeURIComponent(pageUrl);
    $('#shareWhatsApp').href = 'https://wa.me/?text=' + encodeURIComponent(text + ' ' + pageUrl);
    $('#shareX').target = '_blank'; $('#shareWhatsApp').target = '_blank';
  }

  function setCommonUi() {
    const meta = state.doc.meta;
    const srcs = state.doc.sources || [];
    const ok = srcs.filter((s) => s.ok).length;
    $('#trustLine').innerHTML = `<b>${ok} independent newsrooms</b> · refreshed every ${meta.refreshMinutes || 30} minutes · updated ${esc(timeAgo(state.doc.generatedAt))} · free, no account, no tracking`;
    $('#footerUpdated').textContent = `Last refreshed ${fullDate(state.doc.generatedAt)} at ${new Date(state.doc.generatedAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`;
    animateNumber($('#statCountries'), meta.countries || 0);
    animateNumber($('#statStories'), meta.total || state.stories.length);
    animateNumber($('#statSources'), ok);
    const sel = $('#regionSelect');
    const regions = (meta.regions || []).slice().sort();
    sel.innerHTML = '<option value="">All regions</option>' + regions.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('');
  }

  function initData(doc) {
    state.doc = doc || {};
    state.doc.meta = state.doc.meta || {};
    state.doc.categories = state.doc.categories || [];
    state.doc.sources = state.doc.sources || [];
    state.catMap = {};
    state.doc.categories.forEach((c) => { state.catMap[c.id] = c; });
    state.stories = (state.doc.stories || []).slice();

    // "new since your last visit" (computed before we overwrite the timestamp)
    const last = Number(store.get('glimmer.lastVisit', '0')) || 0;
    if (last > 0) {
      const fresh = state.stories.filter((s) => new Date(s.firstSeen || s.publishedAt).getTime() > last).length;
      if (fresh > 0) { const el = $('#newSince'); el.textContent = `${fresh} new since your last visit`; el.hidden = false; }
    }
    store.set('glimmer.lastVisit', String(Date.now()));

    setCommonUi();
    renderTicker();
    renderSpotlight();
    renderSources();
    setupStaticShareLinks();
    applyFilters();
    syncSaveButtons();
  }

  /* ---------- the globe ---------- */
  function initGlobe(landDots) {
    const canvas = $('#globe');
    const shell = $('#globeShell');
    const tip = $('#globeTip');
    const loading = $('#globeLoading');
    const ctx = canvas.getContext('2d');
    if (!ctx) { loading.hidden = true; return; }

    const TAU = Math.PI * 2;
    const pts = (landDots || []).map(([lat, lon]) => {
      const la = lat * Math.PI / 180, lo = lon * Math.PI / 180, cl = Math.cos(la);
      return [cl * Math.sin(lo), Math.sin(la), cl * Math.cos(lo)];
    });

    // graticule polylines
    const graticule = [];
    for (let lon = -180; lon < 180; lon += 30) {
      const line = [];
      for (let lat = -60; lat <= 82; lat += 6) {
        const la = lat * Math.PI / 180, lo = lon * Math.PI / 180, cl = Math.cos(la);
        line.push([cl * Math.sin(lo), Math.sin(la), cl * Math.cos(lo)]);
      }
      graticule.push(line);
    }
    [-30, 0, 30, 60].forEach((lat) => {
      const line = []; const la = lat * Math.PI / 180, cl = Math.cos(la), sl = Math.sin(la);
      for (let lon = -180; lon <= 180; lon += 5) { const lo = lon * Math.PI / 180; line.push([cl * Math.sin(lo), sl, cl * Math.cos(lo)]); }
      graticule.push(line);
    });

    // aggregate stories by country
    const byCode = new Map();
    state.stories.forEach((s) => {
      if (!s.location) return;
      const k = s.location.code || s.location.name;
      let m = byCode.get(k);
      if (!m) { m = { code: k, name: s.location.name, lat: s.location.lat, lon: s.location.lon, count: 0, stories: [] }; byCode.set(k, m); }
      m.count++; m.stories.push(s);
    });
    const markers = Array.from(byCode.values()).map((m) => {
      const la = m.lat * Math.PI / 180, lo = m.lon * Math.PI / 180, cl = Math.cos(la);
      return Object.assign(m, { v: [cl * Math.sin(lo), Math.sin(la), cl * Math.cos(lo)], lonRad: lo, latRad: la, phase: ((m.code.charCodeAt(0) || 65) * 7 + (m.code.charCodeAt(1) || 66)) % 17 / 17 });
    });
    markers.sort((a, b) => b.count - a.count);

    let size = 0, cx = 0, cy = 0, R = 0, dpr = 1;
    let inView = true, raf = 0, lastT = 0;
    const positions = new Map();
    const view = { yaw: 0.6, tilt: 0.36, spin: 0.052, vel: 0, dragging: false, moved: 0, lastX: 0, lastY: 0, lastT: 0, lastInteract: 0, hover: null, selected: null, target: null, autoSpin: true };

    function resize() {
      const rect = shell.getBoundingClientRect();
      const s = Math.round(Math.min(rect.width, window.innerHeight * 0.82));
      if (s < 40) return;
      size = s; dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.style.width = s + 'px'; canvas.style.height = s + 'px'; canvas.style.maxWidth = '100%';
      canvas.width = Math.round(s * dpr); canvas.height = Math.round(s * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cx = s / 2; cy = s / 2; R = s * 0.418;
      draw(performance.now());
    }

    function project(v, sy, cyw, st, ct) {
      const x1 = v[0] * cyw + v[2] * sy;
      const z0 = v[2] * cyw - v[0] * sy;
      const y1 = v[1] * ct - z0 * st;
      const z1 = v[1] * st + z0 * ct;
      return [cx + R * x1, cy - R * y1, z1];
    }

    function draw(now) {
      if (!size) return;
      const sy = Math.sin(view.yaw), cyw = Math.cos(view.yaw), st = Math.sin(view.tilt), ct = Math.cos(view.tilt);
      ctx.clearRect(0, 0, size, size);

      // sphere
      const g = ctx.createRadialGradient(cx - R * 0.34, cy - R * 0.38, R * 0.08, cx, cy, R * 1.02);
      g.addColorStop(0, '#253A82'); g.addColorStop(0.42, '#142157'); g.addColorStop(0.8, '#0A1132'); g.addColorStop(1, '#05091C');
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fillStyle = g; ctx.fill();

      // graticule
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,0.055)';
      graticule.forEach((line) => {
        ctx.beginPath(); let pen = false;
        for (let i = 0; i < line.length; i++) {
          const p = project(line[i], sy, cyw, st, ct);
          if (p[2] > 0.02) { if (!pen) { ctx.moveTo(p[0], p[1]); pen = true; } else ctx.lineTo(p[0], p[1]); } else pen = false;
        }
        ctx.stroke();
      });

      // land dots, bucketed by depth
      const bx0 = [], by0 = [], bx1 = [], by1 = [], bx2 = [], by2 = [];
      for (let i = 0; i < pts.length; i++) {
        const p = project(pts[i], sy, cyw, st, ct);
        if (p[2] <= 0.02) continue;
        if (p[2] < 0.36) { bx0.push(p[0], p[1]); }
        else if (p[2] < 0.72) { bx1.push(p[0], p[1]); }
        else { bx2.push(p[0], p[1]); }
      }
      const buckets = [[bx0, 0.95, 0.26], [bx1, 1.32, 0.5], [bx2, 1.68, 0.8]];
      for (let b = 0; b < 3; b++) {
        const arr = buckets[b][0], rr = buckets[b][1];
        ctx.beginPath();
        for (let i = 0; i < arr.length; i += 2) { ctx.moveTo(arr[i] + rr, arr[i + 1]); ctx.arc(arr[i], arr[i + 1], rr, 0, TAU); }
        ctx.fillStyle = 'rgba(255, 214, 160, ' + buckets[b][2] + ')';
        ctx.fill();
      }

      // rim light
      const rim = ctx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
      rim.addColorStop(0, 'rgba(255,220,165,0.55)'); rim.addColorStop(0.45, 'rgba(255,220,165,0.05)'); rim.addColorStop(1, 'rgba(130,170,255,0.28)');
      ctx.lineWidth = 1.2; ctx.strokeStyle = rim; ctx.beginPath(); ctx.arc(cx, cy, R - 0.6, 0, TAU); ctx.stroke();

      // markers
      positions.clear();
      const t = now / 1000;
      markers.forEach((m) => {
        const p = project(m.v, sy, cyw, st, ct);
        positions.set(m.code, { x: p[0], y: p[1], z: p[2], m: m });
        if (p[2] <= 0.06) return;
        const z = p[2];
        const depth = 0.62 + 0.38 * z;
        const strong = (view.hover === m.code || view.selected === m.code);
        const glow = (11 + Math.min(15, m.count * 1.9)) * depth * (strong ? 1.3 : 1);
        ctx.beginPath(); ctx.arc(p[0], p[1], glow, 0, TAU); ctx.fillStyle = strong ? 'rgba(255,196,110,0.26)' : 'rgba(255,176,84,0.14)'; ctx.fill();
        ctx.beginPath(); ctx.arc(p[0], p[1], glow * 0.52, 0, TAU); ctx.fillStyle = 'rgba(255,205,130,0.22)'; ctx.fill();
        // pulse ring
        const prog = ((t * 0.42 + m.phase) % 1);
        const pr = (5 + prog * (17 + Math.min(11, m.count * 1.4))) * depth;
        ctx.beginPath(); ctx.arc(p[0], p[1], pr, 0, TAU);
        ctx.strokeStyle = 'rgba(255,205,130,' + ((1 - prog) * 0.55 * z).toFixed(3) + ')'; ctx.lineWidth = 1.3; ctx.stroke();
        // core
        const cr = (3.1 + Math.min(2.6, m.count * 0.32)) * depth * (strong ? 1.25 : 1);
        ctx.beginPath(); ctx.arc(p[0], p[1], cr, 0, TAU); ctx.fillStyle = strong ? '#FFF8EA' : '#FFE9BE'; ctx.fill();
        ctx.lineWidth = 1.4; ctx.strokeStyle = 'rgba(255,164,72,0.95)'; ctx.stroke();
        if (strong) {
          ctx.beginPath(); ctx.arc(p[0], p[1], cr + 6, 0, TAU); ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 1.4; ctx.stroke();
        }
      });
    }

    function easeInOutCubic(p) { return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; }

    function frame(now) {
      raf = 0;
      if (!size) { resize(); }
      const dt = Math.min(0.05, (now - (lastT || now)) / 1000);
      lastT = now;
      if (view.target) {
        const tg = view.target;
        const p = clamp((now - tg.start) / tg.dur, 0, 1);
        const e = easeInOutCubic(p);
        view.yaw = tg.startYaw + tg.delta * e;
        view.tilt = tg.startTilt + (tg.endTilt - tg.startTilt) * e;
        if (p >= 1) {
          view.yaw = tg.startYaw + tg.delta;
          view.selected = tg.code;
          view.target = null;
          view.lastInteract = performance.now();
          const cb = tg.done; if (cb) setTimeout(cb, 260);
        }
      } else {
        if (!view.dragging) {
          if (Math.abs(view.vel) > 0.002) { view.yaw += view.vel * dt; view.vel *= Math.pow(0.04, dt); }
          const idle = now - view.lastInteract > 2400;
          if (view.autoSpin && idle && !view.hover && !reduceMotion) view.yaw += view.spin * dt;
        }
      }
      draw(now);
      schedule();
    }

    function schedule() {
      if (raf) return;
      // A spin-to-target keeps animating even when the user triggered it from
      // the top bar, so its completion callback always runs.
      if (document.hidden || (!inView && !view.target)) return;
      raf = requestAnimationFrame(frame);
    }

    function markerAt(px, py) {
      let best = null, bestD = 1e9;
      positions.forEach((p) => {
        if (p.z <= 0.1) return;
        const d = Math.hypot(px - p.x, py - p.y);
        const reach = Math.max(20, 13 + Math.min(14, p.m.count * 1.6));
        if (d < reach && d < bestD) { best = p; bestD = d; }
      });
      return best;
    }

    function showTip(hit) {
      if (!hit) { tip.hidden = true; return; }
      const n = hit.m.count;
      tip.innerHTML = `${esc(hit.m.name)}<small>${n} ${n === 1 ? 'story' : 'stories'} · tap to view</small>`;
      tip.style.left = hit.x + 'px'; tip.style.top = hit.y + 'px';
      tip.hidden = false;
    }

    function setHover(code) {
      if (view.hover === code) return;
      view.hover = code;
      canvas.classList.toggle('clickable', !!code);
      if (!code) { tip.hidden = true; return; }
      const pos = positions.get(code);
      if (pos) showTip(pos);
    }

    function pickCountry(m) {
      clearFilter('all');
      state.country = m.code; state.countryName = m.name;
      applyFilters();
      const target = $('#stories');
      if (target) target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      showToast(`${m.count} good ${m.count === 1 ? 'thing' : 'things'} from ${m.name} — scroll down to read`);
    }

    function localPos(e) {
      const r = canvas.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    }

    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      view.dragging = true; view.moved = 0; view.vel = 0; view.target = null;
      view.lastX = e.clientX; view.lastY = e.clientY; view.lastT = performance.now();
      view.lastInteract = performance.now();
      canvas.classList.add('dragging');
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      tip.hidden = true;
    });
    canvas.addEventListener('pointermove', (e) => {
      const [px, py] = localPos(e);
      if (view.dragging) {
        const dx = e.clientX - view.lastX, dy = e.clientY - view.lastY;
        view.moved += Math.abs(dx) + Math.abs(dy);
        view.yaw += dx * 0.0066;
        view.tilt = clamp(view.tilt + dy * 0.0042, -0.06, 0.95);
        const now = performance.now(); const dt = Math.max(8, now - view.lastT);
        view.vel = (dx * 0.0066) / (dt / 1000);
        view.vel = clamp(view.vel, -7, 7);
        view.lastX = e.clientX; view.lastY = e.clientY; view.lastT = now; view.lastInteract = now;
      } else {
        const hit = markerAt(px, py);
        if (hit) { setHover(hit.m.code); const pos = positions.get(hit.m.code); if (pos) showTip(pos); }
        else setHover(null);
      }
    });
    function endDrag(e) {
      if (!view.dragging) return;
      view.dragging = false; canvas.classList.remove('dragging'); view.lastInteract = performance.now();
      if (view.moved < 8) {
        const [px, py] = localPos(e);
        const hit = markerAt(px, py);
        if (hit) { view.vel = 0; pickCountry(hit.m); }
      }
      tip.hidden = true;
    }
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', () => { view.dragging = false; canvas.classList.remove('dragging'); tip.hidden = true; });
    canvas.addEventListener('pointerleave', () => { if (!view.dragging) setHover(null); });

    function spinTo(code, done) {
      const m = markers.find((x) => x.code === code);
      if (!m) { if (done) done(); return; }
      let targetYaw = -m.lonRad;
      let delta = ((targetYaw - view.yaw + Math.PI) % TAU + TAU) % TAU - Math.PI;
      if (Math.abs(delta) < 1.3) delta += delta >= 0 ? TAU : -TAU;
      const endTilt = clamp(m.latRad * 0.72, 0.06, 0.78);
      view.hover = null; view.vel = 0; tip.hidden = true;
      if (reduceMotion) {
        view.yaw = targetYaw; view.tilt = endTilt; view.selected = code; view.lastInteract = performance.now();
        draw(performance.now()); if (done) setTimeout(done, 80); schedule(); return;
      }
      view.target = { startYaw: view.yaw, delta: delta, startTilt: view.tilt, endTilt: endTilt, start: performance.now(), dur: 1500, code: code, done: done };
      schedule();
    }

    function randomGood() {
      if (view.target) return;
      const pool = state.stories.filter((s) => s.location).slice(0, 120);
      const all = pool.length ? pool : state.stories;
      if (!all.length) return;
      const s = all[Math.floor(Math.random() * all.length)];
      if (s.location) {
        showToast(`Spinning the globe to ${s.location.name}…`);
        if (shell && shell.scrollIntoView) shell.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
        spinTo(s.location.code || s.location.name, () => openStory(s.id));
      } else openStory(s.id);
    }

    $('#heroGlimmer').addEventListener('click', randomGood);
    $('#glimmerBtn').addEventListener('click', randomGood);
    $('#spinBtn').addEventListener('click', () => {
      if (view.target) return;
      const located = markers.filter((m) => m.code !== view.selected);
      if (!located.length) { showToast('No lights to spin to yet.'); return; }
      const m = located[Math.floor(Math.random() * located.length)];
      showToast(`Spinning to ${m.name}…`);
      spinTo(m.code);
    });

    if ('IntersectionObserver' in window) {
      new IntersectionObserver((entries) => { inView = entries[0].isIntersecting; if (inView) schedule(); }, { threshold: 0.05 }).observe(shell);
    }
    document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(); });
    if ('ResizeObserver' in window) new ResizeObserver(() => resize()).observe(shell);
    window.addEventListener('resize', resize);

    resize();
    loading.hidden = true;
    schedule();
    if (view.target) schedule();
    state.globe = { spinTo: spinTo, randomGood: randomGood, markers: markers.length };
  }

  /* ---------- story dialog ---------- */
  function dialogHTML(s, archived) {
    const cat = catInfo(s.category);
    const saved = state.saved.has(s.id);
    const loc = s.location ? `<span class="dot">·</span><span class="loc">${icon('location', '', 12)}${esc(s.location.name)}</span>` : '';
    return `
      <div class="dlg-media cat-${esc(cat.id)}">
        ${posterHTML(cat)}
        ${imgHTML(s, 'dlg-img')}
        <span class="chip-cat">${icon(cat.id, 'cat-icon')}${esc(cat.name)}</span>
      </div>
      <div class="dlg-body">
        <p class="meta"><a class="src" href="${esc(safeUrl(s.source.homepage))}" target="_blank" rel="noopener" style="text-decoration:none">${esc(s.source.name)}</a><span class="dot">·</span><time datetime="${esc(s.publishedAt)}">${esc(fullDate(s.publishedAt))}</time>${loc}</p>
        <h2 id="dlgTitle">${esc(s.title)}</h2>
        ${s.summary ? `<p class="dlg-summary">${esc(s.summary)}</p>` : ''}
        <div class="dlg-cta">
          <a class="btn btn-primary" href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener nofollow">Read the full story at ${esc(s.source.name)} ↗</a>
          <button class="btn btn-ghost dlg-save" type="button" data-save="${esc(s.id)}" aria-pressed="${saved}">${saved ? 'In your jar ✓' : 'Save to my jar'}</button>
        </div>
        <div class="dlg-actions">
          <button class="text-btn" type="button" data-copy-link="${esc(s.id)}">${icon('share', '', 14)} Copy link to this story</button>
          <button class="text-btn" type="button" data-share="${esc(s.id)}">Share…</button>
          <a class="text-btn" href="s/${esc(s.id)}/" >Open full page ↗</a>
        </div>
        <p class="dlg-note">${archived ? '<span class="arch">From the Open Glimmer archive — this story has left the live feed, but the link still works.</span>' : ''}Headline, excerpt and image come from ${esc(s.source.name)}. Open Glimmer never rewrites or invents stories. Time shown is the publisher’s publish time.</p>
      </div>`;
  }

  async function openStory(id, opts) {
    const o = opts || {};
    let s = findLive(id); let archived = false;
    if (!s) {
      await ensureArchive();
      s = ((state.archive && state.archive.stories) || []).find((x) => x.id === id);
      archived = !!s;
    }
    if (!s) { showToast('That glimmer has drifted away. Try another one.'); return; }
    const dlg = $('#storyDialog');
    $('#dlgContent').innerHTML = dialogHTML(s, archived);
    const img = $('#dlgContent img[data-img]');
    if (img) img.loading = 'eager';
    hydrateImages($('#dlgContent'));
    $('#dlgContent').scrollTop = 0;
    state.modalId = id;
    if (!dlg.open) {
      dlg.showModal();
      document.body.classList.add('modal-open');
      try { dlg.querySelector('.dlg-scroll').scrollTop = 0; } catch (e) { /* ignore */ }
      if (!o.fromHistory) {
        try { history.pushState({ story: id }, '', location.pathname + '?story=' + encodeURIComponent(id) + location.hash); pushedForModal = true; } catch (e) { /* file:// */ }
      }
    }
  }

  function wireDialog() {
    const dlg = $('#storyDialog');
    $('#dlgClose').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => {
      document.body.classList.remove('modal-open');
      state.modalId = null;
      if (closingFromHistory) { closingFromHistory = false; return; }
      if (pushedForModal) { pushedForModal = false; try { history.back(); } catch (e) { /* ignore */ } }
      else if (new URLSearchParams(location.search).has('story')) {
        try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) { /* ignore */ }
      }
    });
    window.addEventListener('popstate', () => {
      const id = new URLSearchParams(location.search).get('story');
      if (id) openStory(id, { fromHistory: true });
      else if (dlg.open) { closingFromHistory = true; dlg.close(); }
    });
  }

  /* ---------- event wiring ---------- */
  function wireUi() {
    // global click delegation (cards, ticker, spotlight, dialog action buttons)
    document.addEventListener('click', (e) => {
      const t = e.target;
      const saveEl = t.closest('[data-save]');
      if (saveEl) { e.preventDefault(); e.stopPropagation(); toggleSave(saveEl.dataset.save); return; }
      const shareEl = t.closest('[data-share]');
      if (shareEl) { e.preventDefault(); e.stopPropagation(); shareStory(findAny(shareEl.dataset.share)); return; }
      const copyEl = t.closest('[data-copy-link]');
      if (copyEl) { e.preventDefault(); const s = findAny(copyEl.dataset.copyLink); if (s) copyText(shareUrlFor(s), 'Story link copied — go spread the good ✨'); return; }
      const openEl = t.closest('[data-open]');
      if (openEl) { e.preventDefault(); openStory(openEl.dataset.open); return; }
      const card = t.closest('.card');
      if (card && !t.closest('a, button')) { openStory(card.dataset.id); return; }
      const clearEl = t.closest('[data-clear]');
      if (clearEl) { e.preventDefault(); clearFilter(clearEl.dataset.clear); return; }
      const chip = t.closest('#catChips .chip');
      if (chip) {
        if (chip.hasAttribute('data-saved-chip')) { state.savedOnly = !state.savedOnly; if (state.savedOnly) $('#jarBtn').setAttribute('aria-pressed', 'true'); applyFilters(); }
        else if (chip.dataset.cat) { state.category = chip.dataset.cat; applyFilters(); }
        return;
      }
    });

    // topbar jar button
    $('#jarBtn').addEventListener('click', () => {
      state.savedOnly = !state.savedOnly;
      applyFilters();
      if (state.savedOnly) { $('#stories').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' }); showToast(state.saved.size ? 'Showing the stories in your jar' : 'Your jar is empty — tap the heart on a story to keep it'); }
    });

    // search
    let searchTimer = 0;
    const input = $('#searchInput');
    input.addEventListener('input', () => {
      $('#searchClear').hidden = !input.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { state.query = input.value.trim(); applyFilters(); }, 160);
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && input.value) { input.value = ''; state.query = ''; $('#searchClear').hidden = true; applyFilters(); e.stopPropagation(); } });
    $('#searchClear').addEventListener('click', () => { input.value = ''; input.focus(); state.query = ''; $('#searchClear').hidden = true; applyFilters(); });

    // selects
    $('#regionSelect').addEventListener('change', (e) => {
      state.region = e.target.value;
      if (state.country) {
        const st = state.stories.find((s) => s.location && s.location.code === state.country);
        if (st && state.region && st.location.region !== state.region) { state.country = ''; state.countryName = ''; }
      }
      applyFilters();
    });
    $('#sortSelect').addEventListener('change', (e) => { state.sort = e.target.value; applyFilters(); });

    // load more / empty-state clear
    $('#loadMore').addEventListener('click', () => { state.visible += PAGE; renderFeed(false); });
    $('#clearFilters').addEventListener('click', () => clearFilter('all'));

    // contribute copy link
    $('#copySite').addEventListener('click', () => copyText(abs('./'), 'Link copied — go make someone’s day ✨'));

    // keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (e.target && e.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
        if ($('#storyDialog').open) return;
        e.preventDefault(); input.focus();
      }
    });

    // topbar scroll state
    const topbar = $('#topbar');
    const onScroll = () => topbar.classList.toggle('scrolled', window.scrollY > 8);
    window.addEventListener('scroll', onScroll, { passive: true }); onScroll();
  }

  function initReveal() {
    const els = $$('.reveal');
    if (!('IntersectionObserver' in window) || reduceMotion) { els.forEach((el) => el.classList.add('in')); return; }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    els.forEach((el) => io.observe(el));
  }

  function showLoadError(err) {
    $('#feedGrid').setAttribute('aria-busy', 'false');
    $('#feedGrid').innerHTML = `<div class="empty" style="grid-column:1/-1"><p class="empty-emoji" aria-hidden="true">🌙</p><h3>The feed is taking a little nap.</h3><p>We could not load today’s stories (${esc(err && err.message ? err.message : 'network error')}). Check your connection, or read the raw RSS feed at <a href="feed.xml" style="color:var(--gold)">feed.xml</a>.</p><button class="btn btn-primary" type="button" onclick="location.reload()">Try again</button></div>`;
    $('#feedStatus').textContent = 'Stories could not be loaded right now.';
    const gl = $('#globeLoading'); if (gl) gl.hidden = true;
  }

  async function boot() {
    renderSkeletons();
    wireUi();
    wireDialog();
    initReveal();
    try {
      const [doc, land] = await Promise.all([
        fetch(abs('data/stories.json'), { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }),
        fetch(abs('assets/land-dots.json'), { cache: 'force-cache' }).then((r) => (r.ok ? r.json() : { dots: [] })).catch(() => ({ dots: [] }))
      ]);
      initData(doc);
      initGlobe(land && land.dots ? land.dots : []);
      const deepId = new URLSearchParams(location.search).get('story');
      if (deepId) openStory(deepId, { fromHistory: true });
    } catch (err) {
      showLoadError(err);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
