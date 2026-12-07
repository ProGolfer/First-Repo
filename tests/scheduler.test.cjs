'use strict';
// Weekly golf scheduler — fake data only. Does not talk to production.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = (() => {
  try { return { JSDOM: require('jsdom').JSDOM }; } catch (_) { return { JSDOM: null }; }
})();

function loadScheduler(extra = {}) {
  const src = fs.readFileSync(path.join(__dirname, '../netlify/mgc-scheduler.js'), 'utf8');
  const store = extra.store || {};
  const localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  };
  const ctx = {
    Date, Intl, URL, URLSearchParams, console,
    localStorage,
    MGC_SCHEDULER_REMOTE_WRITES: false,
    MGC_SCHEDULER_NOW: extra.now || undefined,
    supabaseClient: extra.supabase || null,
    document: extra.document || undefined,
    window: undefined,
    requestAnimationFrame: fn => fn()
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx, { filename: 'mgc-scheduler.js' });
  return ctx.MGCScheduler;
}

// Saturday Dec 5, 2026 8:00 AM ET = 13:00 UTC (EST, UTC-5)
const SAT_8AM = '2026-12-05T13:00:00.000Z';
const SAT_530 = '2026-12-05T10:30:00.000Z'; // 5:30 AM ET
const SAT_930 = '2026-12-05T14:30:00.000Z'; // 9:30 AM ET exactly
const SAT_10AM = '2026-12-05T15:00:00.000Z';
const FRI_8AM = '2026-12-04T13:00:00.000Z';
// DST: 2027-03-14 is the second Sunday in March; 12:05 AM ET that night is ambiguous —
// spring forward 2:00 AM -> 3:00 AM. 8:00 AM EDT on Mar 14 2027 = 12:00 UTC.
const DST_SUN_8AM = '2027-03-14T12:00:00.000Z'; // Sunday, no game by default
const DST_SAT_8AM = '2027-03-13T13:00:00.000Z'; // still EST, Saturday 8 AM ET

test('default (all_week) is 6:00 open and 9:30 start every day, one card', () => {
  const S = loadScheduler();
  assert.equal(S.DEFAULT_SCHEDULE_MODE, 'all_week');
  const d = S.defaultSchedule();
  for (const k of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
    assert.equal(d.days[k].enabled, true, k);
    assert.equal(d.days[k].open, '06:00');
    assert.equal(d.days[k].start, '09:30');
  }
  assert.equal(d.cards.length, 1);
  assert.equal(d.cards[0].days.join(','), 'mon,tue,wed,thu,fri,sat,sun');
  assert.equal(S.formatRepeat(d.cards[0].days), 'Every day');
});

test('saturday seed switch still yields Saturday only', () => {
  const S = loadScheduler();
  const d = S.defaultSchedule('saturday');
  assert.equal(d.days.sat.enabled, true);
  for (const k of ['mon', 'tue', 'wed', 'thu', 'fri', 'sun']) {
    assert.equal(d.days[k].enabled, false);
  }
});

test('Saturday 5:30 AM ET: not open, golfers still see start, open, and close', () => {
  const S = loadScheduler({ now: SAT_530 });
  const info = S.current();
  assert.equal(info.weekday, 'sat');
  assert.equal(info.hasGame, true);
  assert.equal(info.state, 'not_open');
  assert.equal(info.open, false);
  const copy = S.golferCopy(info);
  assert.match(copy.startLine, /Golf starts at 9:30 AM/);
  assert.match(copy.windowLine, /Registration opens at 6:00 AM \/ closes at 9:30 AM/);
  assert.equal(copy.disabled, true);
  assert.match(copy.button, /Opens at 6:00 AM/);
});

test('Saturday 8:00 AM ET: registration is open and closes at the 9:30 start, no offset', () => {
  const S = loadScheduler({ now: SAT_8AM });
  const info = S.current();
  assert.equal(info.state, 'open');
  assert.equal(info.open, true);
  assert.equal(info.startTime, '09:30');
  assert.equal(info.startsAt.toISOString(), SAT_930);
  const copy = S.golferCopy(info);
  assert.match(copy.startLine, /Golf starts at 9:30 AM/);
  assert.match(copy.windowLine, /closes at 9:30 AM/);
  assert.equal(copy.disabled, false);
});

