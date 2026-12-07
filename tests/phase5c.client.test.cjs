'use strict';
// Phase 5c — browser side: "your turn to pick" detection using the REAL draft functions from netlify/index.html plus
// netlify/mgc-notify.js, and the phone alert payload / service worker options. Fake golfers only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadApp, index } = require('./helpers/load-app.cjs');

const NOTIFY_JS = fs.readFileSync(path.join(__dirname, '../netlify/mgc-notify.js'), 'utf8');
const SW_JS = fs.readFileSync(path.join(__dirname, '../netlify/mgc-sw.js'), 'utf8');
const DRAFT = ['buildSharedDraftOrder', 'getDraftCaptainTeams', 'getDraftPickedPlayers', 'getCurrentDraftSlot', 'getCurrentDraftSettings',
  'rotateDraftTeams', 'parseCustomDraftSequence', 'getActiveTeams', 'getActiveTeamCount', 'isCaptainPlayer', 'cleanName',
  'getCaptainDraftTeam', 'getCaptainAccessTeam', 'getCaptainAccessPlayer', 'getCaptainAccess', 'getCaptainAccessKey', 'getMyPlayer',
  'getTeamName', 'getCaptainForTeamId', 'isMyCaptainDraftTurn', 'hasAdminCaptainOverride', 'getAdminCaptainOverrideKey'];

function store() { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m }; }
function fakeDoc() {
  const els = {};
  const mk = id => ({ id, innerHTML: '', textContent: '', className: '', style: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, addEventListener() {} });
  return { els, readyState: 'complete', getElementById: id => els[id] || null, createElement: () => mk(null),
    body: { appendChild(n) { if (n.id) els[n.id] = n; } }, head: { appendChild() {} } };
}

// Today: 2 teams, captains Alpha (team 1) and Bravo (team 2), four golfers waiting to be picked.
function league() {
  const t = '2026-11-28T13:00:00Z';
  const teams = [{ id: 1, team_number: 1, team_name: 'Team 1', captain_id: 'p-alpha' }, { id: 2, team_number: 2, team_name: 'Team 2', captain_id: 'p-bravo' }];
  const players = [
    { id: 'p-alpha', name: 'Fake Alpha', status: 'approved', team: 1, is_captain: true, registered_at: t },
    { id: 'p-bravo', name: 'Fake Bravo', status: 'approved', team: 2, is_captain: true, registered_at: t },
    ...['Charlie', 'Delta', 'Echo', 'Foxtrot'].map((n, i) => ({ id: 'p-' + n.toLowerCase(), name: 'Fake ' + n, status: 'approved', team: null, is_captain: false, registered_at: t, updated_at: null }))
  ];
  return { teams, players, numTeams: 2, teamMode: 'manual', settings: { draft_mode: 'down_down_up', draft_first_team: 1, num_teams: 2 }, teamsSubmitted: false, announcements: [] };
}

function device({ me, rpc, admin = false, linked = !!rpc } = {}) {
  const localStorage = store();
  if (me) localStorage.setItem('gmg_player_id', me);
  const vibes = [];
  const document = fakeDoc();
  const calls = [];
  const app = loadApp(DRAFT, { localStorage, document, setTimeout, Promise, URL, URLSearchParams, getTodayKey: () => '2026-11-28' });
  const ctx = app.ctx;
  ctx.window = ctx; ctx.appState = league();
  vm.runInContext('appState = window.appState', ctx);
  ctx.navigator = { vibrate: p => { vibes.push(p); return true; } };
  ctx.location = { origin: 'https://x.test', search: '', href: 'https://x.test/' };
  ctx.getTodayKey = () => '2026-11-28';
  ctx.showCaptainTeamsPage = () => calls.push('open-draft');
  ctx.MGCAccounts = { isLinked: () => linked, isAdmin: () => admin };
  ctx.supabaseClient = { rpc: async (name, args) => { calls.push([name, args]); return rpc ? rpc(name, args) : { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }; } };
  vm.runInContext(NOTIFY_JS, ctx, { filename: 'mgc-notify.js' });
  const pickTo = (who, team) => { const p = ctx.appState.players.find(x => x.id === who); p.team = team; p.updated_at = new Date(Date.now() + calls.length * 1000 + Math.random()).toISOString(); };
  return { ctx, N: ctx.MGCNotify, vibes, calls, document, banner: () => (document.els['mgc-turn-host'] || {}).innerHTML || '', pickTo };
}
const order = d => JSON.stringify(vm.runInContext('buildSharedDraftOrder()', d.ctx));

