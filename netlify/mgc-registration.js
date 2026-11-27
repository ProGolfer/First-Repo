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

  // Keep the existing screens (home card, admin settings) showing the server's times for signed-in golfers.
  function mirrorToApp() {
    const s = state.status; const app = root.appState;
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
    state.busy = true; state.message = ''; render();
    let out = null;
    try {
      out = await rpc('register_for_today');
      if (out && out.result === 'registered') {
        state.message = 'You’re registered for today. The admin will confirm you.';
        try {
          if (typeof root.createNotification === 'function') {
            await root.createNotification('registration', '👤 New Registration', `${out.name} is waiting for approval.`, { target: 'admin' });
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

  function golferHtml() {
    if (!state.available || !linked() || !state.status) return '';
    const s = state.status;
    const st = liveState();
    const dis = state.busy ? ' disabled' : '';
    const now = serverNow();
    let line = '', button = '';
    if (s.registered) {
      const statusText = s.status === 'approved' ? 'You’re confirmed for today ✅' : (s.status === 'declined' ? 'The admin declined today’s registration.' : 'You’re registered ✅ Waiting for admin approval.');
      line = '<strong>' + esc(statusText) + '</strong>';
      if (st === 'open') line += '<br><small>Registration locks at ' + esc(time12(s.lock_time)) + ' (' + esc(countdown(Date.parse(s.locks_at) - now)) + ' left)</small>';
      if (s.can_unregister && (st === 'open' || st === 'not_open')) button = '<button class="btn btn-back" style="width:auto;margin:0;"' + dis + ' onclick="MGCRegistration.unregister()">Can’t make it</button>';
    } else if (st === 'open') {
      line = '<strong>Registration is open</strong><br><small>Locks at ' + esc(time12(s.lock_time)) + ' · ' + esc(countdown(Date.parse(s.locks_at) - now)) + ' left</small>';
      button = '<button class="btn btn-primary" style="width:auto;margin:0;"' + dis + ' onclick="MGCRegistration.register()">Register to Play Today</button>';
    } else if (st === 'not_open') {
      line = '<strong>Registration opens at ' + esc(time12(s.open_time)) + '</strong><br><small>Opens in ' + esc(countdown(Date.parse(s.opens_at) - now)) + ' · locks at ' + esc(time12(s.lock_time)) + '</small>';
      button = '<button class="btn btn-primary" style="width:auto;margin:0;" disabled>Register to Play Today</button>';
    } else if (st === 'closed') {
      line = '<strong>Registration is closed for today</strong><br><small>The admin closed it early.</small>';
    } else {
      line = '<strong>Registration is locked</strong><br><small>It locked at ' + esc(time12(s.lock_time)) + '.</small>';
    }
    return '<div class="dashboard-panel" id="mgc-register-card" data-state="' + esc(s.registered ? 'registered' : st) + '" style="display:flex;gap:10px;align-items:center;justify-content:space-between;margin:10px 0;">' +
      '<span>' + line + '</span>' + button + '</div>' + msgHtml();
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
