'use strict';
// Demo league (issue #11), end to end in the REAL app on a phone-size headless Chrome:
//   seeded 12 golfers × 10 rounds on the leaderboard and averages → admin opens registration → a golfer registers with
//   the real form and the admin approves → the rest sign up → captains + teams → a captain keeps score hole by hole →
//   every team submits → payouts → round 11 is finalized into DEMO history → Reset demo restores the 10-round baseline.
// Isolation: every request to the league database (any *.supabase.* host), Netlify functions or the push service is
// recorded and refused, and the test fails if even one is attempted. The real supabase-js library is allowed to load,
// so demo has to beat the real client. Then the SAME page without ?demo=1 is loaded to show the live path is untouched.
// Optional: MGC_DEMO_BASE_URL=https://deploy-preview-… runs it against a Netlify preview; MGC_SHOTS_DIR=… saves screenshots.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

function findPuppeteer() {
  const tries = [process.env.PUPPETEER_CORE_PATH, path.join(__dirname, 'node_modules/puppeteer-core'), '/workspace/golfcrew-local/node_modules/puppeteer-core'].filter(Boolean);
  for (const p of tries) { try { return require(p); } catch (_) {} }
  return null;
}
const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => fs.existsSync(p));
const puppeteer = findPuppeteer();
const SKIP = !puppeteer || !CHROME ? 'needs puppeteer-core and a headless Chrome' : false;
const NET = path.join(__dirname, '../netlify');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const SHOTS = process.env.MGC_SHOTS_DIR || '';
const DB = /\.supabase\.(co|in|net)/i;
const OUTBOUND = /\/\.netlify\/functions\/|onesignal\.com|fcm\.googleapis|push\.services\.mozilla|web\.push\.apple/i;