test('P5c UI: captain on the clock gets the banner + vibration once per pick; it goes away after the pick', async () => {
  const d = device({ me: 'p-alpha' });
  const r1 = await d.N.checkDraftTurn();
  assert.equal(r1.state, 'my_turn');
  assert.match(d.banner(), /Your turn to pick!/);
  assert.match(d.banner(), /Team 1 · pick #1/);
  assert.deepEqual(JSON.parse(JSON.stringify(d.vibes)), [[300, 120, 300, 120, 700]]);
  await d.N.checkDraftTurn(); await d.N.checkDraftTurn();     // the 15-second sync / realtime fire again
  assert.equal(d.vibes.length, 1, 'no repeat buzz for the same pick');
  d.pickTo('p-charlie', 1);                                   // Alpha picks -> Bravo's turn
  const r2 = await d.N.checkDraftTurn();
  assert.equal(r2.state, 'waiting');
  assert.equal(d.banner(), '');
});

test('P5c UI: other captain and plain players never get the banner; admin override is not a "turn"', async () => {
  const bravo = device({ me: 'p-bravo' });
  assert.equal((await bravo.N.checkDraftTurn()).state, 'waiting'); assert.equal(bravo.vibes.length, 0);
  const plain = device({ me: 'p-charlie' });
  plain.ctx.appState.players.find(p => p.id === 'p-charlie').team = 1;   // picked onto Team 1, not a captain
  plain.ctx.appState.players.find(p => p.id === 'p-delta').team = 2;
  plain.ctx.appState.players.find(p => p.id === 'p-delta').updated_at = '2026-11-28T14:00:00Z';
  plain.ctx.appState.players.find(p => p.id === 'p-charlie').updated_at = '2026-11-28T13:30:00Z';
  // down/down/up with 2 teams: pick #3 is Team 1 again — Charlie is on Team 1 but is not its captain
  assert.equal((await plain.N.checkDraftTurn()).state, 'waiting'); assert.equal(plain.vibes.length, 0);
  const admin = device({ me: null });
  admin.ctx.localStorage.setItem('gmg_admin_captain_override_2026-11-28', 'true');
  assert.equal((await admin.N.checkDraftTurn()).state, 'waiting'); assert.equal(admin.vibes.length, 0);
});

test('P5c UI: signed-in captain device tells the server once per pick; works in-app even before the DB change', async () => {
  const d = device({ me: 'p-alpha', rpc: async () => ({ data: { created: true, reason: 'sent' }, error: null }) });
  await d.N.checkDraftTurn(); await d.N.checkDraftTurn();
  const sent = JSON.parse(JSON.stringify(d.calls.filter(c => Array.isArray(c) && c[0] === 'notify_draft_turn')));
  assert.deepEqual(sent, [['notify_draft_turn', { p_team_id: 1, p_pick_index: 0 }]]);
  d.pickTo('p-charlie', 1);
  await d.N.checkDraftTurn();
  assert.deepEqual(JSON.parse(JSON.stringify(d.calls.filter(c => Array.isArray(c) && c[0] === 'notify_draft_turn').map(c => c[1]))), [{ p_team_id: 1, p_pick_index: 0 }, { p_team_id: 2, p_pick_index: 1 }]);
  // DB change not applied yet: the function is missing -> no errors, stop asking, banner still works
  const old = device({ me: 'p-alpha', linked: true });
  const r = await old.N.checkDraftTurn();
  assert.equal(r.state, 'my_turn'); assert.equal(old.vibes.length, 1);
  old.pickTo('p-charlie', 1); await old.N.checkDraftTurn();
  assert.equal(old.calls.filter(c => Array.isArray(c)).length, 1);
  // not signed in at all: never calls the server
  const anon = device({ me: 'p-alpha', linked: false });
  await anon.N.checkDraftTurn();
  assert.equal(anon.calls.filter(c => Array.isArray(c)).length, 0);
});

test('P5c UI: checking turns never changes the draft order or the players', async () => {
  const d = device({ me: 'p-alpha', rpc: async () => ({ data: { created: true }, error: null }) });
  const before = order(d); const players = JSON.stringify(d.ctx.appState.players);
  for (let i = 0; i < 3; i++) await d.N.checkDraftTurn();
  assert.equal(order(d), before);
  assert.equal(JSON.stringify(d.ctx.appState.players), players);
  d.ctx.appState.teamsSubmitted = true;                       // draft over -> idle, no banner
  assert.equal((await d.N.checkDraftTurn()).state, 'idle'); assert.equal(d.banner(), '');
});

test('P5c UI: "Pick now" opens the team picks page; tapping a captain/turn alert deep link does too', async () => {
  const d = device({ me: 'p-alpha' });
  await d.N.checkDraftTurn();
  d.N.openDraft();
  assert.ok(d.calls.includes('open-draft')); assert.equal(d.banner(), '');
  const e = device({ me: 'p-alpha' });
  await e.N.handleLink('https://x.test/?notification=9&open=draft');
  assert.ok(e.calls.includes('open-draft'));
});

test('P5c: index.html wires it up: turn check after each data refresh; bell shows "Just for you" and opens picks', () => {
  const { html, decls } = index();
  assert.match(decls.get('loadAllData'), /MGCNotify\?\.checkDraftTurn\?\.\(\)/);
  assert.match(decls.get('renderNotificationCenter'), /Just for you/);
  assert.match(decls.get('markNotificationRead'), /draft_turn[\s\S]*openDraft/);
  assert.ok(html.includes('mgc-notify.js'));
});

test('P5c push: turn alert buzzes, stays until tapped, opens picks, expires in 10 min; others unchanged', async () => {
  const { buildPayload, handlePush, DRAFT_VIBRATE } = await import(path.join(__dirname, '../supabase/functions/send-push/core.mjs'));
  const p = buildPayload({ id: 9, type: 'draft_turn', title: '⏰ Your turn to pick!', message: 'Pick #3' });
  assert.deepEqual(p.vibrate, DRAFT_VIBRATE); assert.equal(p.requireInteraction, true); assert.equal(p.renotify, true);
  assert.equal(p.url, '/?notification=9&open=draft'); assert.equal(p.tag, 'mgc-draft-turn');
  const c = buildPayload({ id: 10, type: 'captain', title: '👑', message: 'x' });
  assert.equal(c.url, '/?notification=10&open=draft'); assert.equal(c.vibrate, undefined); assert.equal(c.requireInteraction, undefined);
  assert.equal(buildPayload({ id: 11, type: 'scorekeeper', title: '📝', message: 'x' }).url, '/?notification=11&open=scorecard');
  assert.equal(buildPayload({ id: 12, type: 'announcement', title: 'A', message: 'x', announcement_id: 3 }).url, '/?announcement=3&notification=12');
  const ttls = [];
  const env = { PUSH_WEBHOOK_SECRET: 's3cret-test', VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 'k' };
  for (const type of ['draft_turn', 'captain']) {
    await handlePush({ body: { notification_id: 1 }, secretHeader: 's3cret-test', env,
      rpc: async n => (n === 'push_targets' ? { notification: { id: 1, type, title: 't', message: 'm' }, subscriptions: [{ id: 1, endpoint: 'https://e', p256dh: 'x', auth: 'y' }] } : null),
      send: async (_s, _p, o) => { ttls.push(o.TTL); } });
  }
  assert.deepEqual(ttls, [600, 6 * 3600]);
});

test('P5c service worker: passes vibration + stay-on-screen to the phone only when the alert asks for it', async () => {
  const shown = []; const handlers = {};
  const self = { addEventListener: (t, f) => { handlers[t] = f; }, registration: { showNotification: async (t, o) => shown.push([t, o]) }, location: { origin: 'https://x.test' }, clients: {} };
  vm.runInNewContext(SW_JS, { self, URL });
  const fire = async d => { let w; handlers.push({ data: { json: () => d }, waitUntil: p => { w = p; } }); await w; };
  await fire({ title: '⏰ Your turn to pick!', body: 'Pick #3', tag: 'mgc-draft-turn', url: '/?open=draft', vibrate: [300, 120, 700], requireInteraction: true, renotify: true });
  await fire({ title: '📢 News', body: 'x', url: '/' });
  assert.deepEqual(shown[0][1].vibrate, [300, 120, 700]); assert.equal(shown[0][1].requireInteraction, true); assert.equal(shown[0][1].renotify, true);
  assert.equal(shown[1][1].vibrate, undefined); assert.equal(shown[1][1].requireInteraction, undefined);
});