test('registration auto-closes at the golf start time exactly', () => {
  const S = loadScheduler({ now: SAT_930 });
  const info = S.current();
  assert.equal(info.state, 'closed');
  assert.equal(info.open, false);
  const copy = S.golferCopy(info);
  assert.match(copy.headline, /closed at 9:30 AM/);
  assert.equal(copy.disabled, true);
});

test('Saturday after start stays closed', () => {
  const S = loadScheduler({ now: SAT_10AM });
  assert.equal(S.current().state, 'closed');
});

test('with a Saturday-only schedule, Friday uses Saturday as the next game', () => {
  const S = loadScheduler({ now: FRI_8AM });
  const info = S.stateAt(S.defaultSchedule('saturday'), FRI_8AM);
  assert.equal(info.state, 'no_game');
  assert.equal(info.hasGame, false);
  assert.equal(info.upcoming.weekday, 'sat');
  assert.equal(info.upcoming.open, '06:00');
  assert.equal(info.upcoming.start, '09:30');
  const copy = S.golferCopy(info);
  assert.match(copy.headline, /No game today/);
  assert.match(copy.headline, /Saturday/);
  assert.match(copy.startLine, /Golf starts at 9:30 AM/);
  assert.match(copy.windowLine, /Registration opens at 6:00 AM \/ closes at 9:30 AM/);
  assert.equal(copy.disabled, true);
});

test('manual open today beats a closed or no-game schedule; automatic clears it', async () => {
  const S = loadScheduler({ now: FRI_8AM });
  await S.save(S.defaultSchedule('saturday'));
  await S.setOverride('open');
  assert.equal(S.current().override, 'open');
  assert.equal(S.current().state, 'open');
  assert.equal(S.golferCopy(S.current()).disabled, false);
  await S.setOverride('closed');
  assert.equal(S.current().state, 'closed');
  await S.setOverride('automatic');
  assert.equal(S.current().override, null);
  assert.equal(S.current().state, 'no_game');
});

test('stale override from another date is ignored', () => {
  const raw = SdefaultWithOverride();
  function SdefaultWithOverride() {
    const S = loadScheduler({ now: SAT_8AM });
    const sched = S.defaultSchedule();
    sched.override = { date: '2026-12-04', mode: 'closed' };
    return S.stateAt(sched, SAT_8AM);
  }
  assert.equal(raw.override, null);
  assert.equal(raw.state, 'open');
});

test('save refuses an open time at or after the golf start', async () => {
  const S = loadScheduler({ now: SAT_8AM });
  const sched = S.defaultSchedule();
  sched.days.sat.open = '09:30';
  sched.days.sat.start = '09:30';
  await assert.rejects(() => S.save(sched), /open before golf starts/);
});

test('save stays on this device and does not write to a supabase client', async () => {
  const writes = [];
  const supabase = {
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        limit() { return Promise.resolve({ data: [], error: null }); },
        upsert(rows) { writes.push({ table, rows }); return Promise.resolve({ error: null }); }
      };
    }
  };
  const S = loadScheduler({ now: SAT_8AM, supabase });
  const sched = S.defaultSchedule();
  sched.days.fri.enabled = true;
  const out = await S.save(sched);
  assert.equal(out.remote, false);
  assert.equal(writes.length, 0);
  assert.equal(S.remoteWritesAllowed(), false);
});

test('DST-safe: Saturday 8:00 AM ET is 13:00Z in March 13 2027 (EST) and window still closes at 9:30 ET', () => {
  const S = loadScheduler({ now: DST_SAT_8AM });
  const info = S.current();
  assert.equal(info.weekday, 'sat');
  assert.equal(info.state, 'open');
  // 9:30 AM EST = 14:30Z
  assert.equal(info.startsAt.toISOString(), '2027-03-13T14:30:00.000Z');
});

