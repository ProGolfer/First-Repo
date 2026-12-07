'use strict';
// Android / PWA system Back: REAL mgc-history.js + mgc-preview-guard.js in a fake browser.
// Scoring, payouts, and team-selection functions are not loaded here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HISTORY_JS = fs.readFileSync(path.join(__dirname, '../netlify/mgc-history.js'), 'utf8');
const GUARD_JS = fs.readFileSync(path.join(__dirname, '../netlify/mgc-preview-guard.js'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(__dirname, '../netlify/index.html'), 'utf8');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(__dirname, '../netlify/manifest.json'), 'utf8'));

function el(id, extra) {
  const classes = new Set(extra && extra.hidden ? ['hidden'] : []);
  return {
    id,
    className: '',
    classList: {
      contains: c => classes.has(c),
      add: c => { classes.add(c); },
      remove: c => { classes.delete(c); },
      toggle: (c, f) => { if (f === undefined ? !classes.has(c) : f) classes.add(c); else classes.delete(c); }
    },
    getAttribute: () => '',
    setAttribute() {},
    style: {},
    innerHTML: '',
    textContent: '',
    appendChild() {},
    insertBefore() {},
    parentNode: { removeChild() {} }
  };
}

function fakeDom(startView) {
  const views = [
    'view-home', 'view-stats', 'view-game', 'view-admin', 'view-admin-dashboard',
    'view-profile', 'view-player-scorecard', 'view-money-central', 'view-register'
  ];
  const els = {
    'quick-nav-panel': el('quick-nav-panel'),
    'quick-nav-backdrop': el('quick-nav-backdrop'),
    'notification-panel': el('notification-panel'),
    'mgc-nav': el('mgc-nav')
  };
  views.forEach(id => { els[id] = el(id, { hidden: id !== startView }); });
  const cards = views.map(id => els[id]);
  const bodyKids = [];
  const document = {
    readyState: 'complete',
    body: {
      firstChild: null,
      style: {},
      insertBefore(n) { bodyKids.push(n); if (n.id) els[n.id] = n; },
      appendChild(n) { bodyKids.push(n); if (n.id) els[n.id] = n; }
    },
    getElementById: id => els[id] || null,
    querySelector(sel) {
      if (sel === '.container > .card:not(.hidden)' || sel === '.card:not(.hidden)') {
        return cards.find(c => !c.classList.contains('hidden')) || null;
      }
      if (sel === '.admin-side-btn.active') return null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.card') return cards;
      return [];
    },
    createElement: tag => el(tag),
    addEventListener() {}
  };
  return { document, els, cards, bodyKids };
}

function fakeHistory(location) {
  const stack = [{ state: null, url: (location.pathname || '/') + (location.search || '') + (location.hash || '') }];
  let i = 0;
  const listeners = [];
  function applyUrl(u) {
    if (u == null) return;
    const s = String(u);
    const hashAt = s.indexOf('#');
    if (hashAt === -1) { location.hash = ''; }
    else { location.hash = s.slice(hashAt); }
  }
  const history = {
    get state() { return stack[i].state; },
    get length() { return stack.length; },
    get index() { return i; },
    pushState(state, title, url) {
      stack.splice(i + 1);
      stack.push({ state, url: url || stack[i].url });
      i = stack.length - 1;
      applyUrl(stack[i].url);
    },
    replaceState(state, title, url) {
      stack[i] = { state, url: url == null ? stack[i].url : url };
      applyUrl(stack[i].url);
    },
    back() {
      if (i === 0) { history.exited = true; return; }
      i -= 1;
      applyUrl(stack[i].url);
      const ev = { state: stack[i].state };
      listeners.forEach(fn => fn(ev));
    }
  };
  return { history, onPop: fn => listeners.push(fn), stack: () => stack };
}

