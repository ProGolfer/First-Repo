'use strict';
// End to end: the REAL app (netlify/index.html) in a phone-size headless browser with ?demo=1, walking a full game day
// through the demo tools and the app's own screens. Every request to the league database would be recorded and refused:
// the test fails if even one is attempted. Skips itself when no headless Chrome / puppeteer-core is available.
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

test('demo mode end to end: sign-ups, teams, captains, 18-hole scorecards, Best 3, payouts, history, reset; zero database requests', { skip: SKIP, timeout: 240000 }, async () => {
  const server = http.createServer((req, res) => {
    const f = path.join(NET, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+$/, 'index.html') || 'index.html');
    const file = fs.existsSync(f) && fs.statSync(f).isFile() ? f : path.join(NET, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const HOST = 'demo-e2e.example.test';
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--host-resolver-rules=MAP ' + HOST + ' 127.0.0.1'] });
  try {
    const page = await browser.newPage();
    const dbRequests = [], pageErrors = [];
    await page.setRequestInterception(true);
    page.on('request', r => {
      const u = r.url();
      if (/supabase\.(co|in|net)/.test(u) && !/jsdelivr/.test(u)) { dbRequests.push(r.method() + ' ' + u); return r.abort(); }
      if (/jsdelivr|open-meteo|fonts\.g/.test(u)) return r.abort();      // the demo must not need any outside service
      r.continue();
    });
    page.on('pageerror', e => pageErrors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.setViewport({ width: 412, height: 915, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const ev = (f, ...a) => page.evaluate(f, ...a);
    const tool = async d => { await ev(() => MGCDemo.openTools()); await wait(200); await ev(x => document.querySelector('#mgc-demo-sheet [data-d="' + x + '"]').click(), d); await wait(1200); await ev(() => document.getElementById('mgc-demo-sheet').classList.remove('open')); };

    // a real-app key already on this phone (must survive the demo untouched)
    await page.goto(`http://${HOST}:${port}/?demo=0`, { waitUntil: 'domcontentloaded' });
    await ev(() => localStorage.setItem('gmg_admin_device', 'REAL-DEVICE-KEY'));
    await page.goto(`http://${HOST}:${port}/?demo=1`, { waitUntil: 'networkidle2' });
    await wait(1200);
    assert.equal(await ev(() => MGCDemo.active), true);
    pageErrors.length = 0;                                                                          // (errors from the plain page above come from blocking the CDN, not from demo)
    assert.equal(await ev(() => localStorage.getItem('gmg_admin_device')), null);                   // the demo cannot even see it
    assert.match(await ev(() => document.getElementById('mgc-demo-bar').innerText), /DEMO/);
    assert.equal(await ev(() => !!document.getElementById('mgc-preview-banner')), false);

    // Run the Game opens without the password in demo; registration can be closed and opened
    await ev(() => quickNavGo('admin')); await wait(800);
    assert.equal(await ev(() => !document.getElementById('view-admin-dashboard').classList.contains('hidden')), true);
    await ev(() => MGCScheduler.setOverride('closed')); await wait(300);
    assert.equal(await ev(() => MGCScheduler.current().state), 'closed');
    await ev(() => MGCScheduler.setOverride('open')); await wait(300);
    assert.equal(await ev(() => MGCScheduler.current().state), 'open');

    await tool('signup');
    assert.equal(await ev(() => appState.players.filter(p => p.status === 'approved').length), 12);
    await ev(() => { showView('view-register'); document.getElementById('reg-name').value = 'Visitor Vic'; });
    await ev(() => registerPlayer()); await wait(800);
    assert.equal(await ev(() => appState.players.some(p => p.name === 'Visitor Vic')), true);       // the real walk-up form works
    await tool('teams');
    const t = await ev(() => ({ teams: getActiveTeams().length, captains: appState.players.filter(p => p.is_captain).length, unassigned: appState.players.filter(p => p.status === 'approved' && !p.team).length }));
    assert.equal(t.captains, t.teams);
    assert.equal(t.teams, 3);                                                                       // 13 golfers (12 + the walk-up) → still auto teams

    // a captain fills their own scorecard with the on-screen button and submits the official score
    const cap = await ev(() => appState.players.find(p => p.is_captain).id);
    await ev(() => MGCDemo.openTools()); await wait(200);
    await ev(id => { document.getElementById('mgc-demo-as').value = id; document.querySelector('#mgc-demo-sheet [data-d="as"]').click(); }, cap); await wait(1000);
    await ev(() => document.getElementById('mgc-demo-sheet').classList.remove('open'));
    await ev(() => quickNavGo('myteam')); await wait(1200);
    assert.equal(await ev(() => !!document.querySelector('.mgc-demo-fill [data-f="all"]')), true);
    await ev(() => document.querySelector('.mgc-demo-fill [data-f="all"]').click()); await wait(800);
    const mine = await ev(() => getTeamMoneyTotals(appState.myTeam));
    assert.equal(mine.total, mine.front + mine.back);
    assert.ok(mine.total > 40);
    await ev(() => submitFinalLiveScore()); await wait(800);

    await tool('fill'); await tool('submit');
    const recap = await ev(() => { const r = getFinalRecapData(); return r && { teams: r.teams, pot: r.pot, players: r.players, paid: [...r.payoutData.payouts.values()].reduce((a, v) => a + v.grandTotal, 0) }; });
    assert.ok(recap, 'recap should exist once every team submitted');
    assert.equal(recap.pot, recap.players * 20);
    assert.ok(Math.abs(recap.paid - recap.pot) < 0.6);                                              // payouts use the real rules and add up

    // real 18-hole totals for everyone: 72–105, group average 80–92 (small group, so a wider band than the 85–90 target)
    const gross = await ev(() => appState.players.filter(p => p.status === 'approved').map(p => getPlayerScorecardData(p.id)).filter(d => d && d.completed === 18).map(d => d.totalScore));
    assert.ok(gross.length >= 12);
    gross.forEach(g => assert.ok(g >= 72 && g <= 105, 'round ' + g));
    const avg = gross.reduce((a, b) => a + b, 0) / gross.length;
    assert.ok(avg >= 80 && avg <= 92, 'average ' + avg);

    // finalize posts to DEMO history only
    const before = await ev(() => MGCDemo._db().tables.game_history.length);
    await ev(() => finalizeRoundToLeague()); await wait(1200);
    assert.equal(await ev(() => MGCDemo._db().tables.game_history.length), before + (await ev(() => appState.players.filter(p => p.status === 'approved').length)));
    await ev(() => quickNavGo('stats')); await wait(1500);
    assert.match(await ev(() => document.body.innerText), /League Leaderboard/);

    const demoPageErrors = pageErrors.slice();
    // leave demo: the real app's own storage keys are exactly as they were before (demo lives behind a prefix)
    await page.goto(`http://${HOST}:${port}/?demo=0`, { waitUntil: 'domcontentloaded' });
    const after = await ev(() => { const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (!k.startsWith('mgc_demo::')) o[k] = localStorage.getItem(k); } return o; });
    assert.equal(await ev(() => MGCDemo.active), false);
    assert.equal(after.gmg_admin_device, 'REAL-DEVICE-KEY');
    assert.equal(after.gmg_player_id, undefined);
    assert.equal(Object.keys(after).some(k => /live_score|captain_access|last_reset/.test(k)), false);
    // reset gives a fresh demo
    await page.goto(`http://${HOST}:${port}/?demo=1`, { waitUntil: 'networkidle2' }); await wait(800);
    await ev(() => MGCDemo.reset()); await page.waitForNavigation({ waitUntil: 'networkidle2' }); await wait(1000);
    assert.equal(await ev(() => appState.players.length), 12);   // v3 baseline: round 11 ready with all 12 signed up

    assert.deepEqual(dbRequests, [], 'the demo tried to reach the league database: ' + dbRequests.join(', '));
    assert.deepEqual(demoPageErrors, []);
  } finally {
    await browser.close();
    server.close();
  }
});