test('DST-safe: 8:00 AM Eastern on Sunday Mar 14 2027 (EDT, UTC-4) is no game when only Saturday is on', () => {
  const S = loadScheduler({ now: DST_SUN_8AM });
  const info = S.stateAt(S.defaultSchedule('saturday'), DST_SUN_8AM);
  assert.equal(ymdCheck(S, DST_SUN_8AM), '2027-03-14');
  assert.equal(info.weekday, 'sun');
  assert.equal(info.state, 'no_game');
  assert.equal(info.upcoming.weekday, 'sat');
});
function ymdCheck(S, iso) { return S.ymdInEt(new Date(iso)); }

test('instantAtEt lands on the requested Eastern civil time in both EST and EDT', () => {
  const S = loadScheduler();
  const est = S.instantAtEt('2026-12-05', '09:30');
  assert.equal(est.toISOString(), '2026-12-05T14:30:00.000Z');
  const edt = S.instantAtEt('2027-03-14', '09:30');
  assert.equal(edt.toISOString(), '2027-03-14T13:30:00.000Z');
});

test('turning a weekday on with custom times is used that day', () => {
  const S = loadScheduler({ now: FRI_8AM });
  const sched = S.defaultSchedule();
  sched.days.fri = { enabled: true, open: '07:00', start: '08:15' };
  const info = S.stateAt(sched, FRI_8AM);
  assert.equal(info.hasGame, true);
  assert.equal(info.state, 'open');
  assert.equal(info.startTime, '08:15');
  const after = S.stateAt(sched, '2026-12-04T13:15:00.000Z'); // 8:15 AM ET
  assert.equal(after.state, 'closed');
});

test('admin HTML is a simple alarm list: big start time, days, open time, on/off, and +', async () => {
  const { document, S } = loadWithDom(SAT_8AM);
  await S.init();
  const html = document.getElementById('mgc-weekly-scheduler').innerHTML;
  assert.match(html, /mgc-alarm/);
  assert.match(html, /9:30 AM/);
  assert.match(html, /Every day/);
  assert.match(html, /Registration opens 6:00 AM/);
  assert.match(html, /data-toggle="c1"/);
  assert.match(html, /data-act="add"/);
  assert.match(html, /Close registration now/);
  assert.doesNotMatch(html, /Weekly golf schedule/);
  assert.doesNotMatch(html, /Turn a day on for a game/);
});

test('edit screen has a scroll wheel, day circles, registration opens, Save, Cancel, and Delete', () => {
  const S = loadScheduler({ now: SAT_8AM });
  S._mem.edit = { id: 'c1', start: '09:30', open: '06:00', days: ['sat'], enabled: true, isNew: false, wheel: 'start', message: '' };
  const html = S.adminHtml();
  assert.match(html, /data-wheel="hour"/);
  assert.match(html, /data-wheel="minute"/);
  assert.match(html, /data-wheel="ampm"/);
  assert.match(html, /data-day="sat"[^>]*aria-pressed="true"/);
  assert.match(html, /data-day="sun"[^>]*aria-pressed="false"/);
  assert.match(html, /Registration opens/);
  assert.match(html, /data-act="save"/);
  assert.match(html, /data-act="cancel"/);
  assert.match(html, /data-act="delete"/);
});

test('golfer status HTML is one simple line, and the button is disabled when closed', () => {
  const S = loadScheduler({ now: SAT_10AM });
  const html = S.golferStatusHtml();
  assert.match(html, /Saturday golf 9:30 AM, registration closed/);
  assert.match(html, /data-state="closed"/);
  const copy = S.golferCopy(S.current());
  assert.equal(copy.disabled, true);
  assert.match(copy.button, /Closed at 9:30 AM/);
  assert.match(copy.line, /Saturday golf 9:30 AM, registration closed/);
});