function load({ startView = 'view-home', hostname = 'golf-money-game-live.netlify.app', hash = '' } = {}) {
  const loc = { hostname, pathname: '/', search: '', hash, href: 'https://' + hostname + '/' + hash };
  const { document, els } = fakeDom(startView);
  const { history, onPop } = fakeHistory(loc);
  const shown = [];
  const root = {
    document,
    location: loc,
    history,
    console,
    Promise,
    Set,
    addEventListener(type, fn) { if (type === 'popstate') onPop(fn); },
    showView(v) {
      document.querySelectorAll('.card').forEach(e => e.classList.add('hidden'));
      const node = document.getElementById(v);
      if (node) node.classList.remove('hidden');
      shown.push(v);
    },
    toggleQuickNav(force) {
      const panel = document.getElementById('quick-nav-panel');
      const shouldOpen = typeof force === 'boolean' ? force : !panel.classList.contains('active');
      panel.classList.toggle('active', shouldOpen);
    },
    toggleNotificationCenter(force) {
      const panel = document.getElementById('notification-panel');
      if (typeof force === 'boolean') panel.classList.toggle('active', force);
      else panel.classList.toggle('active');
    },
    switchAdminTab() {},
    quickNavGo(dest) {
      root.toggleQuickNav(false);
      if (dest === 'home') root.showView('view-home');
      if (dest === 'history' || dest === 'stats') root.showView('view-stats');
      if (dest === 'myteam') root.showView('view-game');
    },
    loadGameView() { root._loaded = (root._loaded || []).concat(['game']); },
    loadPlayerHistory() { root._loaded = (root._loaded || []).concat(['history']); }
  };
  root.window = root;
  root.globalThis = root;
  vm.createContext(root);
  vm.runInContext(HISTORY_JS, root, { filename: 'mgc-history.js' });
  return { root, shown, els, loc, history };
}

test('the live app is a standalone PWA, and index.html loads the history helper', () => {
  assert.equal(MANIFEST.display, 'standalone');
  assert.equal(MANIFEST.start_url, '/');
  assert.match(INDEX_HTML, /src="mgc-history.js"/);
  assert.match(INDEX_HTML, /src="mgc-preview-guard.js"/);
  assert.match(INDEX_HTML, /MGCPreviewGuard\.protect/);
});

test('opening a screen pushes a history entry; system Back returns to the previous screen', () => {
  const { root, history } = load();
  assert.equal(root.MGCHistory.currentView(), 'view-home');
  const startLen = history.length;
  root.showView('view-stats');
  assert.equal(root.MGCHistory.currentView(), 'view-stats');
  assert.ok(history.length > startLen, 'stats should push a history entry');
  assert.match(root.location.hash, /stats/);
  history.back();
  assert.equal(root.MGCHistory.currentView(), 'view-home');
  assert.equal(history.exited, undefined);
});

test('two screens deep, Back steps one screen at a time', () => {
  const { root, history } = load();
  root.showView('view-stats');
  root.showView('view-game');
  assert.equal(root.MGCHistory.currentView(), 'view-game');
  history.back();
  assert.equal(root.MGCHistory.currentView(), 'view-stats');
  history.back();
  assert.equal(root.MGCHistory.currentView(), 'view-home');
});

test('at Home, Back may exit the app (no extra history trap)', () => {
  const { root, history } = load();
  root.showView('view-home');
  root.showView('view-home');
  assert.equal(history.length, 1);
  history.back();
  assert.equal(history.exited, true);
  assert.equal(root.MGCHistory.currentView(), 'view-home');
});

test('opening the menu or notifications pushes; Back closes them and stays on the same screen', () => {
  const { root, history, els } = load();
  root.showView('view-stats');
  root.toggleQuickNav(true);
  assert.equal(els['quick-nav-panel'].classList.contains('active'), true);
  history.back();
  assert.equal(els['quick-nav-panel'].classList.contains('active'), false);
  assert.equal(root.MGCHistory.currentView(), 'view-stats');
  root.toggleNotificationCenter(true);
  assert.equal(els['notification-panel'].classList.contains('active'), true);
  history.back();
  assert.equal(els['notification-panel'].classList.contains('active'), false);
  assert.equal(root.MGCHistory.currentView(), 'view-stats');
});

