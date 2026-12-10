'use strict';
// Demo mode (?demo=1): runs on a fake in-memory database, never touches the real league, and uses the app's own
// scoring / payout functions (loaded here straight out of netlify/index.html) to build realistic fake data.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { loadApp, index } = require('./helpers/load-app.cjs');

const NET = path.join(__dirname, '../netlify');
const DEMO_SRC = fs.readFileSync(path.join(NET, 'mgc-demo.js'), 'utf8');
const GUARD_SRC = fs.readFileSync(path.join(NET, 'mgc-preview-guard.js'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(NET, 'index.html'), 'utf8');

const ENGINE = ['CLIFFSIDE_HOLES', 'scoreToPoints', 'calculateHolePointsForScores', 'splitPoolAmongTeams', 'calculateMoneyGamePayouts',
  'getTeamName', 'buildCanonicalHistoryPayload'];

// A fake browser around the REAL mgc-demo.js. Every outside door is a spy so we can prove nothing leaves.
function boot({ search = '?demo=1', hostname = 'golf-money-game-live.netlify.app', session = {} } = {}) {
  const calls = { fetch: [], xhr: [], ws: [], beacon: [], realCreateClient: 0, reload: 0, replace: [] };
  const ss = new Map(Object.entries(session));
  const appState = { players: [], teams: [{ id: 1 }, { id: 2 }], leagueHistory: [] };
  class XHR { open(m, u) { calls.xhr.push(u); } }
  class WS { constructor(u) { calls.ws.push(u); } }
  class Resp { constructor(body, init) { this.body = body; this.status = (init && init.status) || 200; } text() { return Promise.resolve(this.body); } }
  const origFetch = async (u) => { calls.fetch.push(String(u)); return new Resp('ok'); };
  const loc = { search, hostname, pathname: '/', href: 'https://' + hostname + '/' + search, reload() { calls.reload++; }, replace(u) { calls.replace.push(u); } };
  const realCreate = () => { calls.realCreateClient++; return { real: true }; };
  const sb = loadApp(ENGINE, {
    appState, location: loc, fetch: origFetch, XMLHttpRequest: XHR, WebSocket: WS, Response: Resp, URLSearchParams,
    navigator: { sendBeacon: u => { calls.beacon.push(u); return true; } },
    sessionStorage: { getItem: k => (ss.has(k) ? ss.get(k) : null), setItem: (k, v) => ss.set(k, String(v)), removeItem: k => ss.delete(k) },
    supabase: { createClient: realCreate }, setTimeout, Promise, Proxy, Reflect, Object, Array, Error, TypeError, RegExp, Symbol
  });
  sb.ctx.window = undefined;
  const before = { fetch: sb.ctx.fetch, createClient: sb.ctx.supabase.createClient };
  vm.runInContext(DEMO_SRC, sb.ctx, { filename: 'mgc-demo.js' });
  return { sb, calls, ss, before, demo: sb.ctx.MGCDemo, loc, appState };
}
const demoClient = b => b.sb.ctx.supabase.createClient('https://uwkmmrqnpnhlustrxees.supabase.co', 'key');
const realKeys = b => { const out = []; for (let i = 0; i < b.sb.localStorage.length; i++) out.push(b.sb.localStorage.key(i)); return out; };
async function seeded(b) {                 // first query seeds the fake database using the page's real scoring functions
  const c = demoClient(b);
  await c.from('teams').select('*');
  return c;
}

test('off by default: without ?demo=1 nothing is replaced', () => {
  const b = boot({ search: '' });
  assert.equal(b.demo.active, false);
  assert.equal(b.sb.ctx.supabase.createClient, b.before.createClient);
  assert.equal(b.sb.ctx.fetch, b.before.fetch);
  assert.equal(b.sb.ctx.MGC_SCHEDULER_REMOTE_WRITES, undefined);
  assert.equal(typeof b.demo.enter, 'function');
  assert.equal(typeof b.demo.exit, 'function');
});

test('?demo=1 turns it on and remembers it for this tab; ?demo=0 turns it off', () => {
  const on = boot();
  assert.equal(on.demo.active, true);
  assert.equal(on.ss.get('mgc_demo_on'), '1');
  const again = boot({ search: '', session: { mgc_demo_on: '1' } });
  assert.equal(again.demo.active, true);
  const off = boot({ search: '?demo=0', session: { mgc_demo_on: '1' } });
  assert.equal(off.demo.active, false);
  assert.equal(off.ss.has('mgc_demo_on'), false);
});

test('demo never builds a real database client: createClient returns the in-memory fake', () => {
  const b = boot();
  const c = demoClient(b);
  assert.equal(c.__mgcDemo, true);
  assert.equal(c.real, undefined);
  assert.equal(b.calls.realCreateClient, 0);
});

test('the network fence: the league database, its websocket, beacons and its Google Sheet never get through', async () => {
  const b = boot();
  const { ctx } = b.sb;
  await assert.rejects(() => ctx.fetch('https://uwkmmrqnpnhlustrxees.supabase.co/rest/v1/players?select=*'), /not reachable/);
  await assert.rejects(() => ctx.fetch('https://uwkmmrqnpnhlustrxees.supabase.co/rest/v1/rpc/register_for_today', { method: 'POST' }), /not reachable/);
  await assert.rejects(() => ctx.fetch({ url: 'https://abc.supabase.co/functions/v1/x' }), /not reachable/);
  assert.throws(() => new ctx.XMLHttpRequest().open('POST', 'https://uwkmmrqnpnhlustrxees.supabase.co/rest/v1/players'), /not reachable/);
  assert.throws(() => new ctx.WebSocket('wss://uwkmmrqnpnhlustrxees.supabase.co/realtime/v1/websocket'), /realtime/);
  assert.equal(ctx.navigator.sendBeacon('https://uwkmmrqnpnhlustrxees.supabase.co/rest/v1/x', '{}'), false);
  assert.deepEqual([b.calls.fetch, b.calls.xhr, b.calls.ws, b.calls.beacon], [[], [], [], []]);   // nothing reached the real doors
  assert.equal(b.demo.blocked.length, 6);
  // the real league's Google Sheet is answered with FAKE averages instead
  await seeded(b);
  const sheet = await ctx.fetch('https://docs.google.com/spreadsheets/d/e/2PACX-REAL/pub?output=csv&t=1');
  const csv = await sheet.text();
  assert.equal(b.calls.fetch.length, 0);
  const names = csv.split('\n').slice(1).map(l => l.split(',')[0]);
  assert.equal(names.length, 12);
  names.forEach(n => assert.ok(b.demo.GOLFERS.some(g => g.name === n), 'not a fake golfer: ' + n));
  // anything else (fonts, weather) is left alone
  await ctx.fetch('https://api.open-meteo.com/v1/forecast');
  assert.deepEqual(b.calls.fetch, ['https://api.open-meteo.com/v1/forecast']);
});

test('PROVE: a whole game day of reads and writes through the demo client sends zero requests anywhere', async () => {
  const b = boot();
  const c = await seeded(b);
  const w = [];
  const ok = r => { assert.equal(r.error, null, JSON.stringify(r.error)); return r; };
  // sign-ups, approve, team + captain assignment, scores, history, settings, deletes, upserts
  const ins = ok(await c.from('players').insert([{ name: 'Test Walkup', status: 'pending' }, { name: 'Second', status: 'approved' }]).select('*'));
  assert.equal(ins.data.length, 2);
  ok(await c.from('players').update({ status: 'approved' }).eq('id', ins.data[0].id));
  ok(await c.from('players').update({ is_captain: true, team: 1 }).eq('id', ins.data[1].id));
  ok(await c.from('teams').update({ captain_id: ins.data[1].id }).eq('id', 1));
  ok(await c.from('live_team_scores').upsert([{ game_date: '2026-12-07', team_id: 1, current_hole: 3, score_data: { a: 1 } }], { onConflict: 'game_date,team_id' }));
  ok(await c.from('live_team_scores').upsert([{ game_date: '2026-12-07', team_id: 1, current_hole: 4, score_data: { a: 2 } }], { onConflict: 'game_date,team_id' }));
  assert.equal((await c.from('live_team_scores').select('*')).data.length, 1);
  assert.equal((await c.from('live_team_scores').select('*').eq('team_id', 1).single()).data.current_hole, 4);
  ok(await c.from('settings').update({ game_started: true }).eq('key', 'app'));
  assert.equal((await c.from('settings').select('*').eq('key', 'app').limit(1)).data[0].game_started, true);
  ok(await c.from('game_history').insert([{ player_name: 'Birdie Barb', game_date: '2026-12-07', stroke_score: 80 }]).select('*').single());
  // filters: in / not / lt / gte / or / order / limit
  assert.equal((await c.from('players').select('*').in('id', [ins.data[0].id])).data.length, 1);
  assert.equal((await c.from('players').select('*').not('id', 'is', null)).data.length, 14);   // 12 seeded for round 11 + 2 inserted
  assert.equal((await c.from('players').select('*').lt('registered_at', '2000-01-01T00:00:00Z')).data.length, 0);
  assert.equal((await c.from('players').select('*').or('registered_at.is.null,registered_at.lt."2000-01-01T00:00:00.000Z"')).data.length, 0);
  const hist = (await c.from('game_history').select('*').order('created_at', { ascending: false }).limit(5)).data;
  assert.equal(hist.length, 5);
  // deleting a captain clears teams.captain_id the way the real database does
  ok(await c.from('players').delete().eq('id', ins.data[1].id));
  assert.equal((await c.from('teams').select('*').eq('id', 1).single()).data.captain_id, null);
  // unique rules + server functions + sign-in + photos + edge functions
  const dup = await c.from('league_players').insert([{ name: 'Birdie Barb', normalized_name: 'birdie barb' }]);
  assert.equal(dup.error.code, '23505');
  assert.equal((await c.rpc('register_for_today')).error.code, 'PGRST202');
  assert.equal((await c.auth.getSession()).data.session, null);
  assert.ok((await c.auth.signInWithOtp({ email: 'a@b.c' })).error);
  assert.ok((await c.storage.from('player-profile-photos').upload('x', {})).error);
  assert.ok((await c.functions.invoke('x')).error);
  // realtime still works in memory
  const seen = [];
  c.channel('t').on('postgres_changes', { event: '*', schema: 'public', table: 'players' }, p => seen.push(p.eventType)).subscribe();
  await c.from('players').insert([{ name: 'Live Update' }]);
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(seen, ['INSERT']);
  // nothing left the browser, ever
  assert.deepEqual([b.calls.fetch, b.calls.xhr, b.calls.ws, b.calls.beacon], [[], [], [], []]);
  assert.equal(b.calls.realCreateClient, 0);
  assert.equal(w.length, 0);
});

test('localStorage is redirected to a demo-only namespace; the real app keys are untouched and invisible', () => {
  const b = boot();
  b.sb.localStorage.setItem('gmg_admin_device', 'REAL');          // a real-app key already on this phone
  const demoLS = b.sb.ctx.localStorage;
  assert.equal(demoLS.getItem('gmg_admin_device'), null);
  demoLS.setItem('gmg_player_id', 'demo-1');
  demoLS.setItem('gmg_live_score_x', '{}');
  assert.equal(b.sb.localStorage.getItem('gmg_player_id'), null);
  assert.equal(b.sb.localStorage.getItem('mgc_demo::gmg_player_id'), 'demo-1');
  assert.equal(b.sb.localStorage.getItem('gmg_admin_device'), 'REAL');
  assert.deepEqual(Object.keys(demoLS).sort(), ['gmg_live_score_x', 'gmg_player_id']);
  demoLS.clear();
  assert.equal(b.sb.localStorage.getItem('gmg_admin_device'), 'REAL');
  assert.deepEqual(Object.keys(demoLS), []);
});

test('the weekly schedule stays on this device in demo, even on the live address (no server write)', () => {
  const b = boot({ hostname: 'golf-money-game-live.netlify.app' });
  assert.equal(b.sb.ctx.MGC_SCHEDULER_REMOTE_WRITES, false);
});

test('Reset wipes only the demo namespace and reloads fresh; Exit leaves demo mode', async () => {
  const b = boot();
  await seeded(b);
  b.sb.localStorage.setItem('gmg_admin_device', 'REAL');
  assert.ok(realKeys(b).some(k => k.startsWith('mgc_demo::')));
  b.demo.reset();
  assert.equal(b.calls.reload, 1);
  assert.deepEqual(realKeys(b).filter(k => k.startsWith('mgc_demo::')), []);
  assert.equal(b.sb.localStorage.getItem('gmg_admin_device'), 'REAL');
  b.demo.exit();
  assert.equal(b.ss.has('mgc_demo_on'), false);
  assert.deepEqual(b.calls.replace, ['/']);
});

test('the preview write-guard stays out of the way in demo (the fake database is the safety), and still blocks everywhere else', () => {
  const run = demoActive => {
    const root = { document: { readyState: 'complete', body: { insertBefore() {}, firstChild: null }, getElementById: () => null, addEventListener() {}, createElement: () => ({ style: {}, setAttribute() {} }) }, location: { hostname: 'demo-mode--golf-money-game-live.netlify.app' }, console, MGCDemo: { active: demoActive } };
    root.window = root; vm.createContext(root); vm.runInContext(GUARD_SRC, root);
    return root.MGCPreviewGuard.writesBlocked();
  };
  assert.equal(run(true), false);
  assert.equal(run(false), true);
});

// ---------------------------------------------------------------------------------------------------- realistic data
function freshWithRealEngine() {
  const b = boot();
  const env = { scoreToPoints: b.sb.ctx.scoreToPoints, calculateHolePointsForScores: b.sb.ctx.calculateHolePointsForScores,
    calculateMoneyGamePayouts: b.sb.ctx.calculateMoneyGamePayouts, buildCanonicalHistoryPayload: b.sb.ctx.buildCanonicalHistoryPayload,
    pars: b.sb.run('CLIFFSIDE_HOLES').map(h => h.par) };
  b.appState.teams = [1, 2, 3, 4, 5, 6, 7, 8].map(n => ({ id: n }));
  return { b, env, db: b.demo._gen.freshDb(env, new Date('2026-12-07T19:00:00Z')) };
}

test('demo golfers: 12 obviously fake names, skill from a scratch-ish 74 to a 104 average, group average about 87', () => {
  const { b } = freshWithRealEngine();
  const G = b.demo.GOLFERS;
  assert.equal(G.length, 12);
  assert.equal(new Set(G.map(g => g.id)).size, 12);
  const avg = G.reduce((a, g) => a + 72 + g.hcp, 0) / G.length;
  assert.ok(avg >= 85 && avg <= 90, 'expected group average 85–90, got ' + avg);
});

test('18-hole rounds are realistic: totals 72–105, group average 85–90, front and back in the low-to-mid 40s, some birdies, some doubles', () => {
  const { b, env } = freshWithRealEngine();
  const g = b.demo._gen, rng = g.mulberry32(99), pars = env.pars;
  assert.equal(pars.reduce((a, c) => a + c, 0), 72);
  let n = 0, sum = 0, front = 0, back = 0, birdies = 0, doubles = 0, holes = 0, min = 999, max = 0;
  const perGolfer = [];
  b.demo.GOLFERS.forEach(gf => {
    let s = 0;
    for (let i = 0; i < 100; i++) {
      const r = g.genRound(gf.hcp, rng, pars);
      assert.equal(r.scores.length, 18);
      assert.ok(r.scores.every(x => Number.isInteger(x) && x >= 1));
      min = Math.min(min, r.total); max = Math.max(max, r.total);
      sum += r.total; front += r.front; back += r.back; s += r.total; n++;
      r.scores.forEach((x, h) => { holes++; if (x < pars[h]) birdies++; if (x >= pars[h] + 2) doubles++; });
    }
    perGolfer.push(s / 100);
  });
  const avg = sum / n;
  assert.ok(avg >= 85 && avg <= 90, 'group average ' + avg);
  assert.ok(min >= 72 && max <= 105, `range ${min}–${max}`);
  assert.ok(Math.min(...perGolfer) < 78 && Math.max(...perGolfer) > 98, 'golfer averages should spread from ~75 to ~100');
  assert.ok(front / n >= 40 && front / n <= 46 && back / n >= 40 && back / n <= 46, `front ${front / n} back ${back / n}`);
  assert.ok(birdies / holes > 0.03 && birdies / holes < 0.12, 'birdie rate ' + birdies / holes);
  assert.ok(doubles / holes > 0.12 && doubles / holes < 0.40, 'double-or-worse rate ' + doubles / holes);
});

test('the same skill gives the same kind of round every time (an average player is mid-40s per nine)', () => {
  const { b, env } = freshWithRealEngine();
  const g = b.demo._gen, rng = g.mulberry32(5);
  let f = 0;
  for (let i = 0; i < 400; i++) f += g.genRound(15, rng, env.pars).front;
  assert.ok(f / 400 > 42 && f / 400 < 46);
});

test('seed data: fake history built with the app\'s own scoring and payout code', () => {
  const { b, env, db } = freshWithRealEngine();
  const T = db.tables;
  assert.equal(T.teams.length, 8);
  assert.equal(T.players.length, 12);                  // v3: round 11 starts with all 12 signed up, approved and on teams
  assert.equal(T.league_players.length, 12);
  assert.equal(T.settings.find(s => s.key === 'app').registration_closed, false);
  const rows = T.game_history;
  assert.equal(rows.length, 120, 'history rows: 12 golfers × 10 rounds');
  const names = new Set(b.demo.GOLFERS.map(g => g.name));
  rows.forEach(r => assert.ok(names.has(r.player_name), 'unexpected name ' + r.player_name));
  rows.forEach(r => { assert.ok(r.stroke_score >= 72 && r.stroke_score <= 105, 'round ' + r.stroke_score); assert.equal(r.round_score, r.stroke_score); });
  const avg = rows.reduce((a, r) => a + r.stroke_score, 0) / rows.length;
  assert.ok(avg >= 85 && avg <= 90, 'history average ' + avg);
  const byDate = {};
  rows.forEach(r => { (byDate[r.game_date] = byDate[r.game_date] || []).push(r); });
  const dates = Object.keys(byDate).sort();
  assert.equal(dates.length, 10);
  const now = new Date('2026-12-07T19:00:00Z');
  dates.forEach(d => {
    assert.ok(new Date(d + 'T12:00:00') < now, 'history is in the past');
    assert.equal(new Date(d + 'T12:00:00').getDay(), 6, d + ' should be a Saturday');
    const day = byDate[d];
    const pot = day.length * 20;
    const paid = day.reduce((a, r) => a + r.money_won, 0);
    assert.ok(Math.abs(paid - pot) < 0.6, `${d}: paid ${paid} of pot ${pot}`);        // every dollar of the pot is paid out by the real payout rules
    const first = day.filter(r => r.place === 1);
    assert.ok(first.length >= 2 && first.every(r => r.won === true && r.result === 'win'));
    assert.ok(Math.max(...day.map(r => r.team_total)) === first[0].team_total);        // winners really have the best team total
  });
  // points on each row are the player's real hole points total (0–72 range) from the app's scoreToPoints
  rows.forEach(r => assert.ok(r.points >= 5 && r.points <= 60, 'points ' + r.points));
  // the fake legacy-sheet averages match the history
  const csv = b.demo._gen.legacySheetCsv(rows).split('\n');
  assert.equal(csv[0], 'Player,Rounds,Last Round,Avg');
  assert.equal(csv.length, 13);
});

test('PROTECTED: the scoring engine is not copied or edited by demo mode', () => {
  assert.doesNotMatch(DEMO_SRC, /function\s+(scoreToPoints|calculateHolePointsForScores|calculateMoneyGamePayouts|splitPoolAmongTeams|getTeamMoneyTotals|getFinalRecapData)\b/);
  assert.doesNotMatch(DEMO_SRC, /(scoreToPoints|calculateHolePointsForScores|calculateMoneyGamePayouts)\s*=\s*(function|\()/);
  assert.match(DEMO_SRC, /pick\('scoreToPoints'/);          // it calls the page's own functions
  // The app's main script is byte-identical to the tie-push branch (cfe6256, = live main febc7ec + MGC-17 payout change); only the <head> script tag and one tile were added.
  let old = null;
  try { old = execFileSync('git', ['show', 'cfe6256:netlify/index.html'], { cwd: path.join(__dirname, '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (_) {}
  if (!old) return;                                          // shallow clone without that commit: skip the comparison
  const { mainScript } = require('./helpers/load-app.cjs');
  assert.equal(mainScript(INDEX_HTML), mainScript(old));
});

test('no real league identifiers or keys are baked into demo mode', () => {
  assert.doesNotMatch(DEMO_SRC, /uwkmmrqnpnhlustrxees/);
  assert.doesNotMatch(DEMO_SRC, /eyJ[A-Za-z0-9_-]{20,}/);
  assert.doesNotMatch(DEMO_SRC, /2PACX-/);
  assert.doesNotMatch(DEMO_SRC, /ADMIN_PASSWORD\s*=/);       // reads the page's constant at click time; never copies or prints it
});

test('wiring: demo loads in <head> right after the supabase library and BEFORE the guard and the app; Run the Game has a Demo Mode tile', () => {
  const cdn = INDEX_HTML.indexOf('@supabase/supabase-js');
  const demo = INDEX_HTML.indexOf('<script src="mgc-demo.js"></script>');
  const guard = INDEX_HTML.indexOf('<script src="mgc-preview-guard.js"></script>');
  const app = INDEX_HTML.indexOf('const SUPABASE_URL');
  assert.ok(cdn > 0 && cdn < demo && demo < guard && guard < app);
  assert.match(INDEX_HTML, /id="rtg-demo-tile"[^>]*onclick="MGCDemo\.tile\(\)"/);
  assert.match(INDEX_HTML, /<b>Demo Mode<\/b>/);
});

test('the production build ships demo mode (it must be shareable) and still drops the old demo pages', () => {
  const root = path.join(__dirname, '..');
  const dest = path.join(root, 'site-publish');
  const had = fs.existsSync(dest);
  try {
    execFileSync('bash', ['scripts/netlify-publish.sh'], { cwd: root, env: { ...process.env, MGC_PUBLISH_MODE: 'production' }, stdio: 'pipe' });
    assert.equal(fs.existsSync(path.join(dest, 'mgc-demo.js')), true);
    for (const f of ['scheduler-demo.html', 'admin-demo.html']) assert.equal(fs.existsSync(path.join(dest, f)), false);
  } finally {
    if (!had) fs.rmSync(dest, { recursive: true, force: true });
  }
});
