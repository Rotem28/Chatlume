/**
 * ============================================================================
 * Exported chat: interactive features
 * ============================================================================
 * Runs inside an exported .html (export.js copies this function's source into
 * a <script> in the file), so it must stay self-contained: no imports, no
 * outside variables, nothing fetched. Everything works offline, from a
 * file:// or content:// address, on a phone or a computer:
 *
 *   - a top bar with the chat's title and three actions
 *   - search: every match marked, a counter, previous / next
 *   - a floating date while scrolling, and a list of days to jump to
 *   - photos open full screen: pinch or double-tap to zoom, drag to pan,
 *     swipe for the next one, swipe down or Esc to close
 *   - a media gallery: photos and videos, documents, links
 *   - WhatsApp-style voice notes: play button, seek bar, 1× / 1.5× / 2×
 *
 * Message text is only ever read and wrapped (textContent, text nodes),
 * never parsed as HTML, so nothing in a chat can turn into markup here.
 * Without JavaScript the file still shows the whole chat as before.
 * ============================================================================
 */
export function chatlumeExportRuntime() {
  'use strict';
  var doc = document;
  if (doc.documentElement.hasAttribute('data-ce-boot')) return;
  doc.documentElement.setAttribute('data-ce-boot', '');
  // This script sits above the messages, so the bar shows at once; the rest
  // starts when the whole file has been read (start(), at DOMContentLoaded).
  // A file with its attachments inside can take a while to read on a phone.
  var list = null;
  var ready = false;
  var queued = null;
  var actions = {};
  function whenReady(name) {
    return function () {
      if (ready) { actions[name](this); return; }
      queued = { name: name, from: this };
      bar.classList.add('ce-waiting');
    };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  function el(tag, cls, text) {
    var node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function button(cls, label, glyph) {
    var b = el('button', cls, glyph);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.title = label;
    return b;
  }
  function on(node, type, fn, opts) { node.addEventListener(type, fn, opts || false); }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function fmtTime(s) {
    if (!isFinite(s) || s < 0) return '0:00';
    s = Math.floor(s);
    var m = Math.floor(s / 60), h = Math.floor(m / 60);
    var ss = (s % 60 < 10 ? '0' : '') + (s % 60);
    return h ? h + ':' + (m % 60 < 10 ? '0' : '') + (m % 60) + ':' + ss : m + ':' + ss;
  }

  // Which day each message belongs to: one pass over the chat, made the
  // first time it is needed.
  var dates = [];
  var dayMap = null;
  var dayCounts = null;
  function dayOf(node) {
    if (!dayMap) {
      dayMap = new Map();
      dayCounts = new Map();
      var label = '', current = null;
      // Rows sit in day blocks (<section class="ce-day">); walk them in order.
      var items = list.querySelectorAll('.ce-date, .ce-row, .ce-system');
      for (var i = 0; i < items.length; i++) {
        var c = items[i];
        if (c.classList.contains('ce-date')) { label = c.textContent; current = c; dayCounts.set(c, 0); continue; }
        dayMap.set(c, label);
        if (current && c.classList.contains('ce-row')) dayCounts.set(current, dayCounts.get(current) + 1);
      }
    }
    var row = node.closest('.ce-row, .ce-system');
    return row ? dayMap.get(row) || '' : '';
  }

  // Scroll a message into view and flash it.
  function reveal(node, block) {
    var row = node.closest('.ce-row, .ce-system, .ce-date') || node;
    row.scrollIntoView({ block: block || 'center' });
    row.classList.remove('ce-flash');
    void row.offsetWidth;
    row.classList.add('ce-flash');
    setTimeout(function () { row.classList.remove('ce-flash'); }, 1600);
  }

  // ── Dialogs (sheets) ──────────────────────────────────────────────────────
  var openSheet = null;
  function makeSheet(title, cls) {
    var wrap = el('div', 'ce-sheet ' + (cls || ''));
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', title);
    wrap.hidden = true;
    var panel = el('div', 'ce-sheet-panel');
    var head = el('div', 'ce-sheet-head');
    var h = el('h2', 'ce-sheet-title', title);
    var close = button('ce-icon-btn', 'Close', '✕');
    head.appendChild(h);
    head.appendChild(close);
    var body = el('div', 'ce-sheet-body');
    panel.appendChild(head);
    panel.appendChild(body);
    wrap.appendChild(panel);
    doc.body.appendChild(wrap);
    var api = {
      node: wrap, body: body, head: head, returnFocus: null,
      open: function (from) {
        if (openSheet && openSheet !== api) openSheet.close(true);
        api.returnFocus = from || doc.activeElement;
        wrap.hidden = false;
        if (api.onOpen) api.onOpen();
        doc.documentElement.classList.add('ce-locked');
        openSheet = api;
        (wrap.querySelector('[data-autofocus]') || close).focus({ preventScroll: true });
      },
      close: function (silent) {
        if (wrap.hidden) return;
        wrap.hidden = true;
        doc.documentElement.classList.remove('ce-locked');
        if (openSheet === api) openSheet = null;
        if (!silent && api.returnFocus && api.returnFocus.focus) api.returnFocus.focus();
      }
    };
    on(close, 'click', function () { api.close(); });
    on(wrap, 'click', function (e) { if (e.target === wrap) api.close(); });
    return api;
  }

  // ── Top bar ───────────────────────────────────────────────────────────────
  var header = doc.querySelector('.ce-header h1');
  var bar = el('div', 'ce-bar');
  var barTitle = el('div', 'ce-bar-title', header ? header.textContent : 'Chat');
  var searchBtn = button('ce-icon-btn', 'Search in chat', '🔍');
  var dateBtn = button('ce-icon-btn', 'Jump to date', '📅');
  var galleryBtn = button('ce-icon-btn', 'Media, links and docs', '🖼️');
  barTitle.setAttribute('dir', 'auto');
  var barStatus = el('span', 'ce-bar-status', 'Loading chat…');
  barStatus.setAttribute('role', 'status');
  bar.classList.add('ce-loading');
  bar.appendChild(barTitle);
  bar.appendChild(barStatus);
  bar.appendChild(searchBtn);
  bar.appendChild(dateBtn);
  bar.appendChild(galleryBtn);
  on(searchBtn, 'click', whenReady('search'));
  on(dateBtn, 'click', whenReady('dates'));
  on(galleryBtn, 'click', whenReady('gallery'));

  // Search row, shown in place of the title.
  var searchRow = el('div', 'ce-search');
  searchRow.hidden = true;
  var searchInput = el('input', 'ce-search-input');
  searchInput.type = 'search';
  searchInput.placeholder = 'Search…';
  searchInput.setAttribute('aria-label', 'Search in chat');
  searchInput.setAttribute('dir', 'auto');
  searchInput.setAttribute('enterkeyhint', 'search');
  var searchCount = el('span', 'ce-search-count');
  searchCount.setAttribute('aria-live', 'polite');
  var prevBtn = button('ce-icon-btn', 'Previous match', '▲');
  var nextBtn = button('ce-icon-btn', 'Next match', '▼');
  var closeSearchBtn = button('ce-icon-btn', 'Close search', '✕');
  [searchInput, searchCount, prevBtn, nextBtn, closeSearchBtn].forEach(function (n) { searchRow.appendChild(n); });
  bar.appendChild(searchRow);

  var wrapEl = doc.querySelector('.ce-wrap') || doc.body;
  wrapEl.insertBefore(bar, wrapEl.firstChild);

  if (doc.readyState === 'loading') on(doc, 'DOMContentLoaded', start);
  else start();

  function start() {
  list = doc.querySelector('.ce-list');
  if (!list) { bar.remove(); return; }
  dates = Array.prototype.slice.call(list.querySelectorAll('.ce-date'));
  if (!dates.length) dateBtn.remove();

  // ── Search ──────────────────────────────────────────────────────────────
  // Matches are kept as Ranges and painted with the CSS Custom Highlight API,
  // so the page itself never changes: no re-layout of a long chat, nothing to
  // undo. Where that API is missing, only the current match is wrapped in a
  // <mark>, and unwrapped when the search moves on.
  var hits = [];
  var current = -1;
  var searchTimer = 0;
  var SEARCH_SCOPE = '.ce-text, .ce-system, .ce-sender, .ce-media-name, .ce-share';
  var MAX_HITS = 5000;
  var HL = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function';
  var fallbackMark = null;

  function unwrapFallback() {
    if (!fallbackMark || !fallbackMark.parentNode) { fallbackMark = null; return; }
    var parent = fallbackMark.parentNode;
    while (fallbackMark.firstChild) parent.insertBefore(fallbackMark.firstChild, fallbackMark);
    parent.removeChild(fallbackMark);
    parent.normalize();
    fallbackMark = null;
  }
  function clearHits() {
    if (HL) { CSS.highlights.delete('ce-hit'); CSS.highlights.delete('ce-hit-now'); }
    unwrapFallback();
    hits = [];
    current = -1;
  }

  function runSearch() {
    clearHits();
    var query = searchInput.value.trim();
    if (!query) { searchCount.textContent = ''; updateNav(); return; }
    var needle = query.toLocaleLowerCase();
    var scopes = list.querySelectorAll(SEARCH_SCOPE);
    for (var s = 0; s < scopes.length && hits.length < MAX_HITS; s++) {
      var walker = doc.createTreeWalker(scopes[s], NodeFilter.SHOW_TEXT, null);
      while (walker.nextNode() && hits.length < MAX_HITS) {
        var node = walker.currentNode;
        var value = node.nodeValue;
        var lower = value.toLocaleLowerCase();
        // Case-insensitive; if lower-casing changes the length (a few rare
        // letters do), this node is matched exactly instead.
        var hay = lower.length === value.length ? lower : value;
        var pin = hay === lower ? needle : query;
        var at = hay.indexOf(pin);
        while (at >= 0 && hits.length < MAX_HITS) {
          var range = doc.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + pin.length);
          hits.push(range);
          at = hay.indexOf(pin, at + pin.length);
        }
      }
    }
    if (!hits.length) {
      searchCount.textContent = 'No results';
      updateNav();
      return;
    }
    if (HL) CSS.highlights.set('ce-hit', new Highlight(...hits));
    // Start at the first match from where the reader is, like WhatsApp.
    // Matches are in page order, so a binary search finds it in a few steps.
    var top = bar.getBoundingClientRect().bottom;
    var lo = 0, hi = hits.length - 1, start = 0;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (hits[mid].getBoundingClientRect().top >= top) { start = mid; hi = mid - 1; } else lo = mid + 1;
    }
    if (lo >= hits.length) start = 0;
    goTo(start);
  }

  function goTo(index) {
    if (!hits.length) return;
    current = (index + hits.length) % hits.length;
    var range = hits[current];
    var holder = range.startContainer.parentElement;
    if (HL) {
      CSS.highlights.set('ce-hit-now', new Highlight(range));
    } else {
      unwrapFallback();
      fallbackMark = el('mark', 'ce-hit ce-hit-now');
      range.surroundContents(fallbackMark);
      holder = fallbackMark;
    }
    // Bring the message on screen, then centre the match itself.
    var row = holder && (holder.closest('.ce-row, .ce-system') || holder);
    if (row) row.scrollIntoView({ block: 'center' });
    var r = (fallbackMark || range).getBoundingClientRect();
    if (r.height) window.scrollBy(0, r.top + r.height / 2 - innerHeight / 2);
    searchCount.textContent = (current + 1) + ' / ' + hits.length + (hits.length >= MAX_HITS ? '+' : '');
    updateNav();
  }
  function updateNav() {
    prevBtn.disabled = nextBtn.disabled = hits.length < 2;
  }

  function openSearch() {
    bar.classList.add('ce-searching');
    searchRow.hidden = false;
    searchInput.focus();
    searchInput.select();
  }
  function closeSearch() {
    clearTimeout(searchTimer);
    clearHits();
    searchInput.value = '';
    searchCount.textContent = '';
    searchRow.hidden = true;
    bar.classList.remove('ce-searching');
    searchBtn.focus();
  }
  actions.search = openSearch;
  on(closeSearchBtn, 'click', closeSearch);
  on(prevBtn, 'click', function () { goTo(current - 1); });
  on(nextBtn, 'click', function () { goTo(current + 1); });
  on(searchInput, 'input', function () {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 250);
  });
  on(searchInput, 'keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (searchTimer && !hits.length) { clearTimeout(searchTimer); runSearch(); return; }
      goTo(current + (e.shiftKey ? -1 : 1));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeSearch();
    }
  });
  updateNav();

  // ── Floating date + jump to date ──────────────────────────────────────────
  var floatDate = el('div', 'ce-float-date');
  floatDate.setAttribute('aria-hidden', 'true');
  doc.body.appendChild(floatDate);
  var floatTimer = 0;
  var ticking = false;

  function dateAtTop() {
    var top = bar.getBoundingClientRect().bottom + 2;
    var lo = 0, hi = dates.length - 1, found = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (dates[mid].getBoundingClientRect().top <= top) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return found;
  }
  function updateFloat() {
    ticking = false;
    if (!dates.length) return;
    var i = dateAtTop();
    if (i < 0) { floatDate.classList.remove('show'); return; }
    floatDate.textContent = dates[i].textContent;
    floatDate.style.top = (bar.getBoundingClientRect().bottom + 6) + 'px';
    // The real header is right there: no need for a second one.
    var next = dates[i + 1];
    var barBottom = bar.getBoundingClientRect().bottom;
    var hide = next && next.getBoundingClientRect().top < barBottom + 40;
    floatDate.classList.toggle('show', !hide);
    clearTimeout(floatTimer);
    floatTimer = setTimeout(function () { floatDate.classList.remove('show'); }, 1500);
  }
  on(window, 'scroll', function () {
    if (!ticking) { ticking = true; requestAnimationFrame(updateFloat); }
  }, { passive: true });

  var dateSheet = null;
  var dateFilter, dateButtons;
  function buildDateSheet() {
    dateSheet = makeSheet('Jump to date', 'ce-date-sheet');
    dateFilter = el('input', 'ce-sheet-filter');
    dateFilter.type = 'search';
    dateFilter.placeholder = 'Filter days, e.g. 2024';
    dateFilter.setAttribute('aria-label', 'Filter days');
    dateFilter.setAttribute('data-autofocus', '');
    var dateList = el('div', 'ce-date-list');
    dateSheet.body.appendChild(dateFilter);
    dateSheet.body.appendChild(dateList);
    dayOf(list);
    var frag = doc.createDocumentFragment();
    dateButtons = dates.map(function (d, i) {
      var b = el('button', 'ce-date-item');
      b.type = 'button';
      var count = dayCounts.get(d) || 0;
      b.appendChild(el('span', null, d.textContent));
      b.appendChild(el('small', null, count + (count === 1 ? ' message' : ' messages')));
      b.dataset.index = String(i);
      frag.appendChild(b);
      return b;
    });
    dateList.appendChild(frag);
    on(dateList, 'click', function (e) {
      var b = e.target.closest('.ce-date-item');
      if (!b) return;
      dateSheet.close(true);
      reveal(dates[Number(b.dataset.index)], 'start');
      dateBtn.focus();
    });
    on(dateFilter, 'input', function () {
      var q = dateFilter.value.trim().toLocaleLowerCase();
      dateButtons.forEach(function (b, i) { b.hidden = q && dates[i].textContent.toLocaleLowerCase().indexOf(q) < 0; });
    });
    dateSheet.onOpen = function () {
      dateFilter.value = '';
      dateButtons.forEach(function (b) { b.hidden = false; b.classList.remove('current'); });
      var i = Math.max(0, dateAtTop());
      if (dateButtons[i]) {
        dateButtons[i].classList.add('current');
        dateButtons[i].scrollIntoView({ block: 'center' });
      }
    };
  }
  actions.dates = function (from) {
    if (!dateSheet) buildDateSheet();
    dateSheet.open(from || dateBtn);
  };
  on(floatDate, 'click', function () { actions.dates(dateBtn); });

  // ── Photos full screen ────────────────────────────────────────────────────
  var photos = Array.prototype.slice.call(list.querySelectorAll('img.ce-media-preview'));
  var lb = el('div', 'ce-lightbox');
  lb.setAttribute('role', 'dialog');
  lb.setAttribute('aria-modal', 'true');
  lb.setAttribute('aria-label', 'Photo');
  lb.hidden = true;
  var lbTop = el('div', 'ce-lb-top');
  var lbInfo = el('div', 'ce-lb-info');
  var lbWho = el('div', 'ce-lb-who');
  var lbWhen = el('div', 'ce-lb-when');
  lbInfo.appendChild(lbWho);
  lbInfo.appendChild(lbWhen);
  var lbShow = button('ce-icon-btn', 'Show in chat', '💬');
  var lbSave = el('a', 'ce-icon-btn', '⬇');
  lbSave.setAttribute('aria-label', 'Save photo');
  lbSave.title = 'Save photo';
  var lbClose = button('ce-icon-btn', 'Close', '✕');
  [lbInfo, lbShow, lbSave, lbClose].forEach(function (n) { lbTop.appendChild(n); });
  var stage = el('div', 'ce-lb-stage');
  var lbImg = el('img', 'ce-lb-img');
  lbImg.alt = '';
  lbImg.draggable = false;
  stage.appendChild(lbImg);
  var lbPrev = button('ce-lb-nav prev', 'Previous photo', '‹');
  var lbNext = button('ce-lb-nav next', 'Next photo', '›');
  var lbCount = el('div', 'ce-lb-count');
  [lbTop, stage, lbPrev, lbNext, lbCount].forEach(function (n) { lb.appendChild(n); });
  doc.body.appendChild(lb);

  var lbIndex = -1;
  var lbReturn = null;
  var view = { s: 1, x: 0, y: 0 };
  function applyView(animate) {
    lbImg.style.transition = animate ? 'transform .2s ease' : 'none';
    lbImg.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.s + ')';
    lb.classList.toggle('zoomed', view.s > 1.01);
  }
  function resetView(animate) { view.s = 1; view.x = 0; view.y = 0; applyView(animate); }
  function clampView() {
    var w = lbImg.offsetWidth, h = lbImg.offsetHeight;
    var mx = Math.max(0, (w * view.s - stage.clientWidth) / 2);
    var my = Math.max(0, (h * view.s - stage.clientHeight) / 2);
    view.x = clamp(view.x, -mx, mx);
    view.y = clamp(view.y, -my, my);
  }
  function showPhoto(i) {
    if (!photos.length) return;
    lbIndex = (i + photos.length) % photos.length;
    var src = photos[lbIndex];
    lbImg.src = src.getAttribute('src');
    lbImg.alt = src.alt || '';
    var row = src.closest('.ce-row');
    var sender = row && row.querySelector('.ce-sender');
    var time = row && row.querySelector('.ce-time');
    lbWho.textContent = sender ? sender.textContent : (row && row.classList.contains('sent') ? 'You' : (src.alt || 'Photo'));
    lbWhen.textContent = [dayOf(src), time ? time.textContent : ''].filter(Boolean).join(' · ');
    lbSave.href = src.getAttribute('src');
    lbSave.setAttribute('download', src.alt || 'photo');
    lbCount.textContent = (lbIndex + 1) + ' / ' + photos.length;
    lbPrev.hidden = lbNext.hidden = photos.length < 2;
    resetView(false);
  }
  function openPhoto(i, from) {
    if (openSheet) openSheet.close(true);
    lbReturn = from || doc.activeElement;
    lb.hidden = false;
    doc.documentElement.classList.add('ce-locked');
    showPhoto(i);
    lbClose.focus();
  }
  function closePhoto() {
    if (lb.hidden) return;
    lb.hidden = true;
    lbImg.removeAttribute('src');
    doc.documentElement.classList.remove('ce-locked');
    if (lbReturn && lbReturn.focus) lbReturn.focus();
  }
  // One listener for every photo in the chat, not one per photo.
  photos.forEach(function (img) {
    img.classList.add('ce-zoomable');
    if (!img.closest('a')) {
      img.tabIndex = 0;
      img.setAttribute('role', 'button');
      img.setAttribute('aria-label', 'Open photo ' + (img.alt || ''));
    }
  });
  function photoFrom(target) {
    if (!target || !target.closest) return null;
    var link = target.closest('a.ce-media-preview-link');
    var img = link ? link.querySelector('img.ce-media-preview') : target.closest('img.ce-media-preview');
    return img && list.contains(img) ? { img: img, from: link || img } : null;
  }
  on(list, 'click', function (e) {
    var hit = photoFrom(e.target);
    if (!hit) return;
    e.preventDefault();
    openPhoto(photos.indexOf(hit.img), hit.from);
  });
  on(list, 'keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (!e.target.matches || !e.target.matches('img.ce-media-preview')) return;
    e.preventDefault();
    openPhoto(photos.indexOf(e.target), e.target);
  });
  on(lbClose, 'click', closePhoto);
  on(lbPrev, 'click', function () { showPhoto(lbIndex - 1); });
  on(lbNext, 'click', function () { showPhoto(lbIndex + 1); });
  on(lbShow, 'click', function () {
    var img = photos[lbIndex];
    closePhoto();
    reveal(img);
  });

  // Gestures: one finger swipes (or pans when zoomed), two fingers pinch,
  // a double tap zooms in at that spot or back out.
  var pointers = {};
  var gesture = null;
  var lastTap = 0;
  function pts() { return Object.keys(pointers).map(function (k) { return pointers[k]; }); }
  function local(p) {
    var r = stage.getBoundingClientRect();
    return { x: p.x - r.left - r.width / 2, y: p.y - r.top - r.height / 2 };
  }
  function zoomAt(point, s) {
    var p = local(point);
    var k = s / view.s;
    view.x = p.x - k * (p.x - view.x);
    view.y = p.y - k * (p.y - view.y);
    view.s = s;
    if (view.s <= 1.01) { view.s = 1; view.x = 0; view.y = 0; }
    clampView();
  }
  on(stage, 'pointerdown', function (e) {
    stage.setPointerCapture && stage.setPointerCapture(e.pointerId);
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    var p = pts();
    if (p.length === 1) {
      gesture = { type: 'one', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, t: Date.now(), moved: false };
    } else if (p.length === 2) {
      var d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1;
      gesture = { type: 'pinch', d: d, s: view.s, mid: { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 }, vx: view.x, vy: view.y };
    }
  });
  on(stage, 'pointermove', function (e) {
    if (!pointers[e.pointerId] || !gesture) return;
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    var p = pts();
    if (gesture.type === 'pinch' && p.length >= 2) {
      var d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1;
      var s = clamp(gesture.s * d / gesture.d, 1, 5);
      var mid = local({ x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 });
      var mid0 = local(gesture.mid);
      var k = s / gesture.s;
      view.s = s;
      view.x = mid.x - k * (mid0.x - gesture.vx);
      view.y = mid.y - k * (mid0.y - gesture.vy);
      clampView();
      applyView(false);
    } else if (gesture.type === 'one') {
      var dx = e.clientX - gesture.sx, dy = e.clientY - gesture.sy;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) gesture.moved = true;
      if (view.s > 1.01) {
        view.x = gesture.vx + dx;
        view.y = gesture.vy + dy;
        clampView();
        applyView(false);
      } else if (gesture.moved) {
        // Follow the finger: sideways to change photo, down to close.
        var vertical = Math.abs(dy) > Math.abs(dx);
        lbImg.style.transition = 'none';
        lbImg.style.transform = vertical ? 'translateY(' + Math.max(0, dy) + 'px)' : 'translateX(' + dx + 'px)';
        lb.style.setProperty('--ce-lb-fade', vertical ? String(clamp(1 - Math.max(0, dy) / 400, 0.3, 1)) : '1');
      }
    }
  });
  function endPointer(e) {
    if (!pointers[e.pointerId]) return;
    delete pointers[e.pointerId];
    var left = pts();
    if (gesture && gesture.type === 'pinch') {
      if (left.length === 1) gesture = { type: 'one', sx: left[0].x, sy: left[0].y, vx: view.x, vy: view.y, t: Date.now(), moved: true };
      else gesture = null;
      if (view.s <= 1.01) resetView(true);
      return;
    }
    if (!gesture || gesture.type !== 'one' || left.length) return;
    var g = gesture;
    gesture = null;
    lb.style.setProperty('--ce-lb-fade', '1');
    var dx = e.clientX - g.sx, dy = e.clientY - g.sy;
    if (!g.moved) {
      var now = Date.now();
      if (now - lastTap < 320) {
        lastTap = 0;
        zoomAt({ x: e.clientX, y: e.clientY }, view.s > 1.01 ? 1 : 2.5);
        applyView(true);
      } else {
        lastTap = now;
        if (e.target === stage && view.s <= 1.01) setTimeout(function () { if (lastTap === now) closePhoto(); }, 330);
      }
      return;
    }
    if (view.s > 1.01) return;
    if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 60 && photos.length > 1) showPhoto(lbIndex + (dx < 0 ? 1 : -1));
    else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) closePhoto();
    else applyView(true);
  }
  on(stage, 'pointerup', endPointer);
  on(stage, 'pointercancel', endPointer);
  on(stage, 'wheel', function (e) {
    e.preventDefault();
    zoomAt({ x: e.clientX, y: e.clientY }, clamp(view.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2), 1, 5));
    applyView(false);
  }, { passive: false });
  on(lbImg, 'dblclick', function (e) { e.preventDefault(); });

  // ── Media, links and docs ─────────────────────────────────────────────────
  var gallery = null;
  function buildGallery() {
    gallery = makeSheet('Media, links and docs', 'ce-gallery');
    var tabs = el('div', 'ce-tabs');
    tabs.setAttribute('role', 'tablist');
    gallery.body.appendChild(tabs);
    var panes = {};
    function addTab(key, label, count) {
      var t = el('button', 'ce-tab', label + ' (' + count + ')');
      t.type = 'button';
      t.setAttribute('role', 'tab');
      t.dataset.tab = key;
      var pane = el('div', 'ce-pane ce-pane-' + key);
      pane.setAttribute('role', 'tabpanel');
      pane.hidden = true;
      if (!count) pane.appendChild(el('p', 'ce-empty', 'Nothing here'));
      on(t, 'click', function () { selectTab(key); });
      tabs.appendChild(t);
      gallery.body.appendChild(pane);
      panes[key] = { tab: t, pane: pane };
      return pane;
    }
    function selectTab(key) {
      Object.keys(panes).forEach(function (k) {
        var on_ = k === key;
        panes[k].tab.setAttribute('aria-selected', on_ ? 'true' : 'false');
        panes[k].pane.hidden = !on_;
      });
    }
    function jumpFromGallery(node) {
      gallery.close(true);
      reveal(node);
      galleryBtn.focus();
    }

    var mediaNodes = Array.prototype.slice.call(list.querySelectorAll('img.ce-media-preview, video.ce-media-preview'));
    var mediaPane = addTab('media', 'Media', mediaNodes.length);
    var grid = el('div', 'ce-grid');
    mediaPane.appendChild(grid);
    mediaNodes.forEach(function (node) {
      var tile = el('button', 'ce-tile');
      tile.type = 'button';
      var card = node.closest('.ce-media');
      var name = card && card.querySelector('.ce-media-name');
      tile.setAttribute('aria-label', (node.tagName === 'IMG' ? 'Photo ' : 'Video ') + (name ? name.textContent : ''));
      if (node.tagName === 'IMG') {
        var thumb = el('img');
        thumb.loading = 'lazy';
        thumb.decoding = 'async';
        thumb.alt = '';
        thumb.src = node.getAttribute('src');
        tile.appendChild(thumb);
        on(tile, 'click', function () { gallery.close(true); openPhoto(photos.indexOf(node), galleryBtn); });
      } else {
        tile.classList.add('ce-tile-video');
        tile.appendChild(el('span', 'ce-tile-play', '▶'));
        tile.appendChild(el('span', 'ce-tile-name', name ? name.textContent : 'Video'));
        on(tile, 'click', function () { jumpFromGallery(node); });
      }
      grid.appendChild(tile);
    });

    // Documents, archives and contacts. A file the export didn't contain
    // ("missing") is not listed, whatever its name.
    var docCards = Array.prototype.slice.call(list.querySelectorAll('.ce-media')).filter(function (card) {
      return /^(document|archive|contact)$/.test(card.getAttribute('data-kind') || '');
    });
    var docsPane = addTab('docs', 'Docs', docCards.length);
    docCards.forEach(function (card) {
      var row = el('div', 'ce-list-item');
      var main = el('button', 'ce-list-main');
      main.type = 'button';
      var name = card.querySelector('.ce-media-name');
      var icon = card.querySelector('.ce-media-icon');
      main.appendChild(el('span', 'ce-list-icon', icon ? icon.textContent : '📄'));
      var text = el('span', 'ce-list-text');
      text.appendChild(el('span', 'ce-list-title', name ? name.textContent : 'Document'));
      text.appendChild(el('span', 'ce-list-sub', dayOf(card)));
      main.appendChild(text);
      on(main, 'click', function () { jumpFromGallery(card); });
      row.appendChild(main);
      var dl = card.querySelector('a.ce-media-download');
      if (dl) {
        var save = el('a', 'ce-icon-btn', '⬇');
        save.href = dl.getAttribute('href');
        save.setAttribute('download', dl.getAttribute('download') || '');
        save.setAttribute('aria-label', 'Download ' + (name ? name.textContent : ''));
        save.title = 'Download';
        row.appendChild(save);
      }
      docsPane.appendChild(row);
    });

    var links = Array.prototype.slice.call(list.querySelectorAll('.ce-text a[href], .ce-share a[href]')).filter(function (a) {
      return /^https?:/i.test(a.getAttribute('href') || '');
    });
    var linksPane = addTab('links', 'Links', links.length);
    links.forEach(function (a) {
      var row = el('div', 'ce-list-item');
      var main = el('button', 'ce-list-main');
      main.type = 'button';
      main.appendChild(el('span', 'ce-list-icon', '🔗'));
      var text = el('span', 'ce-list-text');
      var title = el('span', 'ce-list-title', a.getAttribute('href'));
      title.setAttribute('dir', 'ltr');
      text.appendChild(title);
      text.appendChild(el('span', 'ce-list-sub', dayOf(a)));
      main.appendChild(text);
      on(main, 'click', function () { jumpFromGallery(a); });
      var open = el('a', 'ce-icon-btn', '↗');
      open.href = a.getAttribute('href');
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      open.setAttribute('aria-label', 'Open link');
      open.title = 'Open link (needs internet)';
      row.appendChild(main);
      row.appendChild(open);
      linksPane.appendChild(row);
    });
    gallery.onOpen = function () {
      var selected = tabs.querySelector('[aria-selected="true"]');
      if (!selected) selectTab(mediaNodes.length || (!docCards.length && !links.length) ? 'media' : docCards.length ? 'docs' : 'links');
    };
  }
  actions.gallery = function (from) {
    if (!gallery) buildGallery();
    gallery.open(from || galleryBtn);
  };

  // ── Voice notes ───────────────────────────────────────────────────────────
  var SPEEDS = [1, 1.5, 2];
  var speed = 1;
  var players = [];
  Array.prototype.slice.call(list.querySelectorAll('audio.ce-media-audio')).forEach(function (audio) {
    var ui = el('div', 'ce-voice');
    var play = button('ce-voice-play', 'Play voice note', '▶');
    var track = el('div', 'ce-voice-track');
    var seek = el('input', 'ce-voice-seek');
    seek.type = 'range';
    seek.min = '0';
    seek.max = '1000';
    seek.step = '1';
    seek.value = '0';
    seek.setAttribute('aria-label', 'Position');
    var time = el('span', 'ce-voice-time', '0:00');
    var rate = button('ce-voice-rate', 'Playback speed', '1×');
    track.appendChild(seek);
    track.appendChild(time);
    [play, track, rate].forEach(function (n) { ui.appendChild(n); });
    audio.removeAttribute('controls');
    audio.hidden = true;
    audio.parentNode.insertBefore(ui, audio);
    ui.appendChild(audio);
    var dragging = false;
    var player = { audio: audio, ui: ui, rate: rate };
    players.push(player);

    function duration() { return isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0; }
    function paint() {
      var d = duration();
      if (!dragging) seek.value = d ? String(Math.round(audio.currentTime / d * 1000)) : '0';
      seek.style.setProperty('--ce-progress', (seek.value / 10) + '%');
      time.textContent = audio.paused && !audio.currentTime
        ? (d ? fmtTime(d) : '')
        : fmtTime(audio.currentTime) + (d ? ' / ' + fmtTime(d) : '');
    }
    function state() {
      var playing = !audio.paused && !audio.ended;
      play.textContent = playing ? '❚❚' : '▶';
      play.setAttribute('aria-label', playing ? 'Pause voice note' : 'Play voice note');
      ui.classList.toggle('playing', playing);
    }
    on(play, 'click', function () {
      if (audio.paused) {
        players.forEach(function (p) { if (p.audio !== audio) p.audio.pause(); });
        audio.playbackRate = speed;
        var r = audio.play();
        if (r && r.catch) r.catch(function () { ui.classList.add('ce-voice-error'); time.textContent = "Can't play"; });
      } else {
        audio.pause();
      }
    });
    on(rate, 'click', function () {
      speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
      players.forEach(function (p) {
        p.audio.playbackRate = speed;
        p.rate.textContent = speed + '×';
      });
    });
    on(seek, 'input', function () {
      dragging = true;
      var d = duration();
      seek.style.setProperty('--ce-progress', (seek.value / 10) + '%');
      if (d) time.textContent = fmtTime(seek.value / 1000 * d) + ' / ' + fmtTime(d);
    });
    on(seek, 'change', function () {
      var d = duration();
      if (d) audio.currentTime = seek.value / 1000 * d;
      dragging = false;
      paint();
    });
    ['timeupdate', 'loadedmetadata', 'durationchange', 'seeked'].forEach(function (t) { on(audio, t, paint); });
    ['play', 'pause', 'ended'].forEach(function (t) { on(audio, t, state); });
    on(audio, 'ended', function () { audio.currentTime = 0; paint(); });
    on(audio, 'error', function () { ui.classList.add('ce-voice-error'); time.textContent = "Can't play"; }, true);
    var source = audio.querySelector('source');
    if (source) on(source, 'error', function () { ui.classList.add('ce-voice-error'); time.textContent = "Can't play"; });
    paint();
  });

  // ── Keyboard ──────────────────────────────────────────────────────────────
  on(doc, 'keydown', function (e) {
    if (!lb.hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closePhoto(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); showPhoto(lbIndex + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); showPhoto(lbIndex - 1); }
      return;
    }
    if (openSheet && e.key === 'Escape') { e.preventDefault(); openSheet.close(); return; }
    var typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '');
    if (!typing && !openSheet && ((e.key === 'f' && (e.ctrlKey || e.metaKey)) || e.key === '/')) {
      e.preventDefault();
      openSearch();
    }
  });

  // ── Videos and voice notes load as they near the screen ───────────────────
  // In a file with its attachments inside, each one starts with preload
  // "none": loading them all at once froze the page on a phone. Here a
  // player asks for its length and first frame once it is about to be seen.
  var media = list.querySelectorAll('video[preload="none"], audio[preload="none"]');
  if (media.length && 'IntersectionObserver' in window) {
    var nearby = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        var m = entry.target;
        nearby.unobserve(m);
        m.preload = 'metadata';
        if (m.readyState === 0 && m.networkState !== 2) m.load();
      });
    }, { rootMargin: '600px 0px' });
    for (var mi = 0; mi < media.length; mi++) nearby.observe(media[mi]);
  }

  // ── Ready ─────────────────────────────────────────────────────────────────
  ready = true;
  bar.classList.remove('ce-loading', 'ce-waiting');
  barStatus.remove();
  doc.documentElement.setAttribute('data-ce-ready', '');
  if (queued) { var q = queued; queued = null; actions[q.name](q.from); }
  }
}
