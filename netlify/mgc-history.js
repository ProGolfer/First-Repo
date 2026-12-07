/* Money Game Central — system Back (Android / PWA / Chrome) follows in-app navigation.
   Screens are shown and hidden in place, so without history entries the phone Back
   button had nothing to pop and closed the app. Each screen, tab, and modal pushes
   a history entry; popstate restores the previous one. At Home, Back may exit. */
(function (root) {
  'use strict';
  const HASH_PREFIX = '#/';
  const RESTORE_VIEWS = {
    'view-home': true,
    'view-account': true,
    'view-register': true,
    'view-players': true,
    'view-teams': true,
    'view-stats': true,
    'view-profile': true,
    'view-season-center': true,
    'view-league-records': true,
    'view-player-search': true,
    'view-hall-of-fame': true,
    'view-trophy-room': true,
    'view-game': true,
    'view-money-central': true,
    'view-leaderboard': true
  };
  // These need extra context (a player, a password, a QR). Refresh goes Home instead.
  const UNSAFE_ON_REFRESH = {
    'view-admin': true,
    'view-admin-dashboard': true,
    'view-player-scorecard': true,
    'view-confirm': true,
    'view-captain-teams': true,
    'view-universal-player-profile': true
  };

  let applying = false;
  let started = false;
  let orig = {};

  function doc() { return root.document; }

  function hasClass(el, name) {
    return !!(el && el.classList && el.classList.contains(name));
  }

  function currentView() {
    const d = doc();
    if (!d || !d.querySelector) return 'view-home';
    const shown = d.querySelector('.container > .card:not(.hidden)') || d.querySelector('.card:not(.hidden)');
    return (shown && shown.id) || 'view-home';
  }

  function menuOpen() {
    const el = doc() && doc().getElementById('quick-nav-panel');
    return hasClass(el, 'active');
  }
  function notifyOpen() {
    const el = doc() && doc().getElementById('notification-panel');
    return hasClass(el, 'active');
  }
  function pickerOpen() {
    const el = doc() && doc().getElementById('mgc-time-picker');
    return !!el;
  }
  function adminTab() {
    const d = doc();
    if (!d) return null;
    // Run the Game: the showing panel is the current admin screen.
    const panel = d.querySelector('#view-admin-dashboard .admin-panel.active');
    if (panel && panel.id) return String(panel.id).replace(/^admin-/, '');
    // Older sidebar layout.
    const btn = d.querySelector('.admin-side-btn.active');
    if (!btn) return null;
    const click = btn.getAttribute('onclick') || '';
    const m = click.match(/switchAdminTab\('([^']+)'/);
    return m ? m[1] : null;
  }
  // The weekly-schedule editor (time wheels) counts as one Back step, like the old time picker.
  function schedEditing() {
    const S = root.MGCScheduler;
    return !!(S && S._mem && S._mem.edit);
  }
  function closeSchedEdit() {
    const S = root.MGCScheduler;
    if (S && S._mem && S._mem.edit) {
      S._mem.edit = null;
      if (typeof S.renderAdmin === 'function') S.renderAdmin();
    }
  }

  function snapshot() {
    return {
      view: currentView(),
      menu: menuOpen(),
      notify: notifyOpen(),
      picker: pickerOpen(),
      adminTab: adminTab(),
      schedEdit: schedEditing()
    };
  }

  function sameState(a, b) {
    if (!a || !b) return false;
    return a.view === b.view && !!a.menu === !!b.menu && !!a.notify === !!b.notify &&
      !!a.picker === !!b.picker && (a.adminTab || null) === (b.adminTab || null) &&
      !!a.schedEdit === !!b.schedEdit;
  }

  function isAuthHash(hash) {
    const h = String(hash || '');
    return /access_token=|refresh_token=|error=|error_description=|type=recovery|type=signup|type=magiclink|type=invite/.test(h);
  }

  function viewFromHash(hash) {
    const h = String(hash || '');
    if (!h || isAuthHash(h)) return null;
    const raw = h.charAt(0) === '#' ? h.slice(1) : h;
    const path = raw.charAt(0) === '/' ? raw.slice(1) : raw;
    if (!path) return 'view-home';
    if (path.indexOf('=') !== -1 && path.indexOf('view-') === -1) return null;
    const id = path.indexOf('view-') === 0 ? path : 'view-' + path;
    return id;
  }

  function hashFor(state) {
    if (!state || !state.view || state.view === 'view-home') return HASH_PREFIX + 'home';
    return HASH_PREFIX + state.view.replace(/^view-/, '');
  }

  function urlFor(state) {
    const loc = root.location;
    const path = (loc && (loc.pathname || '/')) || '/';
    const search = (loc && loc.search) || '';
    return path + search + hashFor(state);
  }

  function recorded() {
    const s = root.history && root.history.state;
    return s && s.mgc ? s.mgc : null;
  }

  function callOrig(name, args) {
    const fn = orig[name] || root[name];
    if (typeof fn === 'function') return fn.apply(root, args);
  }

  function loadView(view) {
    if (view === 'view-game' && typeof root.loadGameView === 'function') root.loadGameView();
    if (view === 'view-stats' && typeof root.loadPlayerHistory === 'function') root.loadPlayerHistory();
    if (view === 'view-money-central' && typeof orig.showMoneyGameCentral === 'function') orig.showMoneyGameCentral();
    if (view === 'view-profile' && typeof orig.showMyProfile === 'function') orig.showMyProfile();
    if (view === 'view-season-center' && typeof orig.showSeasonCenter === 'function') orig.showSeasonCenter();
    if (view === 'view-hall-of-fame' && typeof orig.showHallOfFame === 'function') orig.showHallOfFame();
    if (view === 'view-trophy-room' && typeof orig.showTrophyRoom === 'function') orig.showTrophyRoom();
    if (view === 'view-player-search' && typeof orig.showPlayerSearch === 'function') orig.showPlayerSearch();
    if (view === 'view-players' && typeof orig.showPlayersPage === 'function') orig.showPlayersPage();
    if (view === 'view-teams' && typeof orig.showTeamsPage === 'function') orig.showTeamsPage();
  }

  function apply(state, opts) {
    if (!state) return;
    applying = true;
    try {
      if (!state.menu && menuOpen() && typeof orig.toggleQuickNav === 'function') orig.toggleQuickNav(false);
      if (!state.notify && notifyOpen() && typeof orig.toggleNotificationCenter === 'function') orig.toggleNotificationCenter(false);
      if (!state.picker && pickerOpen() && root.MGCScheduler && typeof root.MGCScheduler.closePicker === 'function') {
        root.MGCScheduler.closePicker();
      }
      if (!state.schedEdit) closeSchedEdit();
      if (state.view && state.view !== currentView() && typeof orig.showView === 'function') {
        const el = doc() && doc().getElementById(state.view);
        if (el) {
          orig.showView(state.view);
          if (opts && opts.load) loadView(state.view);
        } else if (typeof orig.showView === 'function') {
          orig.showView('view-home');
        }
      }
      if (state.menu && !menuOpen() && typeof orig.toggleQuickNav === 'function') orig.toggleQuickNav(true);
      if (state.notify && !notifyOpen() && typeof orig.toggleNotificationCenter === 'function') orig.toggleNotificationCenter(true);
      if (state.adminTab && typeof orig.switchAdminTab === 'function') orig.switchAdminTab(state.adminTab);
    } finally {
      applying = false;
    }
  }

  function publish(mode) {
    if (applying) return;
    const s = snapshot();
    const cur = recorded();
    if (cur && sameState(cur, s) && mode !== 'replace') return;
    // Opening from Home should push; staying on Home with no overlays should not grow the stack.
    if (mode !== 'replace' && s.view === 'view-home' && !s.menu && !s.notify && !s.picker && !s.schedEdit && (!cur || (cur.view === 'view-home' && !cur.menu && !cur.notify && !cur.picker && !cur.schedEdit))) {
      try { root.history.replaceState({ mgc: s }, '', urlFor(s)); } catch (_) {}
      return;
    }
    try {
      if (mode === 'replace' || !cur) root.history.replaceState({ mgc: s }, '', urlFor(s));
      else root.history.pushState({ mgc: s }, '', urlFor(s));
    } catch (_) {}
  }

  function afterUiChange() { publish('push'); }

  function wrap(name, kind) {
    const fn = root[name];
    if (typeof fn !== 'function' || fn.__mgcHistoryWrapped) return;
    orig[name] = fn;
    const wrapped = function () {
      const args = arguments;
      if (kind === 'menu' && !applying) {
        const opening = args.length && typeof args[0] === 'boolean' ? args[0] : !menuOpen();
        const closing = args.length && args[0] === false;
        // Close via backdrop / Escape: pop the menu entry instead of pushing a close.
        if (closing && recorded() && recorded().menu) {
          try { root.history.back(); return; } catch (_) {}
        }
        const ret = orig[name].apply(this, args);
        if (opening && !closing) afterUiChange();
        return ret;
      }
      if (kind === 'notify' && !applying) {
        const panel = doc() && doc().getElementById('notification-panel');
        const force = args.length ? args[0] : undefined;
        const willOpen = typeof force === 'boolean' ? force : !(panel && hasClass(panel, 'active'));
        if (force === false && recorded() && recorded().notify) {
          try { root.history.back(); return; } catch (_) {}
        }
        const ret = orig[name].apply(this, args);
        // The panel class is toggled synchronously; do not wait for the notification refresh.
        if (willOpen) afterUiChange();
        return ret;
      }
      const ret = orig[name].apply(this, args);
      if (!applying) afterUiChange();
      return ret;
    };
    wrapped.__mgcHistoryWrapped = true;
    root[name] = wrapped;
    try { if (root.window) root.window[name] = wrapped; } catch (_) {}
  }


  function wrapQuickNavGo() {
    const fn = root.quickNavGo;
    if (typeof fn !== 'function' || fn.__mgcHistoryWrapped) return;
    orig.quickNavGo = fn;
    const wrapped = function () {
      const menuWas = menuOpen();
      applying = true;
      try {
        return orig.quickNavGo.apply(this, arguments);
      } finally {
        applying = false;
        // Replace the menu history entry with the destination so Back does not reopen the menu.
        publish(menuWas && recorded() && recorded().menu ? 'replace' : 'push');
      }
    };
    wrapped.__mgcHistoryWrapped = true;
    root.quickNavGo = wrapped;
    try { if (root.window) root.window.quickNavGo = wrapped; } catch (_) {}
  }

  function wrapScheduler() {
    const S = root.MGCScheduler;
    if (!S) return;
    if (typeof S.openPicker === 'function' && !S.openPicker.__mgcHistoryWrapped) {
      const open = S.openPicker.bind(S);
      S.openPicker = function () {
        const ret = open.apply(this, arguments);
        if (!applying) afterUiChange();
        return ret;
      };
      S.openPicker.__mgcHistoryWrapped = true;
    }
    if (typeof S.closePicker === 'function' && !S.closePicker.__mgcHistoryWrapped) {
      const close = S.closePicker.bind(S);
      S.closePicker = function () {
        if (!applying && recorded() && recorded().picker) {
          try { root.history.back(); return; } catch (_) {}
        }
        return close.apply(this, arguments);
      };
      S.closePicker.__mgcHistoryWrapped = true;
    }
  }

  function onPopState(ev) {
    const s = ev && ev.state && ev.state.mgc;
    if (s) {
      apply(s, { load: true });
      return;
    }
    // Went back past our first entry (or a page without mgc state): leave Home and let the
    // browser / PWA exit or go to the previous site. Make sure overlays are closed.
    applying = true;
    try {
      if (menuOpen() && orig.toggleQuickNav) orig.toggleQuickNav(false);
      if (notifyOpen() && orig.toggleNotificationCenter) orig.toggleNotificationCenter(false);
      if (pickerOpen() && root.MGCScheduler && root.MGCScheduler.closePicker) root.MGCScheduler.closePicker();
      closeSchedEdit();
      if (currentView() !== 'view-home' && orig.showView) orig.showView('view-home');
    } finally { applying = false; }
  }

  function boot() {
    if (started) return;
    started = true;
    wrap('showView', 'view');
    wrap('toggleQuickNav', 'menu');
    wrap('toggleNotificationCenter', 'notify');
    wrap('switchAdminTab', 'tab');
    wrapQuickNavGo();
    ['showPlayersPage', 'showTeamsPage', 'showMoneyGameCentral', 'showMyProfile',
      'showSeasonCenter', 'showHallOfFame', 'showTrophyRoom', 'showPlayerSearch',
      'showCaptainTeamsPage', 'showAdminPage', 'showAdminLogin'].forEach(n => {
        if (typeof root[n] === 'function') orig[n] = orig[n] || root[n];
      });
    wrapScheduler();

    root.addEventListener('popstate', onPopState);

    const hash = (root.location && root.location.hash) || '';
    if (isAuthHash(hash)) {
      // Leave magic-link hashes alone. Record Home without changing the URL.
      try { root.history.replaceState({ mgc: { view: 'view-home', menu: false, notify: false, picker: false, adminTab: null } }, '', (root.location.pathname || '/') + (root.location.search || '') + hash); } catch (_) {}
      return;
    }
    const wanted = viewFromHash(hash);
    if (wanted && UNSAFE_ON_REFRESH[wanted]) {
      applying = true;
      try { if (orig.showView) orig.showView('view-home'); } finally { applying = false; }
      publish('replace');
      return;
    }
    if (wanted && RESTORE_VIEWS[wanted] && wanted !== currentView()) {
      applying = true;
      try {
        if (doc() && doc().getElementById(wanted) && orig.showView) {
          orig.showView(wanted);
          loadView(wanted);
        }
      } finally { applying = false; }
    } else if (wanted && !RESTORE_VIEWS[wanted] && !UNSAFE_ON_REFRESH[wanted] && wanted !== 'view-home') {
      applying = true;
      try { if (orig.showView) orig.showView('view-home'); } finally { applying = false; }
    }
    publish('replace');
  }

  const api = {
    snapshot, apply, boot, currentView, viewFromHash, isAuthHash, hashFor,
    restoreViews: RESTORE_VIEWS, get applying() { return applying; },
    _publish: publish, _onPopState: onPopState
  };
  root.MGCHistory = api;
  if (doc() && doc().readyState === 'loading') doc().addEventListener('DOMContentLoaded', boot);
  else boot();
})(typeof window !== 'undefined' ? window : globalThis);