test('demo league end to end: 12 golfers × 10 rounds, registration, captain, scorekeeper, admin, round 11, Reset demo; zero database requests',
  { skip: SKIP, timeout: 300000 }, async () => {
  let server = null, base = process.env.MGC_DEMO_BASE_URL || '';
  if (!base) {
    server = http.createServer((req, res) => {
      const f = path.join(NET, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+$/, 'index.html') || 'index.html');
      const file = fs.existsSync(f) && fs.statSync(f).isFile() ? f : path.join(NET, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain' });
      fs.createReadStream(file).pipe(res);
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = 'http://demo-league.example.test:' + server.address().port;
  }
  base = base.replace(/\/+$/, '');
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--host-resolver-rules=MAP demo-league.example.test 127.0.0.1'] });
  let shotN = 0;
  try {
    const page = await browser.newPage();
    let dbRequests = [], outbound = [], writesOut = [], netlifyToolbar = 0;
    const pageErrors = [];
    await page.setRequestInterception(true);
    page.on('request', r => {
      const u = r.url(), m = r.method();
      if (DB.test(u) && !/jsdelivr/.test(u)) { dbRequests.push(m + ' ' + new URL(u).pathname); return r.abort(); }
      if (OUTBOUND.test(u)) { outbound.push(m + ' ' + u.split('?')[0]); return r.abort(); }
      if (/^https:\/\/(app\.netlify\.com|netlify-cdp-loader\.netlify\.app|sessions\.bugsnag\.com)\//.test(u)) { netlifyToolbar++; return r.abort(); }   // Netlify's deploy-preview toolbar (previews only, not the app)
      if (!/^(GET|HEAD|OPTIONS)$/.test(m)) { writesOut.push(m + ' ' + u.split('?')[0]); return r.abort(); }
      if (/open-meteo|fonts\.g/.test(u)) return r.abort();
      r.continue();
    });
    page.on('pageerror', e => pageErrors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const ev = (f, ...a) => page.evaluate(f, ...a);
    const shot = async name => {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await ev(() => window.scrollTo(0, 0)); await wait(300);
      await page.screenshot({ path: path.join(SHOTS, String(++shotN).padStart(2, '0') + '-' + name + '.png') });
    };
    const tool = async d => {
      await ev(() => MGCDemo.openTools()); await wait(200);
      await ev(x => document.querySelector('#mgc-demo-sheet [data-d="' + x + '"]').click(), d); await wait(1500);
      const msg = await ev(() => (document.getElementById('mgc-demo-msg') || {}).textContent || '');
      await ev(() => document.getElementById('mgc-demo-sheet').classList.remove('open'));
      return msg;
    };
    const approvedCount = () => ev(() => appState.players.filter(p => p.status === 'approved').length);

    // ---- open the demo
    await page.goto(base + '/?demo=1', { waitUntil: 'networkidle2' }); await wait(1500);
    await ev(() => MGCDemo.reset()); await page.waitForNavigation({ waitUntil: 'networkidle2' }); await wait(1500);   // start from the baseline
    assert.equal(await ev(() => MGCDemo.active), true);
    assert.equal(await ev(() => window.supabaseClient && window.supabaseClient.__mgcDemo), true, 'the page talks to the in-memory demo database');
    const bar = await ev(() => { const b = document.getElementById('mgc-demo-bar'); const r = b.getBoundingClientRect(); return { text: b.innerText, h: r.height }; });
    assert.match(bar.text, /DEMO MODE/);
    assert.ok(bar.h <= 30, 'indicator stays discreet: ' + bar.h + 'px');
    await shot('home-demo-indicator');

    // ---- seeded league: 12 golfers, 10 rounds each, on the app's own leaderboard
    await ev(() => quickNavGo('stats')); await wait(2000);
    const lb = await ev(() => document.getElementById('player-history').innerText);
    assert.match(lb, /League Leaderboard/);
    const golfers = await ev(() => MGCDemo.GOLFERS.map(g => g.name));
    golfers.forEach(n => assert.ok(lb.includes(n), 'leaderboard shows ' + n));
    const hist = await ev(() => MGCDemo._db().tables.game_history.map(r => ({ n: r.player_name, s: r.stroke_score, d: r.game_date })));
    assert.equal(hist.length, 120);
    assert.equal(new Set(hist.map(h => h.d)).size, 10);
    // the app's own leaderboard math (Avg Score column) agrees with each golfer's 10 seeded rounds
    const rowsText = await ev(() => [...document.querySelectorAll('#player-history tr')].map(tr => tr.innerText.replace(/\s+/g, ' ')));
    golfers.forEach(n => {
      const mine = hist.filter(h => h.n === n);
      const row = rowsText.find(r => r.includes(n));
      assert.ok(row, 'row for ' + n);
      assert.ok(row.includes(' 10 ' + (mine.reduce((a, h) => a + h.s, 0) / 10).toFixed(1)), n + ': ' + row);
    });
    await shot('league-leaderboard-12-golfers-10-rounds');
    // the average the profile shows comes from the (fake) league sheet and equals the 10-round mean
    for (const name of ['Birdie Barb', 'Bogey Bob']) {
      const mine = hist.filter(h => h.n === name);
      const shown = await ev(n => loadMyStrokeAverage(n), name);
      assert.equal(mine.length, 10);
      assert.equal(shown.avg, (mine.reduce((a, h) => a + h.s, 0) / 10).toFixed(1), name + ' average');
    }
    await ev(() => quickNavGo('season')); await wait(1800);
    await shot('season-center');

    // ---- admin: Run the Game, registration open
    await ev(() => quickNavGo('admin')); await wait(900);
    assert.equal(await ev(() => !document.getElementById('view-admin-dashboard').classList.contains('hidden')), true);
    await ev(() => MGCScheduler.setOverride('open')); await wait(300);
    assert.equal(await ev(() => MGCScheduler.current().state), 'open');
    await shot('admin-run-the-game');

    // ---- v3: round 11 starts ready: all 12 signed up + approved, 3 teams of 4 with captains, rosters submitted,
    // and this device already plays as a captain
    const start = await ev(() => { const me = getMyPlayer(); return { players: appState.players.length, approved: appState.players.filter(p => p.status === 'approved').length,
      teams: getActiveTeams().map(x => appState.players.filter(p => String(p.team) === String(x.id)).length), rosters: getActiveTeams().every(x => x.roster_submitted),
      me: me && { name: me.name, captain: isCaptainPlayer(me), team: me.team } }; });
    assert.deepEqual(start, { players: 12, approved: 12, teams: [4, 4, 4], rosters: true, me: { name: 'Birdie Barb', captain: true, team: 1 } });

    // ---- every bottom tab in demo: no register-first dead end, no empty state, no error
    const DEAD = /register (this|on this) device|Register this device first|No scores|Nothing here yet|Something went wrong/i;
    for (const key of ['home', 'myteam', 'money', 'season', 'menu']) {
      await ev(k => { const b = document.querySelector('.mgc-nav-btn[data-nav="' + k + '"]'); if (b) b.click(); }, key); await wait(1800);
      const txt = await ev(() => document.body.innerText);
      assert.doesNotMatch(txt, DEAD, key + ' shows a dead end');
      if (key === 'menu') {
        assert.equal(await ev(() => { const p = document.querySelector('.quick-nav-panel'); return !!p && p.getBoundingClientRect().top >= document.getElementById('mgc-demo-bar').getBoundingClientRect().bottom; }), true, 'menu starts below the DEMO MODE strip');
        await ev(() => { const c = [...document.querySelectorAll('.quick-nav-panel button')].find(b => /close/i.test(b.innerText)); if (c) c.click(); }); await wait(400);
      }
      await shot('tab-' + key);
    }
    // the "Demo · Connected · Live" pill sits fully below the opaque DEMO MODE strip, even after scrolling
    const strip = await ev(() => { const b = document.getElementById('mgc-demo-bar'); const s = document.getElementById('live-status'); return { bg: getComputedStyle(b).backgroundColor, barBottom: b.getBoundingClientRect().bottom, pillTop: s.getBoundingClientRect().top }; });
    assert.doesNotMatch(strip.bg, /rgba\([^)]*,\s*0?\.\d+\)/, 'strip is opaque: ' + strip.bg);
    assert.ok(strip.pillTop >= strip.barBottom, JSON.stringify(strip));

    // ---- Play as: switch to a non-captain, then to the league admin, then back to the captain
    const asTool = async name => {
      await ev(() => MGCDemo.openTools()); await wait(250);
      if (name !== undefined) await ev(n => { const sel = document.getElementById('mgc-demo-as'); const o = [...sel.options].find(x => x.text.startsWith(n)); sel.value = o ? o.value : ''; }, name);
      await ev(() => document.querySelector('#mgc-demo-sheet [data-d="as"]').click()); await wait(1200);
      await ev(() => document.getElementById('mgc-demo-sheet').classList.remove('open'));
    };
    await ev(() => MGCDemo.openTools()); await wait(250);
    assert.equal(await ev(() => [...document.querySelectorAll('#mgc-demo-as option')].length), 13, '12 golfers + league admin');
    assert.equal(await ev(() => [...document.querySelectorAll('#mgc-demo-sheet [data-d]')].some(b => b.getAttribute('data-d') === 'go:stats' && /Leaderboard/.test(b.innerText))), true, 'Leaderboard shortcut');
    await shot('demo-tools-play-as');
    await ev(() => document.getElementById('mgc-demo-sheet').classList.remove('open'));
    await asTool('Hook Henry');
    assert.deepEqual(await ev(() => { const me = getMyPlayer(); return me && { name: me.name, captain: isCaptainPlayer(me) }; }), { name: 'Hook Henry', captain: false });
    await page.reload({ waitUntil: 'networkidle2' }); await wait(4000);
    assert.equal(await ev(() => (getMyPlayer() || {}).name), 'Hook Henry', 'Play as choice survives a reload');
    await asTool('');
    assert.equal(await ev(() => getMyPlayer()), null, 'league admin = no golfer');
    await page.reload({ waitUntil: 'networkidle2' }); await wait(4000);
    assert.equal(await ev(() => getMyPlayer()), null, 'admin choice survives a reload');
    await asTool('Birdie Barb');
    assert.equal(await ev(() => isCaptainPlayer(getMyPlayer())), true);

    // ---- Leaderboard shortcut opens the League Leaderboard
    await tool('go:stats'); await wait(1200);
    assert.match(await ev(() => document.getElementById('player-history').innerText), /League Leaderboard/);
    await shot('tools-leaderboard-shortcut');

    // ---- Register Now still works: a new walk-up signs up with the real form
    await ev(() => { showView('view-register'); document.getElementById('reg-name').value = 'Visitor Vic'; }); await wait(300);
    await shot('registration-form');
    await ev(() => registerPlayer()); await wait(1200);
    assert.equal(await ev(() => appState.players.some(p => p.name === 'Visitor Vic')), true, 'the real walk-up form works');
    await ev(() => quickNavGo('teams')); await wait(1200);
    await shot('teams-and-captains');

    // ---- a captain keeps score: hole 1 with the real Submit Hole, then the rest, then the official team score
    const cap = await ev(() => appState.players.find(p => p.is_captain).id);
    await ev(() => MGCDemo.openTools()); await wait(200);
    await ev(id => { document.getElementById('mgc-demo-as').value = id; document.querySelector('#mgc-demo-sheet [data-d="as"]').click(); }, cap); await wait(1200);
    await ev(() => document.getElementById('mgc-demo-sheet').classList.remove('open'));
    await ev(() => quickNavGo('myteam')); await wait(1500);
    await ev(() => document.querySelector('.mgc-demo-fill [data-f="hole"]').click()); await wait(500);
    await ev(() => submitCurrentHole()); await wait(1200);
    const afterHole1 = await ev(() => { const s = loadTeamLiveScore(appState.myTeam); return Object.keys(s.scores).length; });
    assert.ok(afterHole1 >= 1, 'hole 1 saved by the real Submit Hole');
    await shot('captain-scorecard-hole-1');
    await ev(() => document.querySelector('.mgc-demo-fill [data-f="all"]').click()); await wait(900);
    const mine = await ev(() => getTeamMoneyTotals(appState.myTeam));
    assert.equal(mine.total, mine.front + mine.back);
    await ev(() => submitFinalLiveScore()); await wait(900);

    // ---- the other teams, then results + payouts from the real rules
    await tool('fill'); await tool('submit');
    const recap = await ev(() => { const r = getFinalRecapData(); return r && { teams: r.teams, pot: r.pot, players: r.players, paid: [...r.payoutData.payouts.values()].reduce((a, v) => a + v.grandTotal, 0) }; });
    assert.ok(recap);
    assert.deepEqual({ teams: recap.teams, pot: recap.pot, players: recap.players }, { teams: 3, pot: 240, players: 12 });
    assert.ok(Math.abs(recap.paid - 240) < 0.06);
    await ev(() => quickNavGo('money')); await wait(1500);
    await shot('money-game-payouts-round-11');

    // ---- finalize round 11 into DEMO history: every golfer now has 11 rounds
    await ev(() => finalizeRoundToLeague()); await wait(1500);
    const after = await ev(() => MGCDemo._db().tables.game_history);
    assert.equal(after.length, 132);
    const counts = {};
    after.forEach(r => { counts[r.player_name] = (counts[r.player_name] || 0) + 1; });
    golfers.forEach(n => assert.equal(counts[n], 11, n));
    await ev(() => quickNavGo('stats')); await wait(2000);
    await shot('leaderboard-after-round-11');

    // ---- the nightly roster reset runs against the demo database only
    const opsBefore = await ev(() => MGCDemo.ops.length);
    // (a past day that was already finalized, so the app goes straight to its roster DELETE)
    await ev(() => { localStorage.setItem('gmg_last_reset_date', '2026-01-01'); localStorage.setItem('gmg_round_finalized_2026-01-01', 'true'); });
    assert.equal(await ev(() => resetDailyGameIfNeeded()), true);
    const nightly = await ev(n => MGCDemo.ops.slice(n), opsBefore);
    assert.ok(nightly.includes('delete players'), 'nightly DELETE players went to the demo store: ' + nightly.join(', '));
    assert.ok(nightly.includes('delete live_team_scores'));
    await ev(() => loadAllData()); await wait(500);
    assert.equal(await ev(() => appState.players.length), 13, 'same rule as live: only rows registered before today are deleted (in memory here); 12 demo golfers + Visitor Vic');

    // ---- Reset demo: back to the seeded 10-round baseline
    await ev(() => MGCDemo.openTools()); await wait(300);
    await shot('demo-tools-sheet');
    await ev(() => document.querySelector('#mgc-demo-sheet [data-d="reset"]').click());
    await page.waitForNavigation({ waitUntil: 'networkidle2' }); await wait(1500);
    const reset = await ev(() => ({ players: appState.players.length, hist: MGCDemo._db().tables.game_history.map(r => [r.player_name, r.game_date, r.stroke_score, r.money_won].join('|')) }));
    assert.equal(reset.players, 12, 'baseline: round 11 ready with all 12');
    assert.equal(await ev(() => (getMyPlayer() || {}).name), 'Birdie Barb', 'after Reset demo the device plays as the default captain again');
    assert.equal(reset.hist.length, 120);
    assert.deepEqual(reset.hist.map(s => s.split('|').slice(0, 3).join('|')).sort(), hist.map(h => [h.n, h.d, h.s].join('|')).sort(), 'same baseline after reset');

    // ---- isolation in demo
    assert.deepEqual(dbRequests, [], 'demo tried to reach the league database');
    assert.deepEqual(outbound, [], 'demo tried to send a notification or call a function');
    assert.deepEqual(writesOut, [], 'demo sent a write request somewhere');
    assert.deepEqual(await ev(() => MGCDemo.blocked.filter(b => !/docs\.google/.test(String(b)))), []);
    assert.deepEqual(pageErrors, []);

    // ---- the live app WITHOUT ?demo=1 is untouched: demo stays off, the real client is used (its requests are aborted here)
    await page.goto(base + '/?demo=0', { waitUntil: 'domcontentloaded' }); await wait(2500);
    const live = await ev(() => ({ active: MGCDemo.active, bar: !!document.getElementById('mgc-demo-bar'), demoClient: !!(window.supabaseClient && window.supabaseClient.__mgcDemo), remote: window.MGC_SCHEDULER_REMOTE_WRITES, demoKeys: Object.keys(localStorage).filter(k => k.startsWith('mgc_demo::')).length }));
    assert.equal(live.active, false);
    assert.equal(live.bar, false);
    assert.equal(live.demoClient, false);
    assert.notEqual(live.remote, false);
    assert.ok(dbRequests.length > 0, 'the live page still talks to its real database as before (aborted by this test)');
    if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'isolation.json'), JSON.stringify({ base, demo: { dbRequests: 0, outbound: 0, writes: 0, netlifyPreviewToolbarRequestsAborted: netlifyToolbar, nightlyWritesInMemory: [...new Set(nightly.filter(o => !o.startsWith('select')))] },
      live: { demoActive: false, requestsAttemptedAndAborted: dbRequests.length, methods: [...new Set(dbRequests.map(r => r.split(' ')[0]))] } }, null, 2));
  } finally {
    await browser.close();
    if (server) server.close();
  }
});
