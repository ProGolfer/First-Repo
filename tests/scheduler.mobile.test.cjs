'use strict';
// Headless Android-Chrome run: 390px, touch emulation, tap every day circle,
// save a weekday card, reload, confirm it is still there. Fake data only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const NETLIFY = path.join(__dirname, '../netlify');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function chromeBin() {
  const candidates = [
    process.env.CHROME_PATH,
    '/opt/google/chrome/chrome',
    'google-chrome',
    'chromium-browser',
    'chromium'
  ].filter(Boolean);
  for (const c of candidates) {
    if (c.includes('/') && fs.existsSync(c)) return c;
    // bare name — let spawn search PATH later
    if (!c.includes('/')) return c;
  }
  return null;
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath === '/' ? '/scheduler-demo.html' : urlPath;
      const file = path.normalize(path.join(NETLIFY, rel));
      if (!file.startsWith(NETLIFY)) { res.writeHead(403); res.end(); return; }
      fs.readFile(file, (err, buf) => {
        if (err) { res.writeHead(404); res.end('not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
        res.end(buf);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port, url: 'http://127.0.0.1:' + port });
    });
    server.on('error', reject);
  });
}

function cdpClient(ws) {
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  return function send(method, params = {}) {
    const mid = ++id;
    ws.send(JSON.stringify({ id: mid, method, params }));
    return new Promise((resolve, reject) => {
      pending.set(mid, { resolve, reject });
      setTimeout(() => {
        if (pending.has(mid)) {
          pending.delete(mid);
          reject(new Error('CDP timeout: ' + method));
        }
      }, 20000);
    });
  };
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

test('headless Android Chrome: every day circle toggles, a weekday card saves and survives reload', async (t) => {
  const bin = chromeBin();
  if (!bin) {
    assert.fail('Google Chrome is required for the 390px Android touch run');
  }
  const { server, url } = await startStaticServer();
  const profile = fs.mkdtempSync('/tmp/mgc-mobile-chrome-');
  const debugPort = 9200 + Math.floor(Math.random() * 700);
  const child = spawn(bin, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    '--remote-debugging-port=' + debugPort,
    '--user-data-dir=' + profile,
    '--hide-scrollbars', '--force-device-scale-factor=1',
    '--window-size=390,844',
    '--user-agent=Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    try { child.kill('SIGTERM'); } catch (_) {}
    try { server.close(); } catch (_) {}
  });
  // Wait until DevTools is up
  let version;
  for (let i = 0; i < 40; i++) {
    try {
      version = await (await fetch('http://127.0.0.1:' + debugPort + '/json/version')).json();
      break;
    } catch (_) { await sleep(150); }
  }
  assert.ok(version && version.webSocketDebuggerUrl, 'Chrome DevTools did not start');
  const bws = new WebSocket(version.webSocketDebuggerUrl);
  await once(bws, 'open');
  const bsend = cdpClient(bws);
  const { targetId } = await bsend('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await bsend('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params = {}) => bsend(method, Object.assign({}, params, {}), sessionId);
  // Flattened sessions need sessionId on the message; wrap:
  const sendS = (method, params = {}) => {
    return new Promise((resolve, reject) => {
      // Use the same id namespace as bsend by going through a session-aware send
      const raw = bsend;
      // Re-implement with sessionId field
      resolveS(method, params).then(resolve, reject);
    });
  };
  let id = 1000;
  const pending = new Map();
  const origHandler = bws.onmessage;
  bws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  function sessionSend(method, params = {}) {
    const mid = ++id;
    bws.send(JSON.stringify({ id: mid, method, params, sessionId }));
    return new Promise((resolve, reject) => {
      pending.set(mid, { resolve, reject });
      setTimeout(() => {
        if (pending.has(mid)) { pending.delete(mid); reject(new Error('CDP timeout: ' + method)); }
      }, 20000);
    });
  }
  async function ev(expression) {
    const r = await sessionSend('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || JSON.stringify(r.exceptionDetails));
    }
    return r.result.value;
  }

  await sessionSend('Page.enable');
  await sessionSend('Runtime.enable');
  await sessionSend('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 1, mobile: true
  });
  await sessionSend('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await sessionSend('Page.navigate', { url: url + '/scheduler-demo.html' });
  await sleep(1200);

  const ready = await ev(`!!window.MGCScheduler && !!document.querySelector('[data-edit]')`);
  assert.equal(ready, true, 'demo failed to load');

  // Open the default Saturday card, then touch-tap every day circle.
  const cardBox = await ev(`(function(){ const r = document.querySelector('[data-edit]').getBoundingClientRect(); return {x: r.left+r.width/2, y: r.top+r.height/2}; })()`);
  async function tap(x, y) {
    await sessionSend('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: Math.round(x), y: Math.round(y), id: 0, radiusX: 11, radiusY: 11 }]
    });
    await sleep(40);
    await sessionSend('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(120);
  }
  await tap(cardBox.x, cardBox.y);
  await sleep(200);
  assert.equal(await ev(`!!document.querySelector('.mgc-circles')`), true, 'edit screen did not open');

  const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const toggleResults = {};
  for (const day of days) {
    const before = await ev(`document.querySelector('.mgc-circle[data-day="${day}"]').getAttribute('aria-pressed')`);
    const box = await ev(`(function(){ const r = document.querySelector('.mgc-circle[data-day="${day}"]').getBoundingClientRect(); return {x: r.left+r.width/2, y: r.top+r.height/2, w:r.width, h:r.height}; })()`);
    assert.ok(box.w >= 44 && box.h >= 44, day + ' tap target is too small: ' + box.w + 'x' + box.h);
    await tap(box.x, box.y);
    const after = await ev(`document.querySelector('.mgc-circle[data-day="${day}"]').getAttribute('aria-pressed')`);
    toggleResults[day] = { before, after, box };
    assert.notEqual(after, before, day + ' circle did not toggle on touch (stayed ' + before + ')');
  }

  // Leave only Wednesday on, then Save — that's a weekday card.
  for (const day of days) {
    const pressed = await ev(`document.querySelector('.mgc-circle[data-day="${day}"]').getAttribute('aria-pressed')`);
    const want = day === 'wed' ? 'true' : 'false';
    if (pressed !== want) {
      const box = await ev(`(function(){ const r = document.querySelector('.mgc-circle[data-day="${day}"]').getBoundingClientRect(); return {x: r.left+r.width/2, y: r.top+r.height/2}; })()`);
      await tap(box.x, box.y);
    }
  }
  const beforeSave = await ev(`MGCScheduler._mem.edit && MGCScheduler._mem.edit.days.slice()`);
  assert.deepEqual(beforeSave, ['wed']);
  const saveBox = await ev(`(function(){ const r = document.querySelector('[data-act="save"]').getBoundingClientRect(); return {x: r.left+r.width/2, y: r.top+r.height/2}; })()`);
  await tap(saveBox.x, saveBox.y);
  await sleep(300);
  const savedList = await ev(`document.querySelector('#mgc-weekly-scheduler').innerText`);
  assert.match(savedList, /Wednesday/);
  assert.doesNotMatch(savedList, /Saturday/);
  const stored = await ev(`JSON.parse(localStorage.getItem('mgc_weekly_schedule_v1'))`);
  assert.ok(stored && stored.cards && stored.cards[0]);
  assert.deepEqual(stored.cards[0].days, ['wed']);
  assert.equal(stored.days.wed.enabled, true);
  for (const k of ['mon', 'tue', 'thu', 'fri', 'sat', 'sun']) {
    assert.equal(stored.days[k].enabled, false, k);
  }

  // Reload and confirm the Wednesday card is still there.
  await sessionSend('Page.navigate', { url: url + '/scheduler-demo.html' });
  await sleep(1200);
  const after = await ev(`({
    list: document.querySelector('#mgc-weekly-scheduler').innerText,
    cards: MGCScheduler._mem.schedule.cards,
    enabled: Object.fromEntries(Object.entries(MGCScheduler._mem.schedule.days).map(([k,v]) => [k, v.enabled])),
    stored: JSON.parse(localStorage.getItem('mgc_weekly_schedule_v1'))
  })`);
  assert.match(after.list, /Wednesday/);
  assert.match(after.list, /9:30 AM/);
  assert.doesNotMatch(after.list, /Saturday/);
  assert.deepEqual(after.cards[0].days, ['wed']);
  assert.equal(after.enabled.wed, true);
  assert.equal(after.enabled.sat, false);
  assert.deepEqual(after.stored.cards[0].days, ['wed']);

  try { bws.close(); } catch (_) {}
});
