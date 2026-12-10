'use strict';
// MGC-19 end to end: the REAL app in Demo mode (?demo=1), phone size. Checks who sees the gold Admin Assistant button
// (owner + assigned co-admin yes; golfer and captain no), that its commands run only after Confirm through the app's own
// save paths, and that the regular assistant only points to it. Every league-database request is refused and fails the test.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

function findPuppeteer() {
  const tries = [process.env.PUPPETEER_CORE_PATH, path.join(__dirname, 'node_modules/puppeteer-core'), '/workspace/mgc-shots/tools/node_modules/puppeteer-core'].filter(Boolean);
  for (const p of tries) { try { return require(p); } catch (_) {} }
  return null;
}
const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => fs.existsSync(p));
const puppeteer = findPuppeteer();
const SKIP = !puppeteer || !CHROME ? 'needs puppeteer-core and a headless Chrome' : false;
const NET = path.join(__dirname, '../netlify');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

test('Admin Assistant in Demo: visibility per role, confirm-before-write, regular assistant redirects; zero database requests', { skip: SKIP, timeout: 240000 }, async () => {
  const server = http.createServer((req, res) => {
    const f = path.join(NET, decodeURIComponent(req.url.split('?')[0]));
    const file = fs.existsSync(f) && fs.statSync(f).isFile() ? f : path.join(NET, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const HOST = 'demo-admin-e2e.example.test';
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--host-resolver-rules=MAP ' + HOST + ' 127.0.0.1'] });
  try {
    const page = await browser.newPage();
    const db = [], errs = [];
    await page.setRequestInterception(true);
    page.on('request', r => { const u = r.url(); if (/supabase\.(co|in|net)/.test(u) && !/jsdelivr/.test(u)) { db.push(r.method() + ' ' + u); return r.abort(); } if (/jsdelivr|open-meteo|fonts\.g|onesignal/.test(u)) return r.abort(); r.continue(); });
    page.on('pageerror', e => errs.push(e.message));
    page.on('dialog', d => d.accept());
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const ev = (f, ...a) => page.evaluate(f, ...a);
    const tool = async d => { await ev(() => MGCDemo.openTools()); await wait(200); await ev(x => document.querySelector('#mgc-demo-sheet [data-d="' + x + '"]').click(), d); await wait(1200); await ev(() => document.getElementById('mgc-demo-sheet').classList.remove('open')); };
    const shown = id => ev(i => { const el = document.getElementById(i); return !!el && getComputedStyle(el).display !== 'none'; }, id);
    const viewAs = async k => { await ev(x => MGCAssistant.demoViewAs(x), k); await wait(900); await ev(() => MGCAssistant.refreshButtons()); };

    await page.goto(`http://${HOST}:${server.address().port}/?demo=1`, { waitUntil: 'networkidle2' });
    await wait(1200);
    await tool('signup'); await tool('teams');

    // owner: the demo now links this device to a captain by default, so switch to the owner with the demo "view as" chip
    await viewAs('owner');
    // owner (demo default): both buttons; gold admin panel opens
    await ev(() => MGCAssistant.refreshButtons());
    assert.equal(await shown('mgc-asst-fab'), true); assert.equal(await shown('mgc-admin-asst-fab'), true);
    assert.equal(await shown('rtg-admin-assistant-tile'), true); assert.equal(await shown('quick-nav-admin-assistant'), true);
    const fabColor = await ev(() => getComputedStyle(document.getElementById('mgc-admin-asst-fab')).backgroundImage + getComputedStyle(document.getElementById('mgc-admin-asst-fab')).backgroundColor);
    assert.match(fabColor, /245, 158, 11|217, 119, 6|251, 191, 36|180, 83, 9/, 'admin button is gold/amber: ' + fabColor);
    await ev(() => MGCAssistant.openAdmin()); await wait(300);
    assert.equal(await ev(() => document.getElementById('mgc-admin-asst').classList.contains('admin') && document.getElementById('mgc-admin-asst').classList.contains('open')), true);

    // regular assistant: admin command is not run, points to the Admin Assistant
    const pub = await ev(() => MGCAssistant.send('close registration now').then(r => ({ kind: r.kind, pending: MGCAssistant.assistant.pendingCount() })));
    assert.deepEqual(pub, { kind: 'redirect', pending: 0 });

    // Admin Assistant: game time change only after Confirm
    const before = await ev(() => MGCScheduler._mem.schedule.days.sat.start);
    const card = await ev(() => MGCAssistant.sendAdmin('set Saturday tee time to 8:15').then(r => r.kind));
    assert.equal(card, 'confirm');
    assert.equal(await ev(() => MGCScheduler._mem.schedule.days.sat.start), before, 'nothing saved before Confirm');
    await ev(() => [...document.querySelectorAll('#mgc-admin-asst .confirm .yes')].pop().click()); await wait(1500);
    assert.equal(await ev(() => MGCScheduler._mem.schedule.days.sat.start), '08:15');
    const auditTop = await ev(async () => (await MGCAssistant.adminEnv.backend.listActions(1)).rows[0]);
    assert.equal(auditTop.action, 'schedule_change'); assert.equal(auditTop.verified, true);

    // golfer and captain: no admin button, admin panel will not open
    for (const k of ['golfer', 'captain']) {
      await viewAs(k);
      assert.equal(await shown('mgc-admin-asst-fab'), false, k); assert.equal(await shown('mgc-asst-fab'), true, k);
      assert.equal(await shown('rtg-admin-assistant-tile'), false, k); assert.equal(await shown('quick-nav-admin-assistant'), false, k);
      assert.equal(await ev(() => document.getElementById('mgc-admin-asst').classList.contains('open')), false, k + ': panel closed when role is lost');
      await ev(() => MGCAssistant.openAdmin()); await wait(200);
      assert.equal(await ev(() => document.getElementById('mgc-admin-asst').classList.contains('open')), false, k);
      assert.equal(await ev(() => MGCAssistant.sendAdmin('close registration now').then(r => r.kind)), 'refused', k);
      assert.equal(await ev(() => MGCAssistant.send('close registration now').then(r => r.kind)), 'refused', k);
    }
    // co-admin: button back; cannot manage admins
    await viewAs('coadmin');
    assert.equal(await shown('mgc-admin-asst-fab'), true);
    assert.equal(await ev(() => MGCAssistant.role().isOwner), false);
    assert.equal(await ev(() => MGCAssistant.sendAdmin('make Tee Tina an admin').then(r => r.kind)), 'refused');
    assert.equal(await ev(() => MGCAssistant.sendAdmin('close registration now').then(r => r.kind)), 'confirm');
    await viewAs('owner');
    assert.equal(await shown('mgc-admin-asst-fab'), true);

    assert.deepEqual(db, [], 'no league-database requests');
    assert.deepEqual(errs, [], 'no page errors');
  } finally { await browser.close(); server.close(); }
});
