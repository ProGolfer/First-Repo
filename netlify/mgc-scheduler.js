/* Money Game Central — weekly golf scheduler.
 *
 * Admin sets, for each weekday, whether there is a game, the registration
 * open time, and the golf start time (which is also when registration
 * auto-closes). Times are America/New_York and DST-safe.
 *
 * Built-in default (DEFAULT_SCHEDULE_MODE): all seven days, registration
 * 6:00 AM, golf start / close 9:30 AM ET (one card, every day on). Flip the
 * mode to 'saturday' for the earlier Saturday-only seed. An admin can edit
 * any day after that.
 *
 * Storage: settings row key=weekly_schedule, JSON in the existing `value`
 * text column (the current production app only reads key=app, so it ignores
 * this row). Remote writes are ON only on the live production hostname
 * (golf-money-game-live.netlify.app) or when MGC_SCHEDULER_REMOTE_WRITES is
 * explicitly true. Preview aliases and the demo page never write. Live saves
 * go through the admin-only save_weekly_schedule RPC.
 *
 * Porting onto feature/l1-lockdown later will need an admin RPC to save
 * this settings row, because L1 revokes direct settings writes.
 */
(function (root) {
  'use strict';

  const TZ = 'America/New_York';
  const SETTINGS_KEY = 'weekly_schedule';
  const LOCAL_KEY = 'mgc_weekly_schedule_v1';
  const DAYS = [
    { key: 'mon', label: 'Mon' },
    { key: 'tue', label: 'Tue' },
    { key: 'wed', label: 'Wed' },
    { key: 'thu', label: 'Thu' },
    { key: 'fri', label: 'Fri' },
    { key: 'sat', label: 'Sat' },
    { key: 'sun', label: 'Sun' }
  ];
  const SHORT_TO_KEY = { Sun: 'sun', Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat' };
  const KEY_TO_LABEL = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };

  function defaultDay(enabled) {
    return { enabled: !!enabled, open: '06:00', start: '09:30' };
  }
  const CIRCLE_DAYS = [
    { key: 'sun', ch: 'S' }, { key: 'mon', ch: 'M' }, { key: 'tue', ch: 'T' },
    { key: 'wed', ch: 'W' }, { key: 'thu', ch: 'T' }, { key: 'fri', ch: 'F' }, { key: 'sat', ch: 'S' }
  ];
  const DAY_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

  // Seed switch for the built-in default when no schedule has been saved.
  // 'all_week'  — every day 06:00–09:30 (recommended for production).
  // 'saturday'  — Saturday only 06:00–09:30 (the earlier default).
  const DEFAULT_SCHEDULE_MODE = 'all_week';

  function defaultCard(mode) {
    const m = mode || DEFAULT_SCHEDULE_MODE;
    const days = (m === 'saturday') ? ['sat'] : DAY_ORDER.slice();
    return { id: 'c1', start: '09:30', open: '06:00', days: days, enabled: true };
  }
  function defaultSchedule(mode) {
    const m = mode || DEFAULT_SCHEDULE_MODE;
    const days = {};
    DAYS.forEach(d => { days[d.key] = defaultDay(m !== 'saturday' || d.key === 'sat'); });
    return { version: 1, days, cards: [defaultCard(m)], override: null };
  }

  function normalizeCard(raw, fallbackId) {
    const days = [];
    const srcDays = Array.isArray(raw && raw.days) ? raw.days : [];
    DAY_ORDER.forEach(k => { if (srcDays.indexOf(k) !== -1) days.push(k); });
    const open = validHhmm(raw && raw.open) ? raw.open : '06:00';
    const start = validHhmm(raw && raw.start) ? raw.start : '09:30';
    return {
      id: String((raw && raw.id) || fallbackId || ('c' + Math.random().toString(36).slice(2, 8))),
      start, open, days,
      enabled: raw && raw.enabled === false ? false : true
    };
  }
  function daysFromCards(cards) {
    const days = {};
    DAYS.forEach(d => { days[d.key] = defaultDay(false); });
    (cards || []).forEach(card => {
      (card.days || []).forEach(k => {
        if (!days[k]) return;
        days[k] = { enabled: !!card.enabled, open: card.open, start: card.start };
      });
    });
    return days;
  }
  function cardsFromDays(days) {
    const groups = {};
    const order = [];
    DAYS.forEach(({ key }) => {
      const d = days && days[key];
      if (!d || !d.enabled) return;
      const gk = d.open + '|' + d.start;
      if (!groups[gk]) { groups[gk] = { open: d.open, start: d.start, days: [] }; order.push(gk); }
      groups[gk].days.push(key);
    });
    if (!order.length) return [defaultCard()];
    return order.map((gk, i) => ({ id: 'c' + (i + 1), start: groups[gk].start, open: groups[gk].open, days: groups[gk].days, enabled: true }));
  }
  function claimedDays(cards, exceptId) {
    const used = {};
    (cards || []).forEach(c => {
      if (exceptId && c.id === exceptId) return;
      (c.days || []).forEach(k => { used[k] = c; });
    });
    return used;
  }
  function formatRepeat(dayKeys) {
    const keys = DAY_ORDER.filter(k => (dayKeys || []).indexOf(k) !== -1);
    if (!keys.length) return 'No days';
    if (keys.length === 7) return 'Every day';
    if (keys.length === 1) return KEY_TO_LABEL[keys[0]];
    const short = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
    return keys.map(k => short[k]).join(', ');
  }
  function timeRange(open, start) {
    const o = time12(open), s = time12(start);
    if (!o || !s) return '';
    const oAm = o.slice(-2), sAm = s.slice(-2);
    if (oAm === sAm) return o.slice(0, -3) + '-' + s;
    return o + '-' + s;
  }
  function golferLine(info) {
    const day = (info.hasGame ? info.dayLabel : (info.upcoming && info.upcoming.label)) || '';
    const start = info.hasGame || info.override ? info.startTime : (info.upcoming && info.upcoming.start);
    const openT = info.hasGame || info.override ? info.openTime : (info.upcoming && info.upcoming.open);
    if (!start || !openT || !day) return info.state === 'open' ? 'Registration is open.' : 'No game is scheduled.';
    const start12 = time12(start);
    const open12 = time12(openT);
    const range = timeRange(openT, start);
    if (info.state === 'not_open' || (info.state === 'no_game' && info.upcoming)) {
      if (info.state === 'not_open') return 'Registration opens ' + day + ' ' + open12;
      if (info.now && info.upcoming && info.now.getTime() < info.upcoming.opensAt.getTime()) {
        return 'Registration opens ' + day + ' ' + open12;
      }
    }
    if (info.state === 'open' || (info.hasGame && info.state !== 'closed')) {
      return day + ' golf ' + start12 + ', registration open ' + range;
    }
    if (info.state === 'closed' && info.hasGame) {
      return day + ' golf ' + start12 + ', registration closed';
    }
    if (info.state === 'closed' && info.override === 'closed') {
      return day ? (day + ' golf ' + start12 + ', registration closed') : 'Registration is closed today.';
    }
    if (info.upcoming) return day + ' golf ' + start12 + ', registration ' + range;
    return 'No game is scheduled.';
  }

  function validHhmm(v) {
    return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  }
  function minutesOf(hhmm) {
    const [h, m] = String(hhmm).split(':').map(Number);
    return h * 60 + m;
  }
  function time12(hhmm) {
    if (!validHhmm(hhmm)) return hhmm || '';
    const [h, m] = hhmm.split(':');
    const n = parseInt(h, 10);
    return (n % 12 || 12) + ':' + m + ' ' + (n >= 12 ? 'PM' : 'AM');
  }

  function normalize(raw) {
    const base = defaultSchedule();
    if (!raw || typeof raw !== 'object') return base;
    const hasDays = !!(raw.days || raw.mon || raw.sat);
    const hasCards = Array.isArray(raw.cards) && raw.cards.length;
    if (hasDays) {
      DAYS.forEach(({ key }) => {
        const src = (raw.days && raw.days[key]) || raw[key] || {};
        const open = validHhmm(src.open) ? src.open : '06:00';
        const start = validHhmm(src.start) ? src.start : (validHhmm(src.close) ? src.close : '09:30');
        base.days[key] = { enabled: !!src.enabled, open, start };
      });
    }
    if (hasCards) {
      base.cards = raw.cards.map((c, i) => normalizeCard(c, 'c' + (i + 1)));
      if (!hasDays) base.days = daysFromCards(base.cards);
    } else {
      base.cards = cardsFromDays(base.days);
    }
    const o = raw.override;
    if (o && /^\d{4}-\d{2}-\d{2}$/.test(o.date) && (o.mode === 'open' || o.mode === 'closed')) {
      base.override = { date: o.date, mode: o.mode };
    } else {
      base.override = null;
    }
    return base;
  }

  function partsInTz(date, timeZone) {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    const m = {};
    for (const p of f.formatToParts(date)) if (p.type !== 'literal') m[p.type] = p.value;
    if (m.hour === '24') m.hour = '00';
    return m;
  }
  function ymdInEt(date) {
    const p = partsInTz(date, TZ);
    return p.year + '-' + p.month + '-' + p.day;
  }
  function weekdayKey(date) {
    return SHORT_TO_KEY[partsInTz(date, TZ).weekday] || 'sun';
  }
  function addDaysYmd(ymd, days) {
    const [Y, M, D] = ymd.split('-').map(Number);
    const dt = new Date(Date.UTC(Y, M - 1, D + days));
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return dt.getUTCFullYear() + '-' + mm + '-' + dd;
  }
  function weekdayKeyOfYmd(ymd) {
    // noon UTC is always the same calendar date in ET for these civil dates
    const [Y, M, D] = ymd.split('-').map(Number);
    return weekdayKey(new Date(Date.UTC(Y, M - 1, D, 16, 0, 0)));
  }
  function instantAtEt(ymd, hhmm) {
    const [Y, M, D] = ymd.split('-').map(Number);
    const [h, min] = hhmm.split(':').map(Number);
    let t = Date.UTC(Y, M - 1, D, h, min, 0);
    for (let i = 0; i < 4; i++) {
      const p = partsInTz(new Date(t), TZ);
      const got = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +(p.second || 0));
      const want = Date.UTC(Y, M - 1, D, h, min, 0);
      const diff = want - got;
      if (diff === 0) break;
      t += diff;
    }
    return new Date(t);
  }

  function nextGame(schedule, fromDate) {
    const startYmd = ymdInEt(fromDate);
    for (let i = 0; i < 8; i++) {
      const ymd = addDaysYmd(startYmd, i);
      const key = weekdayKeyOfYmd(ymd);
      const day = schedule.days[key];
      if (!day || !day.enabled) continue;
      const startsAt = instantAtEt(ymd, day.start);
      if (i === 0 && fromDate.getTime() >= startsAt.getTime()) continue;
      return {
        ymd, weekday: key, label: KEY_TO_LABEL[key],
        open: day.open, start: day.start,
        opensAt: instantAtEt(ymd, day.open), startsAt
      };
    }
    return null;
  }

  function stateAt(schedule, now) {
    now = now instanceof Date ? now : new Date(now || Date.now());
    const sched = normalize(schedule);
    const ymd = ymdInEt(now);
    const key = weekdayKey(now);
    const day = sched.days[key] || defaultDay(false);
    const hasGame = !!day.enabled;
    const opensAt = instantAtEt(ymd, day.open);
    const startsAt = instantAtEt(ymd, day.start);
    let automatic = 'no_game';
    if (hasGame) {
      if (now.getTime() < opensAt.getTime()) automatic = 'not_open';
      else if (now.getTime() < startsAt.getTime()) automatic = 'open';
      else automatic = 'closed';
    }
    let override = null;
    if (sched.override && sched.override.date === ymd) override = sched.override.mode;
    let state = automatic;
    if (override === 'open') state = 'open';
    if (override === 'closed') state = 'closed';
    const upcoming = nextGame(sched, now);
    return {
      now, ymd, weekday: key, dayLabel: KEY_TO_LABEL[key],
      hasGame, openTime: day.open, startTime: day.start, opensAt, startsAt,
      automatic, override, state,
      upcoming,
      // Compatible with the existing getRegistrationWindowState() shape:
      open: state === 'open',
      openDate: opensAt,
      cutoffDate: startsAt,
      cutoffTime: day.start
    };
  }

  function golferCopy(info) {
    const start = info.hasGame || info.override ? info.startTime : (info.upcoming && info.upcoming.start);
    const openT = info.hasGame || info.override ? info.openTime : (info.upcoming && info.upcoming.open);
    const when = info.hasGame || (info.override && info.hasGame)
      ? 'today'
      : (info.upcoming ? (info.upcoming.ymd === info.ymd ? 'today' : info.upcoming.label) : null);
    const start12 = start ? time12(start) : '';
    const open12 = openT ? time12(openT) : '';
    const close12 = start12;
    const windowLine = (open12 && close12)
      ? ('Registration opens at ' + open12 + ' / closes at ' + close12)
      : '';
    const startLine = start12 ? ('Golf starts at ' + start12) : '';
    let headline = 'No game is scheduled.';
    let button = 'Registration Closed';
    let status = 'closed';
    if (info.state === 'open') {
      headline = 'Registration is open.';
      button = "Register for Today's Game";
      status = 'open';
    } else if (info.state === 'not_open') {
      headline = 'Registration opens at ' + open12 + '.';
      button = 'Registration Opens at ' + open12;
      status = 'not_open';
    } else if (info.state === 'closed' && info.override === 'closed') {
      headline = 'Registration is closed today.';
      button = 'Registration Closed';
      status = 'closed';
    } else if (info.state === 'closed' && info.hasGame) {
      headline = 'Registration closed at ' + close12 + '.';
      button = 'Registration Closed at ' + close12;
      status = 'closed';
    } else if (info.state === 'no_game') {
      headline = info.upcoming
        ? ('No game today. Next game is ' + info.upcoming.label + '.')
        : 'No game is scheduled.';
      button = 'No Game Today';
      status = 'no_game';
    }
    const lead = [startLine, windowLine].filter(Boolean).join('. ');
    const line = golferLine(info);
    return { headline, button, startLine, windowLine, lead, line, start12, open12, close12, when, status, disabled: info.state !== 'open' };
  }

  // ---- storage (never writes to production unless the go-live flag is set) ----
  const mem = { schedule: defaultSchedule(), loaded: false, edit: null };

  function isProductionHost() {
    try {
      const host = (root.location && root.location.hostname) || '';
      return host === 'golf-money-game-live.netlify.app';
    } catch (_) { return false; }
  }
  function remoteWritesAllowed() {
    if (root.MGC_SCHEDULER_REMOTE_WRITES === false) return false;
    if (root.MGC_SCHEDULER_REMOTE_WRITES === true) return true;
    return isProductionHost();
  }
  function isAdminClient() {
    try {
      if (typeof root.isAdminDevice === 'function') return !!root.isAdminDevice();
    } catch (_) {}
    return false;
  }
  function client() { return root.supabaseClient || null; }

  function readLocal() {
    try {
      if (!root.localStorage) return null;
      const raw = root.localStorage.getItem(LOCAL_KEY);
      return raw ? normalize(JSON.parse(raw)) : null;
    } catch (_) { return null; }
  }
  function writeLocal(schedule) {
    try { if (root.localStorage) root.localStorage.setItem(LOCAL_KEY, JSON.stringify(schedule)); } catch (_) {}
  }

  async function loadRemote() {
    if (!client() || !client().from) return null;
    try {
      const res = await client().from('settings').select('key,value').eq('key', SETTINGS_KEY).limit(1);
      const row = res && res.data && res.data[0];
      if (row && row.value) return normalize(JSON.parse(row.value));
    } catch (_) {}
    return null;
  }
  async function load() {
    let got = null;
    // On the live site, the shared settings row is the source of truth.
    if (remoteWritesAllowed()) got = await loadRemote();
    if (!got) got = readLocal();
    if (!got && !remoteWritesAllowed()) got = await loadRemote();
    mem.schedule = got || defaultSchedule();
    mem.loaded = true;
    if (got) writeLocal(got);
    return mem.schedule;
  }

  async function save(schedule, options) {
    const next = normalize(schedule);
    const seen = {};
    (next.cards || []).forEach(c => {
      (c.days || []).forEach(k => {
        if (seen[k]) {
          const err = new Error('That day already has a game time.');
          err.code = 'day_conflict';
          throw err;
        }
        seen[k] = c.id;
      });
    });
    for (const { key, label } of DAYS) {
      const d = next.days[key];
      if (d.enabled && minutesOf(d.open) >= minutesOf(d.start)) {
        const err = new Error('On ' + label + ', registration must open before golf starts.');
        err.code = 'invalid_window';
        throw err;
      }
    }
    mem.schedule = next;
    writeLocal(next);
    const allowRemote = remoteWritesAllowed() || (options && options.forceRemote);
    if (allowRemote) {
      if (!isAdminClient() && !(options && options.forceRemote)) {
        const err = new Error('Only an admin can save the live schedule.');
        err.code = 'not_admin';
        throw err;
      }
      if (!client() || typeof client().rpc !== 'function') {
        const err = new Error('Cannot save the live schedule (missing connection).');
        err.code = 'no_client';
        throw err;
      }
      const res = await client().rpc('save_weekly_schedule', { p_schedule: next });
      if (res && res.error) throw res.error;
    }
    renderAll();
    return { saved: allowRemote ? 'remote' : 'local', remote: !!allowRemote, schedule: next };
  }

  function current(now) { return stateAt(mem.schedule, now || nowFn()); }
  function nowFn() { return root.MGC_SCHEDULER_NOW ? new Date(root.MGC_SCHEDULER_NOW) : new Date(); }

  async function setOverride(mode) {
    const ymd = ymdInEt(nowFn());
    const next = normalize(mem.schedule);
    if (mode === 'automatic' || mode == null) next.override = null;
    else next.override = { date: ymd, mode: mode };
    return save(next);
  }

  function windowState() {
    const info = current();
    return {
      open: info.open,
      now: info.now,
      openDate: info.hasGame ? info.opensAt : (info.upcoming ? info.upcoming.opensAt : info.opensAt),
      cutoffDate: info.hasGame ? info.startsAt : (info.upcoming ? info.upcoming.startsAt : info.startsAt),
      openTime: info.hasGame ? info.openTime : (info.upcoming ? info.upcoming.open : info.openTime),
      cutoffTime: info.hasGame ? info.startTime : (info.upcoming ? info.upcoming.start : info.startTime),
      startTime: info.hasGame ? info.startTime : (info.upcoming ? info.upcoming.start : info.startTime),
      noGame: info.state === 'no_game',
      state: info.state,
      override: info.override,
      info
    };
  }


  // ---- Alexa-style alarm list + edit screen ----
  const CSS = `
.mgc-sched{margin:0 0 12px;color:#eef4ef}
.mgc-alarm{display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:16px 16px;margin:0 0 10px;border:0;border-radius:18px;background:rgba(12,22,18,.92);box-shadow:0 1px 0 rgba(255,255,255,.04) inset;color:inherit}
.mgc-alarm.is-off{opacity:.5}
.mgc-alarm-time{font-size:40px;line-height:1;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:-.02em;color:#fff}
.mgc-alarm-sub{margin-top:6px;font-size:13px;font-weight:600;color:#93a69b;line-height:1.35}
.mgc-alarm-body{flex:1;min-width:0;border:0;background:transparent;color:inherit;text-align:left;padding:0}
.mgc-toggle{flex:none;width:52px;height:32px;border-radius:999px;border:0;background:#3a4a43;position:relative;padding:0}
.mgc-toggle[aria-checked="true"]{background:#34c759}
.mgc-toggle i{position:absolute;top:2px;left:2px;width:28px;height:28px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.35);transition:left .15s ease}
.mgc-toggle[aria-checked="true"] i{left:22px}
.mgc-add{width:52px;height:52px;border-radius:50%;border:0;background:#e9c46a;color:#1a1406;font-size:32px;line-height:1;font-weight:600;display:flex;align-items:center;justify-content:center;margin:8px auto 4px}
.mgc-today{width:100%;min-height:44px;margin-top:10px;border-radius:14px;border:1px solid rgba(255,255,255,.12);background:transparent;color:#cfe9d6;font-weight:700;font-size:15px}
.mgc-today-back{width:100%;min-height:44px;margin-top:8px;border:0;background:transparent;color:#93a69b;font-weight:700;font-size:14px}
.mgc-sched-msg{margin:8px 0 0;color:#f5c16c;font-size:13px;font-weight:650;min-height:0}
.mgc-edit-top{display:flex;align-items:center;justify-content:space-between;margin:0 0 8px}
.mgc-edit-top button{border:0;background:transparent;color:#93a69b;font-weight:700;font-size:16px;min-height:44px;padding:0 8px}
.mgc-edit-top .save{color:#4ade80}
.mgc-edit-title{font-size:15px;font-weight:800;color:#fff}
.mgc-edit-time{text-align:center;font-size:44px;font-weight:600;font-variant-numeric:tabular-nums;color:#fff;margin:4px 0 8px;letter-spacing:-.02em}
.mgc-edit-hint{text-align:center;font-size:12px;font-weight:700;color:#93a69b;margin:0 0 8px}
.mgc-circles{display:flex;justify-content:space-between;align-items:center;gap:2px;margin:14px 0}
.mgc-circle{flex:none;width:46px;height:46px;min-width:46px;min-height:46px;border-radius:50%;border:0;background:#24302b;color:#93a69b;font-weight:800;font-size:15px;touch-action:manipulation;-webkit-tap-highlight-color:transparent;padding:0}
.mgc-circle[aria-pressed="true"]{background:#34c759;color:#07210d}
.mgc-open-row{width:100%;display:flex;align-items:center;justify-content:space-between;min-height:52px;padding:0 4px;margin:6px 0 12px;border:0;border-top:1px solid rgba(255,255,255,.08);border-bottom:1px solid rgba(255,255,255,.08);background:transparent;color:#eef4ef;font-weight:700;font-size:16px;border-radius:0}
.mgc-open-row.on{color:#4ade80}
.mgc-open-row span:last-child{color:#93a69b;font-variant-numeric:tabular-nums}
.mgc-open-row.on span:last-child{color:#4ade80}
.mgc-delete{width:100%;min-height:48px;margin-top:8px;border:0;background:transparent;color:#f87171;font-weight:700;font-size:16px}
.mgc-golfer-sched{margin:0 0 14px;color:#eef4ef;font-size:15px;font-weight:650;line-height:1.4}
.mgc-picker-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9998;display:flex;align-items:flex-end;justify-content:center}
.mgc-picker{width:100%;max-width:430px;background:#0b1712;border-radius:22px 22px 0 0;border:1px solid rgba(255,255,255,.08);padding:14px 14px calc(14px + env(safe-area-inset-bottom));color:#eef4ef;z-index:9999}
.mgc-picker h4{margin:0 0 12px;text-align:center;font-size:15px;font-weight:800;color:#fff}
.mgc-picker-wheels{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;height:216px;mask-image:linear-gradient(to bottom,transparent,black 18%,black 82%,transparent);-webkit-mask-image:linear-gradient(to bottom,transparent,black 18%,black 82%,transparent)}
.mgc-wheel{overflow-y:auto;scroll-snap-type:y mandatory;height:216px;border-radius:14px;background:rgba(2,8,5,.6);border:1px solid rgba(255,255,255,.08);-webkit-overflow-scrolling:touch}
.mgc-wheel::-webkit-scrollbar{width:0}
.mgc-wheel-pad{height:84px;flex-shrink:0}
.mgc-wheel-item{height:48px;scroll-snap-align:center;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:850;font-variant-numeric:tabular-nums;color:rgba(255,255,255,.4)}
.mgc-wheel-item[data-selected="true"]{color:#fff}
.mgc-picker-highlight{pointer-events:none;position:absolute;left:8px;right:8px;top:84px;height:48px;border-radius:12px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.06)}
.mgc-picker-body{position:relative}
.mgc-picker-bar{display:flex;gap:8px;margin-top:12px}
.mgc-picker-bar button{flex:1;min-height:48px;border-radius:14px;font-weight:800;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#eef4ef}
.mgc-picker-bar button.ok{background:#34c759;border-color:#34c759;color:#07210d}
.mgc-wheels-wrap{position:relative;margin:0 0 8px}
`;

  function ensureCss() {
    const d = root.document;
    if (!d || !d.head || d.getElementById('mgc-sched-css')) return;
    const el = d.createElement('style');
    el.id = 'mgc-sched-css';
    el.textContent = CSS;
    d.head.appendChild(el);
  }

  function hhmmToParts(hhmm) {
    const [h24, m] = (validHhmm(hhmm) ? hhmm : '06:00').split(':').map(Number);
    const ampm = h24 >= 12 ? 'PM' : 'AM';
    const hour = h24 % 12 || 12;
    return { hour, minute: m, ampm };
  }
  function partsToHhmm(hour, minute, ampm) {
    let h = hour % 12;
    if (ampm === 'PM') h += 12;
    return String(h).padStart(2, '0') + ':' + String(minute).padStart(2, '0');
  }

  function fillWheel(wheel, values, selected) {
    const pad = '<div class="mgc-wheel-pad"></div>';
    wheel.innerHTML = pad + values.map(v => {
      const lab = typeof v === 'number' ? String(v).padStart(2, '0') : v;
      const sel = String(v) === String(selected) ? ' data-selected="true"' : '';
      return '<div class="mgc-wheel-item" data-value="' + String(v) + '"' + sel + '>' + lab + '</div>';
    }).join('') + pad;
  }
  function valueOfWheel(wheel) {
    const mid = wheel.scrollTop + wheel.clientHeight / 2;
    let best = null, bestDist = Infinity;
    const items = wheel.querySelectorAll('.mgc-wheel-item');
    for (let i = 0; i < items.length; i++) {
      const el = items[i];
      const c = el.offsetTop + el.clientHeight / 2;
      const dist = Math.abs(c - mid);
      if (dist < bestDist) { bestDist = dist; best = el; }
    }
    if (best) {
      for (let i = 0; i < items.length; i++) items[i].setAttribute('data-selected', items[i] === best ? 'true' : 'false');
      return best.getAttribute('data-value');
    }
    return null;
  }
  function scrollWheel(wheel, value) {
    const item = wheel.querySelector('[data-value="' + value + '"]');
    if (!item) return;
    wheel.scrollTop = item.offsetTop - wheel.clientHeight / 2 + item.clientHeight / 2;
    const items = wheel.querySelectorAll('.mgc-wheel-item');
    for (let i = 0; i < items.length; i++) items[i].setAttribute('data-selected', items[i] === item ? 'true' : 'false');
  }
  function wheelsHtml() {
    return '<div class="mgc-wheels-wrap"><div class="mgc-picker-highlight"></div>' +
      '<div class="mgc-picker-wheels">' +
      '<div class="mgc-wheel" data-wheel="hour"></div>' +
      '<div class="mgc-wheel" data-wheel="minute"></div>' +
      '<div class="mgc-wheel" data-wheel="ampm"></div>' +
      '</div></div>';
  }
  function bindWheels(rootEl, hhmm, onChange) {
    const hourWheel = rootEl.querySelector('[data-wheel="hour"]');
    const minWheel = rootEl.querySelector('[data-wheel="minute"]');
    const ampmWheel = rootEl.querySelector('[data-wheel="ampm"]');
    if (!hourWheel || !minWheel || !ampmWheel) return;
    const start = hhmmToParts(hhmm);
    const hours = []; for (let i = 1; i <= 12; i++) hours.push(i);
    const mins = []; for (let i = 0; i < 60; i++) mins.push(i);
    fillWheel(hourWheel, hours, start.hour);
    fillWheel(minWheel, mins, start.minute);
    fillWheel(ampmWheel, ['AM', 'PM'], start.ampm);
    function read() {
      const h = parseInt(valueOfWheel(hourWheel) || start.hour, 10);
      const m = parseInt(valueOfWheel(minWheel) || start.minute, 10);
      const ap = valueOfWheel(ampmWheel) || start.ampm;
      return partsToHhmm(h, m, ap);
    }
    [hourWheel, minWheel, ampmWheel].forEach(w => {
      w.addEventListener('scroll', () => { if (typeof onChange === 'function') onChange(read()); }, { passive: true });
    });
    if (root.requestAnimationFrame) {
      root.requestAnimationFrame(() => {
        scrollWheel(hourWheel, start.hour);
        scrollWheel(minWheel, start.minute);
        scrollWheel(ampmWheel, start.ampm);
      });
    }
  }

  function openPicker(opts) {
    const d = root.document;
    closePicker();
    const start = hhmmToParts(opts.value);
    const backdrop = d.createElement('div');
    backdrop.className = 'mgc-picker-backdrop';
    backdrop.id = 'mgc-time-picker';
    backdrop.innerHTML = '<div class="mgc-picker" role="dialog" aria-label="Choose a time">' +
      '<h4>' + String(opts.title || 'Set time') + '</h4>' +
      '<div class="mgc-picker-body">' + wheelsHtml() + '</div>' +
      '<div class="mgc-picker-bar"><button type="button" data-act="cancel">Cancel</button>' +
      '<button type="button" class="ok" data-act="ok">Set Time</button></div></div>';
    d.body.appendChild(backdrop);
    let current = opts.value;
    bindWheels(backdrop, opts.value, v => { current = v; });
    function finish(ok) {
      closePicker();
      if (ok && typeof opts.onSet === 'function') opts.onSet(current || partsToHhmm(start.hour, start.minute, start.ampm));
    }
    backdrop.addEventListener('click', ev => {
      if (ev.target === backdrop) finish(false);
      const act = ev.target && ev.target.getAttribute && ev.target.getAttribute('data-act');
      if (act === 'cancel') finish(false);
      if (act === 'ok') finish(true);
    });
    return backdrop;
  }
  function closePicker() {
    const el = root.document && root.document.getElementById('mgc-time-picker');
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function listHtml() {
    const s = mem.schedule;
    const cards = s.cards || cardsFromDays(s.days);
    const info = current();
    const items = cards.map(c => {
      const off = c.enabled ? '' : ' is-off';
      return '<div class="mgc-alarm' + off + '">' +
        '<button type="button" class="mgc-alarm-body" data-edit="' + c.id + '"><div class="mgc-alarm-time">' + time12(c.start) + '</div>' +
        '<div class="mgc-alarm-sub">' + formatRepeat(c.days) + '<br>Registration opens ' + time12(c.open) + '</div></button>' +
        '<button type="button" class="mgc-toggle" data-toggle="' + c.id + '" role="switch" aria-checked="' + (c.enabled ? 'true' : 'false') + '" aria-label="On or off"><i></i></button>' +
        '</div>';
    }).join('');
    let today = '';
    if (info.override) {
      today = '<button type="button" class="mgc-today" data-act="' + (info.override === 'closed' ? 'open-today' : 'close-today') + '">' +
        (info.override === 'closed' ? 'Open registration now' : 'Close registration now') + '</button>' +
        '<button type="button" class="mgc-today-back" data-act="automatic">Back to schedule</button>';
    } else if (info.state === 'open') {
      today = '<button type="button" class="mgc-today" data-act="close-today">Close registration now</button>';
    } else {
      today = '<button type="button" class="mgc-today" data-act="open-today">Open registration now</button>';
    }
    return '<div class="mgc-sched" id="mgc-weekly-scheduler-card">' +
      items +
      '<button type="button" class="mgc-add" data-act="add" aria-label="Add a game time">+</button>' +
      today +
      '<p class="mgc-sched-msg" id="mgc-sched-msg"></p>' +
      '</div>';
  }

  function editHtml(edit) {
    const wheelLabel = edit.wheel === 'open' ? 'Registration opens' : 'Golf starts';
    const wheelValue = edit.wheel === 'open' ? edit.open : edit.start;
    const circles = CIRCLE_DAYS.map(d => {
      const on = (edit.days || []).indexOf(d.key) !== -1;
      return '<button type="button" class="mgc-circle" data-day="' + d.key + '" aria-label="' + KEY_TO_LABEL[d.key] + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + d.ch + '</button>';
    }).join('');
    const msg = edit.message ? '<p class="mgc-sched-msg">' + edit.message + '</p>' : '';
    return '<div class="mgc-sched" id="mgc-weekly-scheduler-card" data-editing="' + edit.id + '">' +
      '<div class="mgc-edit-top">' +
      '<button type="button" data-act="cancel">Cancel</button>' +
      '<div class="mgc-edit-title">' + (edit.isNew ? 'New game' : 'Edit') + '</div>' +
      '<button type="button" class="save" data-act="save">Save</button>' +
      '</div>' +
      '<div class="mgc-edit-time">' + time12(edit.start) + '</div>' +
      '<div class="mgc-edit-hint">' + wheelLabel + '</div>' +
      wheelsHtml() +
      '<div class="mgc-circles">' + circles + '</div>' +
      '<button type="button" class="mgc-open-row' + (edit.wheel === 'open' ? ' on' : '') + '" data-act="edit-open">' +
      '<span>Registration opens</span><span>' + time12(edit.open) + '</span></button>' +
      msg +
      (edit.isNew ? '' : '<button type="button" class="mgc-delete" data-act="delete">Delete</button>') +
      '</div>';
  }

  function adminHtml() {
    return mem.edit ? editHtml(mem.edit) : listHtml();
  }

  function golferStatusHtml() {
    const copy = golferCopy(current());
    return '<div class="mgc-golfer-sched" id="mgc-golfer-schedule-card" data-state="' + copy.status + '">' + copy.line + '</div>';
  }

  function applyEditCard() {
    const edit = mem.edit;
    if (!edit) return;
    if (!edit.days.length) { edit.message = 'Pick at least one day.'; renderAdmin(); return; }
    if (minutesOf(edit.open) >= minutesOf(edit.start)) {
      edit.message = 'Registration has to open before golf starts.';
      renderAdmin();
      return;
    }
    const used = claimedDays(mem.schedule.cards, edit.id);
    const clash = edit.days.filter(k => used[k]);
    if (clash.length) {
      edit.message = 'That day already has a game time.';
      renderAdmin();
      return;
    }
    const card = normalizeCard(edit, edit.id);
    const cards = (mem.schedule.cards || []).slice();
    const idx = cards.findIndex(c => c.id === edit.id);
    if (idx >= 0) cards[idx] = card;
    else cards.push(card);
    const next = normalize({ cards, override: mem.schedule.override });
    mem.edit = null;
    return save(next);
  }

  function bindAdmin(rootEl) {
    if (!rootEl || rootEl.getAttribute('data-bound')) return;
    rootEl.setAttribute('data-bound', '1');
    rootEl.addEventListener('click', ev => {
      const t = ev.target.closest ? ev.target.closest('button') : ev.target;
      if (!t) return;
      const toggleId = t.getAttribute('data-toggle');
      if (toggleId) {
        ev.preventDefault(); ev.stopPropagation();
        const cards = (mem.schedule.cards || []).map(c => c.id === toggleId ? Object.assign({}, c, { enabled: !c.enabled }) : c);
        save(normalize({ cards, override: mem.schedule.override }));
        return;
      }
      const editId = t.getAttribute('data-edit');
      if (editId) {
        const card = (mem.schedule.cards || []).find(c => c.id === editId);
        if (card) { mem.edit = Object.assign({}, normalizeCard(card, card.id), { isNew: false, wheel: 'start', message: '' }); renderAdmin(); }
        return;
      }
      const day = t.getAttribute('data-day');
      if (day && mem.edit) {
        const days = (mem.edit.days || []).slice();
        const i = days.indexOf(day);
        if (i === -1) days.push(day); else days.splice(i, 1);
        mem.edit.days = days;
        mem.edit.message = '';
        renderAdmin();
        return;
      }
      const act = t.getAttribute('data-act');
      if (act === 'add') {
        mem.edit = { id: 'c' + Date.now(), start: '09:30', open: '06:00', days: [], enabled: true, isNew: true, wheel: 'start', message: '' };
        renderAdmin();
      }
      if (act === 'cancel') { mem.edit = null; renderAdmin(); }
      if (act === 'save') applyEditCard();
      if (act === 'delete' && mem.edit && !mem.edit.isNew) {
        const cards = (mem.schedule.cards || []).filter(c => c.id !== mem.edit.id);
        mem.edit = null;
        save(normalize({ cards: cards.length ? cards : [defaultCard()], override: mem.schedule.override }));
      }
      if (act === 'edit-open' && mem.edit) {
        mem.edit.wheel = mem.edit.wheel === 'open' ? 'start' : 'open';
        renderAdmin();
      }
      if (act === 'open-today') setOverride('open');
      if (act === 'close-today') setOverride('closed');
      if (act === 'automatic') setOverride('automatic');
    });
  }

  function renderAdmin() {
    const mount = root.document && root.document.getElementById('mgc-weekly-scheduler');
    if (!mount) return;
    mount.innerHTML = adminHtml();
    bindAdmin(mount);
    if (mem.edit) {
      const val = mem.edit.wheel === 'open' ? mem.edit.open : mem.edit.start;
      bindWheels(mount, val, hhmm => {
        if (!mem.edit) return;
        if (mem.edit.wheel === 'open') mem.edit.open = hhmm;
        else mem.edit.start = hhmm;
        const timeEl = mount.querySelector('.mgc-edit-time');
        if (timeEl) timeEl.textContent = time12(mem.edit.start);
        const openVal = mount.querySelector('.mgc-open-row span:last-child');
        if (openVal) openVal.textContent = time12(mem.edit.open);
      });
    }
    syncLegacyInputs();
  }
  function renderGolfer() {
    const mount = root.document && root.document.getElementById('mgc-golfer-schedule');
    if (mount) mount.innerHTML = golferStatusHtml();
    const copy = golferCopy(current());
    const hours = root.document && root.document.getElementById('registration-hours-display');
    if (hours) hours.textContent = copy.line || (copy.open12 + ' - ' + copy.close12);
    const btn = root.document && root.document.querySelector('#view-register .btn.btn-primary');
    if (btn) {
      btn.disabled = copy.disabled;
      btn.textContent = copy.button;
      btn.style.opacity = copy.disabled ? '0.7' : '1';
    }
  }
  function syncLegacyInputs() {
    const info = current();
    const openInput = root.document && root.document.getElementById('open-time');
    const cutoffInput = root.document && root.document.getElementById('cutoff-time');
    const t = info.hasGame ? info : (info.upcoming || info);
    const open = (t.openTime || t.open || '06:00');
    const start = (t.startTime || t.start || '09:30');
    if (openInput) openInput.value = open;
    if (cutoffInput) cutoffInput.value = start;
  }
  function renderAll() {
    renderAdmin();
    renderGolfer();
    if (typeof root.updateSettingsView === 'function') {
      try { root.updateSettingsView(); } catch (_) {}
    }
  }

  async function init() {
    ensureCss();
    if (!mem.loaded) await load();
    renderAll();
    return mem.schedule;
  }

  const api = {
    TZ, DAYS, SETTINGS_KEY, LOCAL_KEY,
    DEFAULT_SCHEDULE_MODE, defaultSchedule, defaultCard, normalize, validHhmm, time12, formatRepeat, golferLine,
    daysFromCards, cardsFromDays,
    ymdInEt, weekdayKey, instantAtEt, stateAt, nextGame, golferCopy,
    load, save, setOverride, current, windowState, init,
    renderAdmin, renderGolfer, renderAll, openPicker, closePicker,
    hhmmToParts, partsToHhmm,
    remoteWritesAllowed, isProductionHost, isAdminClient, adminHtml, golferStatusHtml,
    _mem: mem
  };
  root.MGCScheduler = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