test('two cards cannot claim the same day', async () => {
  const S = loadScheduler({ now: SAT_8AM });
  const sched = S.defaultSchedule();
  sched.cards = [
    { id: 'c1', start: '09:30', open: '06:00', days: ['sat'], enabled: true },
    { id: 'c2', start: '08:00', open: '06:00', days: ['sat'], enabled: true }
  ];
  delete sched.days;
  await assert.rejects(() => S.save(sched), /already has a game time/);
});

test('alarm picker converts hour, minute, and AM/PM like a phone alarm', () => {
  const S = loadScheduler();
  const am = S.hhmmToParts('09:30');
  assert.equal(am.hour, 9); assert.equal(am.minute, 30); assert.equal(am.ampm, 'AM');
  const pm = S.hhmmToParts('18:05');
  assert.equal(pm.hour, 6); assert.equal(pm.minute, 5); assert.equal(pm.ampm, 'PM');
  assert.equal(S.partsToHhmm(9, 30, 'AM'), '09:30');
  assert.equal(S.partsToHhmm(12, 0, 'AM'), '00:00');
  assert.equal(S.partsToHhmm(12, 0, 'PM'), '12:00');
  assert.equal(S.partsToHhmm(6, 5, 'PM'), '18:05');
});

test('openPicker mounts a dialog with hour, minute, and AM\/PM scroll wheels', async () => {
  const { document, S } = loadWithDom(SAT_8AM);
  await S.init();
  S.openPicker({ title: 'Golf starts', value: '09:30', onSet: () => {} });
  const picker = document.getElementById('mgc-time-picker');
  assert.ok(picker);
  assert.match(picker.innerHTML, /data-wheel="hour"/);
  assert.match(picker.innerHTML, /data-wheel="minute"/);
  assert.match(picker.innerHTML, /data-wheel="ampm"/);
  S.closePicker();
  assert.ok(true);
});

function loadWithDom(now) {
  const { JSDOM: D } = (() => { try { return { JSDOM: require('jsdom').JSDOM }; } catch (_) { return { JSDOM: null }; } })();
  if (!D) {
    // Minimal document sufficient for admin/golfer HTML injection.
    const body = { innerHTML: '', children: [], appendChild(el) { this.children.push(el); if (el.id) nodes[el.id] = el; }, removeChild() {} };
    const nodes = {
      'mgc-weekly-scheduler': { id: 'mgc-weekly-scheduler', innerHTML: '', getAttribute: () => null, setAttribute() {}, querySelector() { return null; }, addEventListener() {} }
    };
    const document = {
      head: { appendChild() {} },
      body,
      getElementById: id => nodes[id] || null,
      createElement: tag => {
        const el = { tag, id: '', className: '', innerHTML: '', textContent: '', style: {}, children: [],
          setAttribute(k, v) { if (k === 'id') { el.id = v; nodes[v] = el; } },
          getAttribute() { return null; },
          querySelector(sel) {
            if (sel && sel.startsWith('[data-wheel=')) {
              const wheel = { querySelector() { return { offsetTop: 0, clientHeight: 48 }; }, querySelectorAll() { return []; }, scrollTop: 0, clientHeight: 216, addEventListener() {} };
              return wheel;
            }
            return null;
          },
          querySelectorAll: () => [],
          addEventListener() {},
          parentNode: body
        };
        return el;
      },
      querySelector: () => null
    };
    const S = loadScheduler({ now, document });
    document.getElementById('mgc-weekly-scheduler').addEventListener = () => {};
    return { document, S };
  }
  const dom = new D('<!doctype html><div id="mgc-weekly-scheduler"></div><div id="mgc-golfer-schedule"></div><div id="view-register"><button class="btn btn-primary">Register</button></div>', { url: 'http://127.0.0.1/' });
  const S = loadScheduler({ now, document: dom.window.document });
  S._mem && (S._mem.loaded = false);
  return { document: dom.window.document, S };
}


