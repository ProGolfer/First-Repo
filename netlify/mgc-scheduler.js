/* Money Game Central — weekly golf scheduler.
 *
 * Admin sets, for each weekday, whether there is a game, the registration
 * open time, and the golf start time (which is also when registration
 * auto-closes). Times are America/New_York and DST-safe.
 *
 * Default: Saturday on, registration 6:00 AM, golf start / close 9:30 AM ET.
 * Other days off. Nothing changes until an admin edits the schedule.
 *
 * Storage: settings row key=weekly_schedule, JSON in the existing `value`
 * text column (the current production app only reads key=app, so it ignores
 * this row). Remote writes are OFF on this branch so a Netlify preview
 * cannot save a test schedule to production. This device uses localStorage
 * instead. Flip root.MGC_SCHEDULER_REMOTE_WRITES = true only after Gabe
 * approves a production deploy.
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
  function defaultSchedule() {
    const days = {};
    DAYS.forEach(d => { days[d.key] = defaultDay(d.key === 'sat'); });
    return { version: 1, days, override: null };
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
    DAYS.forEach(({ key }) => {
      const src = (raw.days && raw.days[key]) || raw[key] || {};
      const open = validHhmm(src.open) ? src.open : '06:00';
      const start = validHhmm(src.start) ? src.start : (validHhmm(src.close) ? src.close : '09:30');
      base.days[key] = { enabled: !!src.enabled, open, start };
    });
    const o = raw.override;
    if (o && /^\d{4}-\d{2}-\d{2}$/.test(o.date) && (o.mode === 'open' || o.mode === 'closed')) {
      base.override = { date: o.date, mode: o.mode };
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
    return { headline, button, startLine, windowLine, lead, start12, open12, close12, when, status, disabled: info.state !== 'open' };
  }

  // ---- storage (never writes to production unless the go-live flag is set) ----
  const mem = { schedule: defaultSchedule(), loaded: false };

  function remoteWritesAllowed() {
    return root.MGC_SCHEDULER_REMOTE_WRITES === true;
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

  async function load() {
    let got = readLocal();
    if (!got && client() && client().from) {
      try {
        const res = await client().from('settings').select('key,value').eq('key', SETTINGS_KEY).limit(1);
        const row = res && res.data && res.data[0];
        if (row && row.value) got = normalize(JSON.parse(row.value));
      } catch (_) {}
    }
    mem.schedule = got || defaultSchedule();
    mem.loaded = true;
    return mem.schedule;
  }

  async function save(schedule, options) {
    const next = normalize(schedule);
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
    if (allowRemote && client() && client().from) {
      const { error } = await client().from('settings').upsert(
        [{ key: SETTINGS_KEY, value: JSON.stringify(next), updated_at: new Date().toISOString() }],
        { onConflict: 'key' }
      );
      if (error) throw error;
    }
    renderAll();
    return { saved: 'local', remote: !!allowRemote, schedule: next };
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

  // ---- alarm-clock picker ----
  const CSS = `
.mgc-sched{margin:0 0 16px;padding:14px;border-radius:18px;background:rgba(2,8,5,.45);border:1px solid rgba(233,196,106,.16);color:#eef4ef}
.mgc-sched h3{margin:0 0 6px;font-size:15px;letter-spacing:.12em;text-transform:uppercase;color:#f6d98b}
.mgc-sched-help{margin:0 0 12px;color:#93a69b;font-size:13px;font-weight:650;line-height:1.4}
.mgc-sched-days{display:flex;gap:6px;margin:0 0 12px}
.mgc-sched-day{flex:1;min-width:0;min-height:44px;border-radius:12px;border:1px solid rgba(255,255,255,.1);background:rgba(10,23,17,.8);color:#93a69b;font-weight:800;font-size:12px;letter-spacing:.04em;text-transform:uppercase}
.mgc-sched-day[aria-pressed="true"]{background:rgba(21,128,61,.45);border-color:rgba(74,222,128,.45);color:#bbf7d0}
.mgc-sched-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;border-top:1px solid rgba(255,255,255,.07)}
.mgc-sched-row .label{font-weight:800;color:#cfe9d6;font-size:14px}
.mgc-sched-times{display:flex;flex-direction:column;gap:8px;margin-top:4px}
.mgc-time-btn{appearance:none;width:100%;text-align:left;padding:12px 14px;border-radius:14px;border:1px solid rgba(233,196,106,.22);background:rgba(2,8,5,.6);color:#fff;font-weight:800;font-size:16px;font-variant-numeric:tabular-nums}
.mgc-time-btn small{display:block;color:#93a69b;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;margin-bottom:2px}
.mgc-sched-actions{display:flex;flex-direction:column;gap:8px;margin-top:12px}
.mgc-sched-actions .btn{min-height:48px;width:100%}
.mgc-sched-note{margin-top:8px;color:#93a69b;font-size:12px;font-weight:650;line-height:1.4}
.mgc-sched-status{margin:0 0 10px;padding:10px 12px;border-radius:12px;background:rgba(74,222,128,.08);border:1px solid rgba(74,222,128,.22);color:#d1fae5;font-weight:750;font-size:13px}
.mgc-sched-status.manual{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.3);color:#fde68a}
.mgc-golfer-sched{margin:0 0 14px;padding:14px 16px;border-radius:16px;border:1px solid rgba(74,222,128,.28);background:rgba(2,8,5,.45)}
.mgc-golfer-sched .start{font-size:18px;font-weight:900;color:#fff;margin:0 0 4px}
.mgc-golfer-sched .window{font-size:14px;font-weight:750;color:#cfe9d6;margin:0 0 6px}
.mgc-golfer-sched .headline{font-size:13px;font-weight:700;color:#93a69b;margin:0}
.mgc-picker-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9998;display:flex;align-items:flex-end;justify-content:center}
.mgc-picker{width:100%;max-width:430px;background:#0b1712;border-radius:22px 22px 0 0;border:1px solid rgba(233,196,106,.2);padding:14px 14px calc(14px + env(safe-area-inset-bottom));color:#eef4ef;z-index:9999}
.mgc-picker h4{margin:0 0 12px;text-align:center;font-size:15px;letter-spacing:.08em;text-transform:uppercase;color:#f6d98b}
.mgc-picker-wheels{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;height:216px;mask-image:linear-gradient(to bottom,transparent,black 18%,black 82%,transparent);-webkit-mask-image:linear-gradient(to bottom,transparent,black 18%,black 82%,transparent)}
.mgc-wheel{overflow-y:auto;scroll-snap-type:y mandatory;height:216px;border-radius:14px;background:rgba(2,8,5,.6);border:1px solid rgba(255,255,255,.08);-webkit-overflow-scrolling:touch}
.mgc-wheel::-webkit-scrollbar{width:0}
.mgc-wheel-pad{height:84px;flex-shrink:0}
.mgc-wheel-item{height:48px;scroll-snap-align:center;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:850;font-variant-numeric:tabular-nums;color:rgba(255,255,255,.4)}
.mgc-wheel-item[data-selected="true"]{color:#fff}
.mgc-picker-highlight{pointer-events:none;position:absolute;left:8px;right:8px;top:84px;height:48px;border-radius:12px;border:1px solid rgba(233,196,106,.28);background:rgba(233,196,106,.08)}
.mgc-picker-body{position:relative}
.mgc-picker-bar{display:flex;gap:8px;margin-top:12px}
.mgc-picker-bar button{flex:1;min-height:48px;border-radius:14px;font-weight:800;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#eef4ef}
.mgc-picker-bar button.ok{background:#15803d;border-color:#22c55e;color:#fff}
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

  function openPicker(opts) {
    const d = root.document;
    closePicker();
    const start = hhmmToParts(opts.value);
    const backdrop = d.createElement('div');
    backdrop.className = 'mgc-picker-backdrop';
    backdrop.id = 'mgc-time-picker';
    backdrop.innerHTML = '<div class="mgc-picker" role="dialog" aria-label="Choose a time">' +
      '<h4>' + String(opts.title || 'Set time') + '</h4>' +
      '<div class="mgc-picker-body"><div class="mgc-picker-highlight"></div>' +
      '<div class="mgc-picker-wheels">' +
      '<div class="mgc-wheel" data-wheel="hour"></div>' +
      '<div class="mgc-wheel" data-wheel="minute"></div>' +
      '<div class="mgc-wheel" data-wheel="ampm"></div>' +
      '</div></div>' +
      '<div class="mgc-picker-bar"><button type="button" data-act="cancel">Cancel</button>' +
      '<button type="button" class="ok" data-act="ok">Set Time</button></div></div>';
    d.body.appendChild(backdrop);

    const hourWheel = backdrop.querySelector('[data-wheel="hour"]');
    const minWheel = backdrop.querySelector('[data-wheel="minute"]');
    const ampmWheel = backdrop.querySelector('[data-wheel="ampm"]');

    function fill(wheel, values, selected) {
      const pad = '<div class="mgc-wheel-pad"></div>';
      wheel.innerHTML = pad + values.map(v => {
        const lab = typeof v === 'number' ? String(v).padStart(2, '0') : v;
        const sel = String(v) === String(selected) ? ' data-selected="true"' : '';
        return '<div class="mgc-wheel-item" data-value="' + String(v) + '"' + sel + '>' + lab + '</div>';
      }).join('') + pad;
    }
    const hours = []; for (let i = 1; i <= 12; i++) hours.push(i);
    const mins = []; for (let i = 0; i < 60; i++) mins.push(i);
    fill(hourWheel, hours, start.hour);
    fill(minWheel, mins, start.minute);
    fill(ampmWheel, ['AM', 'PM'], start.ampm);

    function scrollToValue(wheel, value, smooth) {
      const item = wheel.querySelector('[data-value="' + value + '"]');
      if (!item) return;
      wheel.scrollTop = item.offsetTop - wheel.clientHeight / 2 + item.clientHeight / 2;
      wheel.querySelectorAll('.mgc-wheel-item').forEach(el => {
        el.setAttribute('data-selected', el === item ? 'true' : 'false');
      });
    }
    function valueOf(wheel) {
      const mid = wheel.scrollTop + wheel.clientHeight / 2;
      let best = null, bestDist = Infinity;
      wheel.querySelectorAll('.mgc-wheel-item').forEach(el => {
        const c = el.offsetTop + el.clientHeight / 2;
        const dist = Math.abs(c - mid);
        if (dist < bestDist) { bestDist = dist; best = el; }
      });
      if (best) {
        wheel.querySelectorAll('.mgc-wheel-item').forEach(el => el.setAttribute('data-selected', el === best ? 'true' : 'false'));
        return best.getAttribute('data-value');
      }
      return null;
    }
    [hourWheel, minWheel, ampmWheel].forEach(w => {
      w.addEventListener('scroll', () => valueOf(w), { passive: true });
    });
    root.requestAnimationFrame(() => {
      scrollToValue(hourWheel, start.hour);
      scrollToValue(minWheel, start.minute);
      scrollToValue(ampmWheel, start.ampm);
    });

    function finish(ok) {
      const h = parseInt(valueOf(hourWheel) || start.hour, 10);
      const m = parseInt(valueOf(minWheel) || start.minute, 10);
      const ap = valueOf(ampmWheel) || start.ampm;
      closePicker();
      if (ok && typeof opts.onSet === 'function') opts.onSet(partsToHhmm(h, m, ap));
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

  // ---- admin + golfer render ----
  function draftFromForm(rootEl) {
    const next = normalize(mem.schedule);
    if (!rootEl) return next;
    DAYS.forEach(({ key }) => {
      const btn = rootEl.querySelector('[data-day="' + key + '"]');
      const open = rootEl.querySelector('[data-open="' + key + '"]');
      const start = rootEl.querySelector('[data-start="' + key + '"]');
      if (btn) next.days[key].enabled = btn.getAttribute('aria-pressed') === 'true';
      if (open && validHhmm(open.getAttribute('data-value'))) next.days[key].open = open.getAttribute('data-value');
      if (start && validHhmm(start.getAttribute('data-value'))) next.days[key].start = start.getAttribute('data-value');
    });
    return next;
  }

  function adminHtml() {
    const s = mem.schedule;
    const info = current();
    const copy = golferCopy(info);
    let statusCls = 'mgc-sched-status';
    let statusTxt = 'Today follows the automatic schedule. ' + copy.lead;
    if (info.override === 'open') { statusCls += ' manual'; statusTxt = 'Today is manually OPEN. This beats the weekly schedule.'; }
    if (info.override === 'closed') { statusCls += ' manual'; statusTxt = 'Today is manually CLOSED. This beats the weekly schedule.'; }
    const dayBtns = DAYS.map(d => {
      const on = s.days[d.key].enabled;
      return '<button type="button" class="mgc-sched-day" data-day="' + d.key + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + d.label + '</button>';
    }).join('');
    const rows = DAYS.filter(d => s.days[d.key].enabled).map(d => {
      const day = s.days[d.key];
      return '<div class="mgc-sched-times" data-times="' + d.key + '">' +
        '<div class="mgc-sched-row"><div class="label">' + KEY_TO_LABEL[d.key] + '</div></div>' +
        '<button type="button" class="mgc-time-btn" data-open="' + d.key + '" data-value="' + day.open + '">' +
        '<small>Registration opens</small>' + time12(day.open) + '</button>' +
        '<button type="button" class="mgc-time-btn" data-start="' + d.key + '" data-value="' + day.start + '">' +
        '<small>Golf starts (registration closes)</small>' + time12(day.start) + '</button>' +
        '</div>';
    }).join('');
    const remoteNote = remoteWritesAllowed()
      ? 'Saving will store the weekly schedule in the database as settings key weekly_schedule.'
      : 'This preview does not save the schedule to the live database. Changes stay on this device until production is approved.';
    return '<div class="mgc-sched" id="mgc-weekly-scheduler-card">' +
      '<h3>Weekly golf schedule</h3>' +
      '<p class="mgc-sched-help">Turn a day on for a game. Set when registration opens, and when golf starts — registration closes at the start time, automatically, in Eastern time.</p>' +
      '<div class="' + statusCls + '" id="mgc-sched-today-status">' + statusTxt + '</div>' +
      '<div class="mgc-sched-days">' + dayBtns + '</div>' +
      rows +
      '<div class="mgc-sched-actions">' +
      '<button type="button" class="btn btn-primary" data-act="save">Save weekly schedule</button>' +
      '<button type="button" class="btn btn-secondary" data-act="open-today">Open registration today</button>' +
      '<button type="button" class="btn btn-warning" data-act="close-today">Close registration today</button>' +
      '<button type="button" class="btn btn-secondary" data-act="automatic">Use automatic schedule</button>' +
      '</div>' +
      '<p class="mgc-sched-note" id="mgc-sched-msg">' + remoteNote + '</p>' +
      '</div>';
  }

  function golferStatusHtml() {
    const copy = golferCopy(current());
    return '<div class="mgc-golfer-sched" id="mgc-golfer-schedule-card" data-state="' + copy.status + '">' +
      (copy.startLine ? '<p class="start">' + copy.startLine + '</p>' : '') +
      (copy.windowLine ? '<p class="window">' + copy.windowLine + '</p>' : '') +
      '<p class="headline">' + copy.headline + '</p></div>';
  }

  function bindAdmin(rootEl) {
    if (!rootEl) return;
    rootEl.addEventListener('click', ev => {
      const t = ev.target.closest ? ev.target.closest('button') : ev.target;
      if (!t) return;
      const day = t.getAttribute('data-day');
      if (day) {
        const on = t.getAttribute('aria-pressed') !== 'true';
        t.setAttribute('aria-pressed', on ? 'true' : 'false');
        mem.schedule = draftFromForm(rootEl);
        renderAdmin();
        return;
      }
      const openKey = t.getAttribute('data-open');
      const startKey = t.getAttribute('data-start');
      if (openKey || startKey) {
        const which = openKey ? 'open' : 'start';
        const key = openKey || startKey;
        const label = which === 'open' ? 'Registration opens' : 'Golf starts';
        openPicker({
          title: KEY_TO_LABEL[key] + ' · ' + label,
          value: t.getAttribute('data-value'),
          onSet: hhmm => {
            t.setAttribute('data-value', hhmm);
            mem.schedule = draftFromForm(rootEl);
            renderAdmin();
          }
        });
        return;
      }
      const act = t.getAttribute('data-act');
      if (act === 'save') {
        save(draftFromForm(rootEl)).then(out => {
          const msg = rootEl.querySelector('#mgc-sched-msg');
          if (msg) msg.textContent = out.remote ? 'Weekly schedule saved.' : 'Saved on this device only. The live database was not changed.';
        }).catch(err => {
          const msg = rootEl.querySelector('#mgc-sched-msg');
          if (msg) msg.textContent = err.message || 'Could not save.';
        });
      }
      if (act === 'open-today') setOverride('open');
      if (act === 'close-today') setOverride('closed');
      if (act === 'automatic') setOverride('automatic');
    });
  }

  function renderAdmin() {
    const mount = root.document && root.document.getElementById('mgc-weekly-scheduler');
    if (!mount) return;
    const keepBind = !mount.getAttribute('data-bound');
    mount.innerHTML = adminHtml();
    if (keepBind) { bindAdmin(mount); mount.setAttribute('data-bound', '1'); }
    syncLegacyInputs();
  }
  function renderGolfer() {
    const mount = root.document && root.document.getElementById('mgc-golfer-schedule');
    if (mount) mount.innerHTML = golferStatusHtml();
    const copy = golferCopy(current());
    const hours = root.document && root.document.getElementById('registration-hours-display');
    if (hours && copy.open12 && copy.close12) hours.textContent = copy.open12 + ' - ' + copy.close12;
    if (typeof root.renderHome === 'function') {
      try { /* already in a renderHome path sometimes */ } catch (_) {}
    }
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
    defaultSchedule, normalize, validHhmm, time12,
    ymdInEt, weekdayKey, instantAtEt, stateAt, nextGame, golferCopy,
    load, save, setOverride, current, windowState, init,
    renderAdmin, renderGolfer, renderAll, openPicker, closePicker,
    hhmmToParts, partsToHhmm,
    remoteWritesAllowed, adminHtml, golferStatusHtml,
    _mem: mem
  };
  root.MGCScheduler = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