test('choosing a destination from the menu replaces the menu entry (Back does not reopen the menu)', () => {
  const { root, history, els } = load();
  root.toggleQuickNav(true);
  root.quickNavGo('stats');
  assert.equal(els['quick-nav-panel'].classList.contains('active'), false);
  assert.equal(root.MGCHistory.currentView(), 'view-stats');
  history.back();
  assert.equal(root.MGCHistory.currentView(), 'view-home');
  assert.equal(els['quick-nav-panel'].classList.contains('active'), false);
});

test('a refresh on a safe screen hash restores that screen; an admin or scorecard hash goes Home', () => {
  const safe = load({ hash: '#/stats', startView: 'view-home' });
  assert.equal(safe.root.MGCHistory.currentView(), 'view-stats');
  assert.ok((safe.root._loaded || []).includes('history'));

  const unsafe = load({ hash: '#/admin-dashboard', startView: 'view-home' });
  assert.equal(unsafe.root.MGCHistory.currentView(), 'view-home');

  const score = load({ hash: '#/player-scorecard', startView: 'view-home' });
  assert.equal(score.root.MGCHistory.currentView(), 'view-home');
});

test('a magic-link auth hash is left alone and does not get rewritten into a screen hash', () => {
  const { root, loc } = load({ hash: '#access_token=fake&type=magiclink' });
  assert.match(loc.hash, /access_token=/);
  assert.equal(root.MGCHistory.isAuthHash(loc.hash), true);
});

test('preview guard blocks writes on a Netlify preview host and allows them on the live hostname', () => {
  function run(hostname) {
    const root = {
      document: { readyState: 'complete', body: { insertBefore() {}, firstChild: null }, getElementById: () => null, addEventListener() {}, createElement: () => ({ style: {}, setAttribute() {} }) },
      location: { hostname },
      alert() { root.alerts = (root.alerts || 0) + 1; },
      console
    };
    root.window = root;
    vm.createContext(root);
    vm.runInContext(GUARD_JS, root, { filename: 'mgc-preview-guard.js' });
    const calls = { insert: 0, rpcSave: 0, rpcRead: 0 };
    const client = {
      from() {
        return {
          insert() { calls.insert++; return Promise.resolve({ data: [1], error: null }); },
          select() { return { eq() { return Promise.resolve({ data: [], error: null }); } }; }
        };
      },
      rpc(name) {
        if (name === 'save_weekly_schedule') calls.rpcSave++;
        if (name === '_weekly_schedule') calls.rpcRead++;
        return Promise.resolve({ data: { ok: true }, error: null });
      }
    };
    const wrapped = root.MGCPreviewGuard.protect(client);
    return { root, calls, wrapped };
  }

  const live = run('golf-money-game-live.netlify.app');
  assert.equal(live.root.MGCPreviewGuard.writesBlocked(), false);
  live.wrapped.from('players').insert([{}]);
  live.wrapped.rpc('save_weekly_schedule', {});
  assert.equal(live.calls.insert, 1);
  assert.equal(live.calls.rpcSave, 1);

  const preview = run('android-back--golf-money-game-live.netlify.app');
  assert.equal(preview.root.MGCPreviewGuard.writesBlocked(), true);
  const ins = preview.wrapped.from('players').insert([{}]);
  const save = preview.wrapped.rpc('save_weekly_schedule', {});
  const read = preview.wrapped.rpc('_weekly_schedule', {});
  return Promise.all([ins, save, read]).then(([a, b, c]) => {
    assert.equal(preview.calls.insert, 0);
    assert.equal(preview.calls.rpcSave, 0);
    assert.equal(preview.calls.rpcRead, 1);
    assert.equal(a.error.code, 'MGC_PREVIEW_READONLY');
    assert.equal(b.error.code, 'MGC_PREVIEW_READONLY');
    assert.equal(c.error, null);
  });
});

test('PROTECTED scoring file was not touched by this branch', () => {
  // This file does not import scoring. The characterization suite covers byte-identity.
  // Guardrail: history/guard modules must not mention payout or Best 3 functions.
  assert.doesNotMatch(HISTORY_JS, /calculateHolePointsForScores|scoreToPoints|GOLDEN/);
  assert.doesNotMatch(GUARD_JS, /calculateHolePointsForScores|scoreToPoints|GOLDEN/);
});