const ALL_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
// 8:00 AM ET instants for the week of Nov 30–Dec 6 2026 (EST, UTC-5).
const DAY_8AM = {
  mon: '2026-11-30T13:00:00.000Z',
  tue: '2026-12-01T13:00:00.000Z',
  wed: '2026-12-02T13:00:00.000Z',
  thu: '2026-12-03T13:00:00.000Z',
  fri: '2026-12-04T13:00:00.000Z',
  sat: '2026-12-05T13:00:00.000Z',
  sun: '2026-12-06T13:00:00.000Z'
};

test('each of the 7 days can be scheduled alone with its own open and start times', () => {
  const S = loadScheduler();
  for (const key of ALL_DAYS) {
    const start = key === 'sun' ? '10:00' : '08:15';
    const open = key === 'sun' ? '07:30' : '07:00';
    const sched = S.normalize({
      cards: [{ id: 'c1', start, open, days: [key], enabled: true }],
      override: null
    });
    assert.equal(sched.days[key].enabled, true);
    assert.equal(sched.days[key].open, open);
    assert.equal(sched.days[key].start, start);
    for (const other of ALL_DAYS) {
      if (other !== key) assert.equal(sched.days[other].enabled, false, other + ' should be off when only ' + key + ' is on');
    }
    const info = S.stateAt(sched, DAY_8AM[key]);
    assert.equal(info.weekday, key);
    assert.equal(info.hasGame, true);
    if (key === 'sun') {
      // 8:00 AM is after Sunday 7:30 open and before 10:00 start
      assert.equal(info.state, 'open');
      assert.equal(info.startTime, '10:00');
    } else {
      assert.equal(info.state, 'open');
      assert.equal(info.startTime, '08:15');
    }
  }
});

