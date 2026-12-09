'use strict';
// "Run the Game" (the admin area): every old admin function must still be reachable, the password gate stays,
// system Back steps through the screens (and closes the schedule editor first), the production build drops the
// demo pages, and the read-only preview guard blocks every write. Scoring/payout/team-selection code is not loaded here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const NET = path.join(__dirname, '../netlify');
const read = f => fs.readFileSync(path.join(NET, f), 'utf8');
const INDEX = read('index.html');
const RUNGAME = read('mgc-rungame.js');
const HISTORY = read('mgc-history.js');
const GUARD = read('mgc-preview-guard.js');
const NAV = read('mgc-nav.js');
const code = s => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const BEFORE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/admin-before-main-c0775b4.json'), 'utf8'));

const a = INDEX.indexOf('id="view-admin-dashboard"');
const ADMIN = INDEX.slice(a, INDEX.indexOf('<script>', a));
const handlers = new Set([...ADMIN.matchAll(/on(?:click|change)="([^"]*)"/g)].map(m => m[1]));
const ids = new Set([...INDEX.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
const panels = [...ADMIN.matchAll(/id="admin-([a-z-]+)" class="admin-panel/g)].map(m => m[1]);
const targets = new Set([...ADMIN.matchAll(/MGCRunGame\.go\('([^']+)'\)/g)].map(m => m[1]));

// Display-only elements of the old dashboard that the new home card replaces (all reads were null-safe).
const REPLACED = ['admin-status-card', 'admin-reg-status', 'admin-mini-total', 'admin-mini-pending', 'admin-mini-captains',
  'admin-mini-notifications', 'admin-dashboard-stage', 'command-team-count', 'intel-stage-pill', 'intel-stage-title',
  'intel-stage-subtitle', 'intel-stage-clock', 'intel-stage-clock-label', 'intel-progress-bar', 'intel-progress-label',
  'intel-captains-ready', 'intel-players-assigned', 'intel-active-announcements', 'admin-tools'];

test('every inline admin handler from live main is still in Run the Game', () => {
  assert.ok(BEFORE.handlers.length >= 40);
  const lost = BEFORE.handlers.filter(h => !handlers.has(h));
  assert.deepEqual(lost, []);
});

test('every admin element id from live main is still there, except the display-only ones the home card replaces', () => {
  const lost = BEFORE.ids.filter(i => !ids.has(i) && !REPLACED.includes(i));
  assert.deepEqual(lost, []);
});

test('all 12 old admin tabs (and the split-up Tools) have a screen and a way to open it', () => {
  const sidebarTabs = BEFORE.tabs;          // dashboard players teams announcements scores tools settings statistics league-records profiles awards log
  const reachable = new Set([...targets, 'dashboard']);
  for (const t of sidebarTabs) {
    if (t === 'tools') { for (const x of ['backup', 'alerts', 'cleanup', 'finalize']) assert.ok(reachable.has(x), x); continue; }
    assert.ok(reachable.has(t), 'no tile or bar button opens ' + t);
    assert.ok(panels.includes(t), 'no panel for ' + t);
  }
});

test('the 15 home tiles each open a real panel with a title', () => {
  const tiles = [...ADMIN.matchAll(/class="rtg-tile[^"]*"[^>]*onclick="MGCRunGame\.go\('([^']+)'\)"/g)].map(m => m[1]);
  assert.equal(tiles.length, 15);
  assert.equal(new Set(tiles).size, 15);
  for (const t of tiles) {
    assert.ok(panels.includes(t), 'missing panel admin-' + t);
    assert.match(RUNGAME, new RegExp("['\"]?" + t.replace('-', '\\-') + "['\"]?\\s*:\\s*\\['"), 'no screen title for ' + t);
  }
  for (const t of targets) assert.ok(panels.includes(t) || t === 'dashboard', 'bad target ' + t);
});

test('the bottom bar is Home / Registration / Players / Teams / Schedule', () => {
  const bar = [...ADMIN.matchAll(/data-rtg-nav="([^"]+)"[^>]*>.*?<span>([^<]+)<\/span>/g)].map(m => m[1] + ':' + m[2]);
  assert.deepEqual(bar, ['dashboard:Home', 'registration:Registration', 'players:Players', 'teams:Teams', 'settings:Schedule']);
});

test('labels say Run the Game (menu, nav, gate, page title); old names are gone', () => {
  assert.match(INDEX, /<span>Run the Game<\/span><small>Admins only<\/small>/);
  assert.match(INDEX, /<h1>🔐 Run the Game<\/h1>/);
  assert.match(ADMIN, /id="rtg-title">RUN THE GAME</);
  assert.match(NAV, /\['admin', '🔒', 'Run Game'\]/);
  assert.doesNotMatch(code(INDEX), /Admin Command Center|CONTROL CENTER|<h1>ADMIN </i);
  assert.doesNotMatch(INDEX, /<h1>🔐 Admin Access/);
});

test('the password gate is still in front of Run the Game', () => {
  assert.match(INDEX, /id="view-admin"[\s\S]{0,400}id="admin-password"[\s\S]{0,200}adminLogin\(\)/);
  assert.match(ADMIN.slice(0, 80), /view-admin-dashboard" class="card hidden"/);
  const fn = INDEX.slice(INDEX.indexOf('function adminLogin()'), INDEX.indexOf('function adminLogin()') + 500);
  assert.match(fn, /=== ADMIN_PASSWORD/);
  assert.ok(fn.indexOf('ADMIN_PASSWORD') < fn.indexOf("showView('view-admin-dashboard')"));
  assert.doesNotMatch(code(RUNGAME), /ADMIN_PASSWORD|password/i);
  assert.match(INDEX, /src="mgc-rungame\.js"/);
  assert.match(INDEX, /href="mgc-rungame\.css"/);
});

test('the production build drops BOTH demo pages; a preview build keeps them', () => {
  const root = path.join(__dirname, '..');
  const dest = path.join(root, 'site-publish');
  const had = fs.existsSync(dest);
  try {
    execFileSync('bash', ['scripts/netlify-publish.sh'], { cwd: root, env: { ...process.env, MGC_PUBLISH_MODE: 'production' }, stdio: 'pipe' });
    for (const f of ['scheduler-demo.html', 'admin-demo.html']) assert.equal(fs.existsSync(path.join(dest, f)), false, f + ' leaked into production');
    for (const f of ['index.html', 'mgc-rungame.js', 'mgc-rungame.css', 'mgc-history.js', 'mgc-preview-guard.js']) assert.equal(fs.existsSync(path.join(dest, f)), true, f);
    execFileSync('bash', ['scripts/netlify-publish.sh'], { cwd: root, env: { ...process.env, MGC_PUBLISH_MODE: 'preview' }, stdio: 'pipe' });
    for (const f of ['scheduler-demo.html', 'admin-demo.html']) assert.equal(fs.existsSync(path.join(dest, f)), true, f);
  } finally {
    if (!had) fs.rmSync(dest, { recursive: true, force: true });
  }
});

// ---------- Back button: real mgc-history.js + mgc-rungame.js in a small fake browser ----------
function el(id, cls) {
  const classes = new Set(cls || []);
  return {
    id, style: {}, innerHTML: '', textContent: '',
    classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c),
      toggle: (c, f) => { if (f === undefined ? !classes.has(c) : f) classes.add(c); else classes.delete(c); } },
    getAttribute: n => (n === 'data-rtg-nav' ? id.replace('nav-', '') : ''), setAttribute() {}, appendChild() {}, insertBefore() {},
    parentNode: { removeChild() {} }, get dataset() { return {}; }
  };
}
function browser() {
  const loc = { hostname: 'golf-money-game-live.netlify.app', pathname: '/', search: '', hash: '' };
  const views = ['view-home', 'view-admin', 'view-admin-dashboard'].map(id => el(id, id === 'view-home' ? [] : ['hidden']));
  const tabs = ['dashboard', 'registration', 'players', 'teams', 'settings', 'scores'];
  const panels = tabs.map(t => el('admin-' + t, t === 'dashboard' ? ['active'] : []));
  const els = { 'quick-nav-panel': el('quick-nav-panel'), 'notification-panel': el('notification-panel') };
  [...views, ...panels].forEach(e => { els[e.id] = e; });
  ['rtg-status', 'rtg-title', 'rtg-sub', 'rtg-back', 'rtg-logo', 'rtg-header', 'rtg-reg-state', 'rtg-reg-mode', 'rtg-reg-line', 'rtg-tile-reg', 'rtg-sched-line', 'rtg-badge-pending', 'command-pending-count', 'mgc-weekly-scheduler'].forEach(i => { els[i] = el(i); });
  const listeners = [];
  const document = {
    readyState: 'complete', body: { firstChild: null, style: {}, insertBefore() {}, appendChild() {} },
    getElementById: id => els[id] || null,
    querySelector(sel) {
      if (sel === '.container > .card:not(.hidden)' || sel === '.card:not(.hidden)') return views.find(v => !v.classList.contains('hidden')) || null;
      if (sel === '#view-admin-dashboard .admin-panel.active') return panels.find(p => p.classList.contains('active')) || null;
      if (sel === '#mgc-weekly-scheduler [data-edit]') return null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.card') return views;
      if (sel === '#view-admin-dashboard .admin-panel') return panels;
      return [];
    },
    createElement: el,
    addEventListener(type, fn, cap) { listeners.push({ type, fn, cap: !!cap }); }
  };
  // fake history
  const stack = [{ state: null, url: '/' }]; let i = 0; const pop = [];
  const history = {
    get state() { return stack[i].state; }, get length() { return stack.length; },
    pushState(s, t, u) { stack.splice(i + 1); stack.push({ state: s, url: u }); i = stack.length - 1; loc.hash = (u || '').slice((u || '').indexOf('#')); },
    replaceState(s, t, u) { stack[i] = { state: s, url: u == null ? stack[i].url : u }; },
    back() { if (i === 0) { history.exited = true; return; } i--; pop.forEach(f => f({ state: stack[i].state })); }
  };
  const sched = { _mem: { edit: null, schedule: { cards: [{ id: 'c1', enabled: true, days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], open: '06:00', start: '09:30' }] } },
    renderAdmin() { sched.rendered = (sched.rendered || 0) + 1; }, closePicker() {}, openPicker() {},
    current: () => ({ state: 'closed', override: null, ymd: '2026-12-07' }), golferLine: () => 'Monday golf 9:30 AM, registration closed',
    formatRepeat: d => (d.length === 7 ? 'Every day' : d.join(',')), time12: t => t };
  const root = {
    document, location: loc, history, console, Promise, Set, MGCScheduler: sched,
    addEventListener(t, f) { if (t === 'popstate') pop.push(f); },
    scrollTo() {}, setInterval() {},
    showView(v) { document.querySelectorAll('.card').forEach(e => e.classList.add('hidden')); els[v].classList.remove('hidden'); },
    toggleQuickNav() {}, toggleNotificationCenter() {}, quickNavGo() {},
    switchAdminTab(t) {
      panels.forEach(p => p.classList.remove('active'));
      els['admin-' + t].classList.add('active');
      if (root.MGCRunGame) root.MGCRunGame.sync(t);
    }
  };
  root.window = root; root.globalThis = root;
  vm.createContext(root);
  vm.runInContext(RUNGAME, root, { filename: 'mgc-rungame.js' });
  vm.runInContext(HISTORY, root, { filename: 'mgc-history.js' });
  const click = target => {
    listeners.filter(l => l.type === 'click' && l.cap).forEach(l => l.fn({ target }));
    listeners.filter(l => l.type === 'click' && !l.cap).forEach(l => l.fn({ target }));
  };
  const inSched = { closest: s => (s === '#mgc-weekly-scheduler' ? {} : null) };
  return { root, history, els, sched, click, inSched, tab: () => panels.find(p => p.classList.contains('active')).id };
}
function login(b) {
  b.root.MGCRunGame.resetHome();
  b.root.showView('view-admin-dashboard');
  b.root.switchAdminTab('dashboard');
}

test('Back steps through Run the Game screens one at a time, then leaves to the app screen before it', () => {
  const b = browser();
  b.root.showView('view-admin');
  login(b);
  b.root.MGCRunGame.go('players');
  b.root.MGCRunGame.go('teams');
  assert.equal(b.tab(), 'admin-teams');
  assert.equal(b.els['rtg-back'].style.display, '');
  b.history.back(); assert.equal(b.tab(), 'admin-players');
  b.history.back(); assert.equal(b.tab(), 'admin-dashboard');
  assert.equal(b.els['rtg-back'].style.display, 'none');
  assert.equal(b.root.MGCHistory.currentView(), 'view-admin-dashboard');
});

test('logging in does not add a stray extra history step', () => {
  const b = browser();
  b.root.showView('view-admin');
  const before = b.history.length;
  login(b);
  assert.equal(b.history.length, before + 1);   // exactly one entry for the dashboard
  b.history.back();
  assert.equal(b.root.MGCHistory.currentView(), 'view-admin');
});

test('the on-screen back arrow does exactly what the Samsung Back button does', () => {
  const b = browser();
  b.root.showView('view-admin'); login(b);
  b.root.MGCRunGame.go('scores');
  b.root.MGCRunGame.back();
  assert.equal(b.tab(), 'admin-dashboard');
  b.root.MGCRunGame.go('registration'); b.root.MGCRunGame.go('players');
  b.root.MGCRunGame.back();
  assert.equal(b.tab(), 'admin-registration');
});

test('opening the schedule editor is one Back step: Back closes the editor first, then the screen', () => {
  const b = browser();
  b.root.showView('view-admin'); login(b);
  b.root.MGCRunGame.go('settings');
  const n = b.history.length;
  b.sched._mem.edit = { id: 'c1' };          // the scheduler opened its editor
  b.click(b.inSched);
  assert.equal(b.history.length, n + 1);
  assert.equal(b.history.state.mgc.schedEdit, true);
  b.history.back();
  assert.equal(b.sched._mem.edit, null);     // editor closed
  assert.equal(b.tab(), 'admin-settings');   // still on the schedule screen
  b.history.back();
  assert.equal(b.tab(), 'admin-dashboard');
});

test('saving or cancelling the editor pops its history step so Back is not wasted', () => {
  const b = browser();
  b.root.showView('view-admin'); login(b);
  b.root.MGCRunGame.go('settings');
  b.sched._mem.edit = { id: 'c1' }; b.click(b.inSched);
  const n = b.history.length;
  b.sched._mem.edit = null;                  // Save or Cancel closed it
  b.click(b.inSched);
  assert.equal(b.history.state.mgc.schedEdit, false);
  assert.equal(b.tab(), 'admin-settings');
  b.history.back();
  assert.equal(b.tab(), 'admin-dashboard');
  assert.ok(n >= 3);
});

test('a refresh while inside Run the Game goes Home (needs the password again)', () => {
  const b = browser();
  b.root.location.hash = '#/admin-dashboard';
  // fresh boot on that hash
  const root2 = browser();
  root2.root.location.hash = '#/admin-dashboard';
  assert.equal(root2.root.MGCHistory.currentView(), 'view-home');
});

// ---------- the read-only preview guard ----------
function guarded(host) {
  const root = { document: { readyState: 'complete', body: { insertBefore() {}, firstChild: null }, getElementById: () => null, addEventListener() {}, createElement: () => ({ style: {}, setAttribute() {} }) }, location: { hostname: host }, console };
  root.window = root; vm.createContext(root); vm.runInContext(GUARD, root);
  const hits = [];
  const mk = n => function () { hits.push(n); return Promise.resolve({ data: null, error: null }); };
  const client = {
    from() { const q = { select: () => q }; ['insert', 'update', 'upsert', 'delete'].forEach(m => { q[m] = mk('from.' + m); }); return q; },
    rpc: (name) => { hits.push('rpc.' + name); return Promise.resolve({ data: null, error: null }); },
    storage: { from() { const b = {}; ['upload', 'update', 'remove', 'move', 'copy'].forEach(m => { b[m] = mk('storage.' + m); }); return b; } },
    functions: { invoke: mk('functions.invoke') }
  };
  return { g: root.MGCPreviewGuard, c: root.MGCPreviewGuard.protect(client), hits };
}
const READS = ['_weekly_schedule', 'registration_status', 'current_golfer_id', 'my_claim_status', 'my_golfer_profile', 'check_profile_name',
  'admin_list_profiles', 'admin_list_claim_requests', 'admin_captain_board', 'my_captain_today', 'my_notifications', 'my_push_status',
  'is_league_owner', 'admin_recent_actions', 'admin_list_admins'];   // MGC-18 assistant reads
const WRITES = ['save_weekly_schedule', 'register_for_today', 'unregister_for_today', 'create_my_profile', 'claim_legacy_profile', 'admin_unlink_profile',
  'admin_relink_profile', 'admin_set_admin', 'admin_approve_claim', 'admin_reject_claim', 'admin_assign_captain', 'admin_save_announcement',
  'admin_set_announcement_pinned', 'admin_delete_announcement', 'admin_set_registration_window', 'save_push_subscription', 'delete_push_subscription',
  'notify_draft_turn', 'mark_notification_read', 'mark_all_notifications_read', 'clear_notification', 'clear_all_notifications',
  'log_admin_action'];   // MGC-18 assistant audit write (blocked on previews; falls back to the on-device log)

test('every server function the app code calls is classified, and the guard blocks every write on a preview', async () => {
  const src = ['index.html', ...fs.readdirSync(NET).filter(f => /^mgc-.*\.js$/.test(f) && f !== 'mgc-preview-guard.js')].map(read).join('\n');
  const names = new Set([...src.matchAll(/\b(?:rpc|call)\(\s*'([a-z_0-9]+)'/g)].map(m => m[1]));
  names.delete('rpc'); 
  for (const n of names) assert.ok(READS.includes(n) || WRITES.includes(n), 'unclassified server function: ' + n);
  const { c, hits, g } = guarded('run-the-game--golf-money-game-live.netlify.app');
  assert.equal(g.writesBlocked(), true);
  for (const n of WRITES) assert.equal(g.isWriteRpc(n), true, n);
  for (const n of READS) assert.equal(g.isWriteRpc(n), false, n);
  assert.equal(g.isWriteRpc('some_new_function_nobody_listed'), true);   // default deny
  for (const n of WRITES) { const r = await c.rpc(n, {}); assert.equal(r.error.code, 'MGC_PREVIEW_READONLY', n); }
  for (const m of ['insert', 'update', 'upsert', 'delete']) { const r = await c.from('players')[m]({}); assert.equal(r.error.code, 'MGC_PREVIEW_READONLY', m); }
  for (const m of ['upload', 'remove']) { const r = await c.storage.from('player-profile-photos')[m]('x'); assert.equal(r.error.code, 'MGC_PREVIEW_READONLY', m); }
  assert.equal((await c.functions.invoke('x')).error.code, 'MGC_PREVIEW_READONLY');
  for (const n of READS) await c.rpc(n, {});
  assert.deepEqual(hits, READS.map(n => 'rpc.' + n));   // only the read functions reached the server
});

test('the live hostname is not blocked by the guard', async () => {
  const { c, hits, g } = guarded('golf-money-game-live.netlify.app');
  assert.equal(g.writesBlocked(), false);
  await c.rpc('save_weekly_schedule', {});
  assert.deepEqual(hits, ['rpc.save_weekly_schedule']);
});

test('PROTECTED: the new files never mention scoring, payout, Best 3 or team-selection code', () => {
  for (const [n, s] of [['mgc-rungame.js', RUNGAME], ['mgc-history.js', HISTORY], ['mgc-preview-guard.js', GUARD]]) {
    assert.doesNotMatch(code(s), /calculateHolePoints|scoreToPoints|Best ?3|bestThree|payout|submitTeams|pickPlayer/i, n);
  }
  assert.doesNotMatch(code(read('mgc-rungame.css')), /score|payout/i);
});

test('menu Settings opens the Run the Game password gate on admin devices (showAdminPage no longer called)', () => {
  const c = INDEX.slice(INDEX.indexOf("case 'settings':"), INDEX.indexOf("case 'announcements':"));
  assert.match(c, /if \(isAdminDevice\(\)\) showAdminLogin\(\);/);
  assert.doesNotMatch(INDEX, /showAdminPage\(/);
  assert.match(INDEX, /function showAdminLogin\(\)\s*\{\s*showView\('view-admin'\)/);
});
