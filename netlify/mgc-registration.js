/* Money Game Central — "Register to Play Today" (Phase 3).
 *
 * For golfers signed in with a linked profile: one button that adds them to today's roster through the
 * server (register_for_today). The server decides open / locked from its own clock in Eastern time, so a
 * phone's clock cannot sneak a late sign-up in. Shows a countdown, the golfer's registered state, an
 * "unregister" button before lock, and (for admins) the lock-time control.
 * Golfers who are not signed in keep using the existing name form. If the database functions are not
 * installed yet, this file hides itself and the app behaves exactly as before.
 * Scoring, teams, captains and payouts are not touched here.
 */
(function (root) {
  'use strict';

  const state = { available: true, status: null, skewMs: 0, busy: false, message: '', timer: null, lastState: null };

  // The app declares `let appState` at the top of its main script: that is a global binding, not a window property.
  // eslint-disable-next-line no-undef
  const appStateRef = () => { try { if (typeof appState !== 'undefined' && appState) return appState; } catch (_) {} return root.appState || null; };
  const esc = v => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

  const FRIENDLY = {
    registration_not_open: 'Registration is not open yet.',
    registration_locked: 'Registration is locked for today. Ask the league admin if you need to be added.',
    registration_closed: 'The admin has closed registration for today.',
    no_profile: 'Finish setting up your golfer profile first.',
    profile_inactive: 'Your profile is inactive. Ask the league admin.',
    not_registered: 'You are not on today’s list.',
    on_team_ask_admin: 'You are already on a team. Ask the league admin to take you off.',
    not_admin: 'Only league admins can do that.',
    invalid_window: 'The open time must be before the lock time.',
    past_date: 'You can only change today or a future date.',
    not_signed_in: 'Please sign in first.'
  };
  function friendly(err) {
    const msg = String((err && (err.message || err.error_description)) || err || '');
    for (const k of Object.keys(FRIENDLY)) if (new RegExp('\\b' + k + '\\b').test(msg)) return FRIENDLY[k];
    return 'Something went wrong. Please try again.';
  }
  function isMissingFunction(err) {
    const msg = String((err && err.message) || '');
    return !!err && (err.code === 'PGRST202' || err.code === '42883' || /could not find the function|schema cache/i.test(msg));
  }
  function client() { return root.supabaseClient; }
  async function rpc(name, args) {
    const { data, error } = await client().rpc(name, args || {});
    if (error) throw error;
    return data;
  }
  const accounts = () => root.MGCAccounts;
  const linked = () => !!(accounts() && accounts().isLinked && accounts().isLinked());

  function time12(hhmm) {
    if (!hhmm || !String(hhmm).includes(':')) return hhmm || '';
    const [h, m] = String(hhmm).split(':');
    const n = parseInt(h, 10);
    return `${n % 12 || 12}:${m} ${n >= 12 ? 'PM' : 'AM'}`;
  }
  function countdown(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return 'now';
    const mins = Math.ceil(ms / 60000);
    const h = Math.floor(mins / 60), m = mins % 60;
    return h ? `${h}h ${m}m` : `${m}m`;
  }
  // "now" on the server's clock (corrects a phone that is a few minutes off)
  const serverNow = () => Date.now() + state.skewMs;

  // Current state, re-derived from the server's times so the countdown flips on time between refreshes.
  function liveState() {
    const s = state.status; if (!s) return null;
    if (s.force_closed) return 'closed';
    const now = serverNow();
    if (now < Date.parse(s.opens_at)) return 'not_open';
    if (now >= Date.parse(s.locks_at)) return 'locked';
    return 'open';
  }

  // Prefer the weekly schedule for what the golfer sees. Server times are the fallback
  // until the pending server migration is applied.
  function scheduleInfo() {
    if (!root.MGCScheduler) return null;
    try { return root.MGCScheduler.current(new Date(serverNow())); } catch (_) { return null; }
  }
  function displayTimes(s) {
    const info = scheduleInfo();
    const open = (info && (info.hasGame ? info.openTime : info.upcoming && info.upcoming.open)) || (s && s.open_time);
    const start = (info && (info.hasGame ? info.startTime : info.upcoming && info.upcoming.start)) || (s && s.lock_time);
    return { open, start, info };
  }
  function uiState(s) {
    const info = scheduleInfo();
    if (info) {
      if (info.state === 'open') return 'open';
      if (info.state === 'not_open') return 'not_open';
      if (info.state === 'no_game') return 'no_game';
      if (info.state === 'closed' && info.override === 'closed') return 'closed';
      if (info.state === 'closed') return 'locked';
    }
    return liveState();
  }

  // Keep the existing screens (home card, admin settings) showing the server's times for signed-in golfers.
  function mirrorToApp() {
    const s = state.status; const app = appStateRef();
    if (!s || !app || !app.settings) return;
    app.settings.open_time = s.open_time;
    app.settings.cutoff_time = s.lock_time;
    app.settings.registration_closed = !!s.force_closed;
  }

  async function refresh() {
    if (!state.available) return render();
    if (!client() || !linked()) { state.status = null; return render(); }
    try {
      const s = await rpc('registration_status');
      state.status = s;
      if (s && s.server_now) state.skewMs = Date.parse(s.server_now) - Date.now();
      state.lastState = liveState();
      mirrorToApp();
    } catch (err) {
      if (isMissingFunction(err)) { state.available = false; state.status = null; }
      else state.message = friendly(err);
    }
    render();
    startTicker();
    return state.status;
  }

  function startTicker() {
    if (state.timer || typeof root.setInterval !== 'function') return;
    state.timer = root.setInterval(() => {
      if (!state.status) return;
      const now = liveState();
      if (now !== state.lastState) { refresh(); return; }   // crossed open or lock time -> ask the server
      render();
    }, 30000);
  }

  async function reloadApp() {
    try { if (typeof root.loadAllData === 'function') await root.loadAllData(); } catch (_) {}
  }

  async function register() {
    if (state.busy) return null;
    if (root.MGCScheduler) {
      const scheduled = uiState(state.status);
      if (scheduled && scheduled !== 'open') {
        state.message = scheduled === 'no_game' ? 'There is no game scheduled today.' : 'Registration is not open.';
        render();
        return null;
      }
    }
    state.busy = true; state.message = ''; render();
    let out = null;
    try {
      out = await rpc('register_for_today');
      if (out && out.result === 'registered') {
        state.message = 'You’re in for today ✅';
        try {
          if (typeof root.createNotification === 'function') {
            await root.createNotification('registration', '👤 New Registration', `${out.name} registered (signed in, auto-approved).`, { target: 'admin' });
          }
        } catch (_) {}
      } else if (out && out.result === 'already_registered') {
        state.message = 'You’re already on today’s list.';
      }
    } catch (err) { state.message = friendly(err); }
    state.busy = false;
    await refresh();
    await reloadApp();
    return out;
  }

  async function unregister() {
    if (state.busy) return null;
    if (typeof root.confirm === 'function' && !root.confirm('Take yourself off today’s list?')) return null;
    state.busy = true; state.message = ''; render();
    let out = null;
    try {
      out = await rpc('unregister_for_today');
      state.message = 'You’re off today’s list.';
    } catch (err) { state.message = friendly(err); }
    state.busy = false;
    await refresh();
    await reloadApp();
    return out;
  }

  // Admin: save today's open / lock time, or close / reopen now.
  async function adminSave(lockTime, openTime, forceClosed) {
    if (state.busy) return null;
    state.busy = true; state.message = ''; render();
    let out = null;
    try {
      const args = { p_lock_time: lockTime || null, p_open_time: openTime || null, p_force_closed: (forceClosed === undefined ? null : forceClosed) };
      out = await rpc('admin_set_registration_window', args);
      state.message = out.force_closed ? 'Registration is closed for today.'
        : `Saved: opens ${time12(out.open_time)}, locks ${time12(out.lock_time)}.`;
    } catch (err) { state.message = friendly(err); }
    state.busy = false;
    await refresh();
    if (typeof root.updateSettingsView === 'function') { try { root.updateSettingsView(); } catch (_) {} }
    if (typeof root.renderHome === 'function') { try { root.renderHome(); } catch (_) {} }
    return out;
  }
  function adminToggleClosed() {
    const s = state.status; if (!s) return null;
    return adminSave(null, null, !s.force_closed);
  }
  // Called by the existing admin "Save" / "Close Registration Now" buttons so the server window follows them.
  async function syncFromAdmin(openTime, cutoffTime, closed) {
    if (!state.available || !linked() || !(accounts().isAdmin && accounts().isAdmin())) return null;
    try {
      const out = await rpc('admin_set_registration_window',
        { p_lock_time: cutoffTime || null, p_open_time: openTime || null, p_force_closed: (closed === undefined ? null : !!closed) });
      state.message = '';
      await refresh();
      return out;
    } catch (err) { state.message = friendly(err); render(); return null; }
  }

  // Signed-in, linked golfers register through the server; everyone else keeps the old form.
  const canHandle = () => state.available && linked() && !!state.status;

  // ---- views ----------------------------------------------------------------------------------------------
  function msgHtml() { return state.message ? '<div class="award-empty" style="margin:6px 0;">' + esc(state.message) + '</div>' : ''; }

  // Scoped look for the home-screen card (matches the app's dark-green Live Play style). Injected once.
  const CSS = `
.mgc-reg{position:relative;margin:12px 0 14px;padding:18px;border-radius:24px;color:#f8fafc;
  background:radial-gradient(circle at top right,rgba(84,232,111,.20),transparent 45%),linear-gradient(180deg,rgba(15,30,44,.98),rgba(4,12,22,.98));
  border:1px solid rgba(84,232,111,.30);box-shadow:0 0 34px rgba(34,197,94,.12),inset 0 1px 0 rgba(255,255,255,.05);overflow:hidden}
.mgc-reg[data-state="locked"],.mgc-reg[data-state="closed"]{border-color:rgba(148,163,184,.24);box-shadow:inset 0 1px 0 rgba(255,255,255,.04);
  background:linear-gradient(180deg,rgba(15,30,44,.96),rgba(5,16,28,.98))}
.mgc-reg[data-state="not_open"]{border-color:rgba(245,158,11,.38);
  background:radial-gradient(circle at top right,rgba(245,158,11,.16),transparent 45%),linear-gradient(180deg,rgba(15,30,44,.98),rgba(4,12,22,.98))}
.mgc-reg-top{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.mgc-pill{display:inline-flex;align-items:center;gap:7px;padding:7px 12px;border-radius:999px;font-size:12px;font-weight:950;
  letter-spacing:.07em;text-transform:uppercase;background:rgba(34,197,94,.14);border:1px solid rgba(34,197,94,.32);color:#bbf7d0}
.mgc-pill .mgc-dot{width:8px;height:8px;border-radius:50%;background:#54e86f;box-shadow:0 0 0 0 rgba(84,232,111,.6);animation:mgcPulse 1.8s infinite}
.mgc-pill.amber{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.36);color:#fde68a}.mgc-pill.amber .mgc-dot{background:#f59e0b;animation:none}
.mgc-pill.grey{background:rgba(148,163,184,.12);border-color:rgba(148,163,184,.28);color:#cbd5e1}.mgc-pill.grey .mgc-dot{background:#94a3b8;animation:none}
.mgc-pill.red{background:rgba(239,68,68,.12);border-color:rgba(239,68,68,.32);color:#fecaca}.mgc-pill.red .mgc-dot{background:#ef4444;animation:none}
@keyframes mgcPulse{0%{box-shadow:0 0 0 0 rgba(84,232,111,.55)}70%{box-shadow:0 0 0 8px rgba(84,232,111,0)}100%{box-shadow:0 0 0 0 rgba(84,232,111,0)}}
.mgc-reg-date{font-size:12px;font-weight:800;color:#91a3b7;letter-spacing:.05em;text-transform:uppercase}
.mgc-reg-title{margin-top:12px;font-size:26px;line-height:1.05;font-weight:950;letter-spacing:.03em;text-transform:uppercase;color:#fff}
.mgc-reg-title span{display:block;color:#54e86f}
.mgc-reg[data-state="not_open"] .mgc-reg-title span{color:#fbbf24}.mgc-reg[data-state="locked"] .mgc-reg-title span,.mgc-reg[data-state="closed"] .mgc-reg-title span{color:#94a3b8}
.mgc-reg-sub{margin-top:6px;color:#a8b4c5;font-weight:800;font-size:14px}
.mgc-reg-clock{display:flex;align-items:baseline;gap:8px;margin-top:14px;padding:12px 14px;border-radius:16px;background:rgba(2,7,13,.55);border:1px solid rgba(148,163,184,.16)}
.mgc-reg-clock strong{white-space:nowrap;font-size:28px;font-weight:950;color:#fff;font-variant-numeric:tabular-nums}
.mgc-reg-clock small{color:#91a3b7;font-weight:800;font-size:13px}
.mgc-reg .btn{margin:14px 0 0;min-height:56px;font-size:17px;letter-spacing:.04em;text-transform:uppercase;border-radius:16px}
.mgc-reg .btn[disabled]{opacity:.55;box-shadow:none;cursor:not-allowed}
.mgc-reg .mgc-reg-out{background:transparent;color:#cbd5e1;border:1px solid rgba(148,163,184,.28);min-height:46px;font-size:14px}
.mgc-reg-msg{margin-top:10px;padding:10px 12px;border-radius:12px;background:rgba(84,232,111,.08);border:1px solid rgba(84,232,111,.20);color:#d1fae5;font-weight:800;font-size:14px}
@media (min-width:700px){.mgc-reg{padding:20px 22px}.mgc-reg-title{font-size:30px}
  .mgc-reg-body{display:grid;grid-template-columns:minmax(0,1fr) 260px;gap:16px;align-items:end}.mgc-reg .btn{margin-top:0}}
`;
  function ensureCss() {
    const d = root.document;
    if (!d || typeof d.createElement !== 'function' || !d.head || d.getElementById('mgc-reg-css')) return;
    const el = d.createElement('style'); el.id = 'mgc-reg-css'; el.textContent = CSS; d.head.appendChild(el);
  }

  function golferHtml() {
    if (!state.available || !linked() || !state.status) return '';
    const s = state.status;
    const st = uiState(s);
    const times = displayTimes(s);
    const dis = state.busy ? ' disabled' : '';
    const now = serverNow();
    const pill = (cls, text) => '<span class="mgc-pill ' + cls + '"><span class="mgc-dot"></span>' + esc(text) + '</span>';
    const always = (times.start && times.open)
      ? ('Golf starts at ' + esc(time12(times.start)) + '. Registration opens at ' + esc(time12(times.open)) + ' / closes at ' + esc(time12(times.start)) + '.')
      : '';
    let tag, title, sub = '', clock = '', button = '';
    if (s.registered) {
      const approved = s.status === 'approved', declined = s.status === 'declined';
      tag = declined ? pill('red', 'Declined') : pill(approved ? '' : 'amber', approved ? 'You’re in' : 'Pending');
      title = 'Today’s game<span>' + (declined ? 'Not this time' : approved ? 'You’re in ✅' : 'On the list') + '</span>';
      sub = declined ? 'The admin declined today’s registration.' : (approved ? 'Watch for your team assignment.' : 'You’re on the list. Waiting for admin approval.');
      if (st === 'open') clock = '<div class="mgc-reg-clock"><strong>' + esc(countdown(Date.parse(s.locks_at) - now)) + '</strong><small>until it closes at ' + esc(time12(times.start || s.lock_time)) + '</small></div>';
      if (s.can_unregister && (st === 'open' || st === 'not_open')) button = '<button class="btn mgc-reg-out"' + dis + ' onclick="MGCRegistration.unregister()">Can’t make it</button>';
      if (always && !sub) sub = always;
    } else if (st === 'open') {
      tag = pill('', 'Registration open');
      title = 'Today’s game<span>Spots open</span>';
      sub = always + ' ' + esc(countdown(Date.parse(s.locks_at) - now)) + ' left';
      clock = '<div class="mgc-reg-clock"><strong>' + esc(countdown(Date.parse(s.locks_at) - now)) + '</strong><small>left to sign up</small></div>';
      button = '<button class="btn btn-primary"' + dis + ' onclick="MGCRegistration.register()">Register to Play Today</button>';
    } else if (st === 'not_open') {
      tag = pill('amber', 'Opens ' + time12(times.open || s.open_time));
      title = 'Today’s game<span>Opens soon</span>';
      sub = always + ' Opens in ' + esc(countdown(Date.parse(s.opens_at) - now));
      clock = '<div class="mgc-reg-clock"><strong>' + esc(countdown(Date.parse(s.opens_at) - now)) + '</strong><small>until registration opens</small></div>';
      button = '<button class="btn btn-primary" disabled>Register to Play Today</button>';
    } else if (st === 'no_game') {
      tag = pill('grey', 'No game today');
      title = 'Next game<span>See times below</span>';
      sub = always || 'No game is scheduled.';
    } else if (st === 'closed') {
      tag = pill('grey', 'Closed');
      title = 'Today’s game<span>Registration closed</span>';
      sub = always + ' The admin closed registration today.';
    } else {
      tag = pill('grey', 'Closed');
      title = 'Today’s game<span>Registration closed</span>';
      sub = always || ('Registration closed at ' + esc(time12(times.start || s.lock_time)) + '.');
    }
    const msg = state.message ? '<div class="mgc-reg-msg">' + esc(state.message) + '</div>' : '';
    return '<div class="mgc-reg" id="mgc-register-card" data-state="' + esc(s.registered ? 'registered' : st) + '">' +
      '<div class="mgc-reg-top">' + tag + '<span class="mgc-reg-date">⛳ Cliffside · Golf starts ' + esc(time12(times.start || s.lock_time)) + ' ET</span></div>' +
      '<div class="mgc-reg-body"><div><div class="mgc-reg-title">' + title + '</div><div class="mgc-reg-sub">' + sub + '</div>' + clock + '</div>' +
      '<div>' + button + '</div></div>' + msg + '</div>';
  }

  // Admin: a status line under the existing "Registration Opens/Closes At" controls. Those existing
  // Save / Close buttons call syncFromAdmin(), so there is only one set of time boxes to learn.
  function adminHtml() {
    if (!state.available) return '';
    const isAdmin = linked() && accounts().isAdmin && accounts().isAdmin();
    if (!isAdmin) {
      return '<div class="award-empty" style="margin:8px 0;">Sign in with your admin email so the “Register to Play Today” button follows these times.</div>';
    }
    const s = state.status;
    if (!s) return '<div class="award-empty">Loading registration time...</div>';
    const st = liveState();
    const label = st === 'open' ? 'OPEN' : st === 'not_open' ? 'NOT OPEN YET' : st === 'closed' ? 'CLOSED BY ADMIN' : 'LOCKED';
    return '<div class="award-empty" id="mgc-admin-registration-card" data-state="' + esc(st) + '" style="margin:8px 0;">' +
      'Register button today: <strong>' + esc(label) + '</strong> · opens ' + esc(time12(s.open_time)) + ', locks ' + esc(time12(s.lock_time)) + ' (Eastern)' +
      '</div>' + msgHtml();
  }

  function render() {
    const d = root.document; if (!d) return;
    const set = (id, html) => { const el = d.getElementById(id); if (el) el.innerHTML = html; };
    ensureCss();
    set('mgc-register-today', golferHtml());
    set('mgc-admin-registration', adminHtml());
  }

  const api = {
    refresh, register, unregister, adminSave, adminToggleClosed, syncFromAdmin, canHandle, render, mirrorToApp,
    state: () => state,
    _html: { golfer: golferHtml, admin: adminHtml }, _util: { friendly, time12, countdown, liveState, isMissingFunction }
  };
  root.MGCRegistration = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