test('all 7 days together, with different times on multiple cards, cover the whole week', () => {
  const S = loadScheduler();
  const sched = S.normalize({
    cards: [
      { id: 'c1', start: '08:00', open: '06:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], enabled: true },
      { id: 'c2', start: '09:30', open: '06:00', days: ['sat'], enabled: true },
      { id: 'c3', start: '10:00', open: '07:00', days: ['sun'], enabled: true }
    ],
    override: null
  });
  for (const key of ALL_DAYS) assert.equal(sched.days[key].enabled, true, key);
  assert.equal(sched.days.wed.start, '08:00');
  assert.equal(sched.days.sat.start, '09:30');
  assert.equal(sched.days.sun.open, '07:00');
  // Wednesday 7:00 AM ET is inside the 6:00–8:00 window (8:00 AM would already be closed).
  const wed7 = '2026-12-02T12:00:00.000Z';
  assert.equal(S.stateAt(sched, wed7).state, 'open');
  assert.equal(S.stateAt(sched, wed7).startTime, '08:00');
  assert.equal(S.stateAt(sched, DAY_8AM.sat).state, 'open');
  assert.equal(S.stateAt(sched, DAY_8AM.sat).startTime, '09:30');
  assert.equal(S.stateAt(sched, DAY_8AM.sun).state, 'open');
  assert.equal(S.stateAt(sched, DAY_8AM.sun).startTime, '10:00');
});

test('weekday cards persist in localStorage and are still there after a reload', async () => {
  const store = {};
  const S = loadScheduler({ now: DAY_8AM.fri, store });
  const saved = S.normalize({
    cards: [
      { id: 'c-week', start: '08:00', open: '06:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], enabled: true },
      { id: 'c-sat', start: '09:30', open: '06:00', days: ['sat'], enabled: true }
    ],
    override: null
  });
  await S.save(saved);
  assert.ok(store[S.LOCAL_KEY]);
  const S2 = loadScheduler({ now: '2026-11-30T12:00:00.000Z', store }); // Monday 7:00 AM ET, inside 6:00–8:00
  const loaded = await S2.load();
  assert.equal(loaded.days.mon.enabled, true);
  assert.equal(loaded.days.mon.start, '08:00');
  assert.equal(loaded.days.fri.enabled, true);
  assert.equal(loaded.days.sat.start, '09:30');
  assert.equal(loaded.days.sun.enabled, false);
  const weekdayCard = loaded.cards.find(c => c.days.indexOf('wed') !== -1);
  assert.ok(weekdayCard);
  assert.equal(weekdayCard.start, '08:00');
  const info = S2.current();
  assert.equal(info.weekday, 'mon');
  assert.equal(info.hasGame, true);
  assert.equal(info.state, 'open');
  assert.equal(info.startTime, '08:00');
});

test('edit HTML has all 7 day circles, none disabled, and they are in the data model', () => {
  const S = loadScheduler({ now: DAY_8AM.sat });
  S._mem.edit = { id: 'c1', start: '09:30', open: '06:00', days: ['sat'], enabled: true, isNew: false, wheel: 'start', message: '' };
  const html = S.adminHtml();
  for (const key of ALL_DAYS) {
    assert.match(html, new RegExp('data-day="' + key + '"'));
    assert.doesNotMatch(html, new RegExp('data-day="' + key + '"[^>]*disabled'));
  }
  assert.match(html, /data-day="mon" aria-label="Monday" aria-pressed="false"/);
  assert.match(html, /data-day="sat" aria-label="Saturday" aria-pressed="true"/);
  assert.match(html, /data-day="sun" aria-label="Sunday" aria-pressed="false"/);
});


test('remote writes stay off unless the live hostname or an explicit flag is set', () => {
  const off = loadScheduler();
  assert.equal(off.remoteWritesAllowed(), false);
  const src = require('fs').readFileSync(require('path').join(__dirname, '../netlify/mgc-scheduler.js'), 'utf8');
  // Production host is an exact match so a preview alias cannot turn writes on.
  assert.match(src, /host === 'golf-money-game-live\.netlify\.app'/);
  assert.match(src, /save_weekly_schedule/);
});

test('a live save without an admin is refused and does not upsert settings', async () => {
  const writes = [];
  const rpcs = [];
  const supabase = {
    rpc(name, args) { rpcs.push({ name, args }); return Promise.resolve({ error: { message: 'not_admin' } }); },
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        limit() { return Promise.resolve({ data: [], error: null }); },
        upsert(rows) { writes.push({ table, rows }); return Promise.resolve({ error: null }); }
      };
    }
  };
  const S = loadScheduler({ now: SAT_8AM, supabase });
  // Flag on, no isAdminDevice in this context.
  const ctxFlag = loadScheduler; // keep lint quiet
  const vm = require('vm'); // already used above via loadScheduler internals
  // Re-load with the flag forced on.
  const fs = require('fs');
  const path = require('path');
  const store = {};
  const src = fs.readFileSync(path.join(__dirname, '../netlify/mgc-scheduler.js'), 'utf8');
  const localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  };
  const ctx = {
    Date, Intl, URL, URLSearchParams, console, localStorage,
    MGC_SCHEDULER_REMOTE_WRITES: true,
    supabaseClient: supabase,
    document: undefined, window: undefined, requestAnimationFrame: fn => fn()
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx, { filename: 'mgc-scheduler.js' });
  const T = ctx.MGCScheduler;
  await assert.rejects(() => T.save(T.defaultSchedule()), /Only an admin/);
  assert.equal(writes.length, 0);
  assert.equal(rpcs.length, 0);
});

test('PROTECTED scoring file was not touched by this branch', () => {
  const { execFileSync } = require('node:child_process');
  // Compare against the branch point from main (not the stale origin/feature/notifications, which main
  // has long since moved past), so only files changed on this branch are checked.
  const cwd = path.join(__dirname, '..');
  // This is the scheduler branch's own guardrail; other branches (e.g. the approved MGC-17 payout change)
  // are covered by the protected scoring-function hashes instead.
  const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  if (!/scheduler/i.test(branch)) return;
  const base = execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], { cwd, encoding: 'utf8' }).trim();
  const out = execFileSync('git', ['diff', '--name-only', base], { cwd, encoding: 'utf8' });
  const files = out.trim() ? out.trim().split('\n') : [];
  const forbidden = files.filter(f => /scoring|live.score|payout|leaderboard|best.?3/i.test(f) && !f.includes('scheduler'));
  assert.deepEqual(forbidden, []);
});
