/* Money Game Central — "Run the Game" (the admin area), navigation layer only.
   The admin panels, buttons and handlers are the existing ones in index.html; this file only
   drives which panel is showing, the header / back arrow, the fixed bottom bar, the home status
   card, and the Registration screen. It reads the schedule and calls the same MGCScheduler
   functions the old buttons called (setOverride). It never touches scoring, teams, or payouts. */
(function (root) {
  'use strict';
  const doc = root.document;

  const SCREENS = {
    dashboard: ['Run the Game', 'Money Game Central'],
    registration: ['Registration', 'Open it, close it, or let the schedule run it'],
    players: ['Players', 'Approve, add or remove'],
    teams: ['Teams & Captains', 'Everything for building today’s teams'],
    settings: ['Weekly Schedule', 'Tap the time to change it'],
    scores: ['Fix a Score', 'Corrects a saved score. Scoring rules stay the same'],
    announcements: ['Announcements', 'Shows on the home page and alerts phones'],
    finalize: ['Finalize Round', 'Posts today’s results to league history'],
    awards: ['Awards', 'Special awards for players'],
    profiles: ['Golfer Profiles', 'Who has signed in'],
    'league-records': ['History Editor', 'Past rounds'],
    statistics: ['Statistics', 'Averages and recent rounds'],
    log: ['Activity Log', 'What happened today'],
    alerts: ['Notifications', 'Test alerts and a system check'],
    backup: ['Backup & Restore', 'Save today’s game or get it back'],
    cleanup: ['Cleanup & Reset', 'Only for when something went wrong'],
    tools: ['Backup & Restore', 'Save today’s game or get it back']
  };
  const BAR = { dashboard: 1, registration: 1, players: 1, teams: 1, settings: 1 };

  const $ = id => doc && doc.getElementById(id);
  const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const MS = () => root.MGCScheduler || null;

  function activeTab() {
    const p = doc && doc.querySelector('#view-admin-dashboard .admin-panel.active');
    return p && p.id ? p.id.replace(/^admin-/, '') : 'dashboard';
  }

  // ---- navigation ------------------------------------------------------------------------------
  function go(tab) {
    if (typeof root.switchAdminTab === 'function') root.switchAdminTab(tab);
    if (root.scrollTo) { try { root.scrollTo(0, 0); } catch (_) {} }
  }
  function back() {
    const h = root.history;
    const st = h && h.state && h.state.mgc;
    if (root.MGCHistory && st && st.view === 'view-admin-dashboard' && ((st.adminTab && st.adminTab !== 'dashboard') || st.schedEdit)) {
      h.back();
      return;
    }
    go('dashboard');
  }
  // Before the dashboard is shown after the password: always start on the home screen.
  function resetHome() {
    if (!doc) return;
    doc.querySelectorAll('#view-admin-dashboard .admin-panel').forEach(p => p.classList.remove('active'));
    const home = $('admin-dashboard');
    if (home) home.classList.add('active');
    const sc = MS();
    if (sc && sc._mem) sc._mem.edit = null;
    sync('dashboard');
  }

  // ---- schedule text ---------------------------------------------------------------------------
  function enabledCards() {
    const sc = MS();
    const cards = sc && sc._mem && sc._mem.schedule && sc._mem.schedule.cards;
    return (cards || []).filter(c => c.enabled && c.days && c.days.length);
  }
  function scheduleLines() {
    const sc = MS();
    if (!sc) return ['Weekly times are loading…'];
    const cards = enabledCards();
    if (!cards.length) return ['No game days are turned on'];
    return cards.map(c => sc.formatRepeat(c.days) + ' · Opens ' + sc.time12(c.open) + ' · Golf ' + sc.time12(c.start));
  }

  // ---- home status card + tiles ----------------------------------------------------------------
  function refresh() {
    if (!doc || !$('rtg-status')) return;
    const sc = MS();
    let info = null;
    try { info = sc && sc.current ? sc.current() : null; } catch (_) { info = null; }
    if (info) {
      set('rtg-reg-state', info.state === 'open' ? 'OPEN' : 'CLOSED');
      set('rtg-reg-mode', info.override ? 'By hand' : 'Automatic');
      set('rtg-reg-line', sc.golferLine(info));
      set('rtg-tile-reg', info.state === 'open' ? 'Open now' : 'Closed now');
    }
    const lines = scheduleLines();
    const line = $('rtg-sched-line');
    if (line) line.innerHTML = '📅 ' + lines.map(esc).join('<br>');
    const n = parseInt(($('command-pending-count') || {}).textContent, 10) || 0;
    const badge = $('rtg-badge-pending');
    if (badge) { badge.textContent = n; badge.style.display = n > 0 ? 'flex' : 'none'; }
    if (activeTab() === 'registration') renderRegistration();
  }

  // ---- registration screen (open / close / back to automatic) ------------------------------------
  function renderRegistration() {
    const host = $('rtg-registration-card');
    const sc = MS();
    if (!host || !sc) return;
    const info = sc.current();
    const open = info.state === 'open';
    const ov = info.override;
    const btn = (mode, label, on) =>
      '<button type="button" class="rtg-pick' + (on ? ' on' : '') + '" data-rtg-reg="' + mode + '" onclick="MGCRunGame.reg(\'' + mode + '\')">' + label + '</button>';
    host.innerHTML =
      '<div class="rtg-status-top"><div class="rtg-big">' + (open ? 'OPEN' : 'CLOSED') + '</div>' +
      '<span class="rtg-pill">' + (ov ? 'By hand' : 'Automatic') + '</span></div>' +
      '<div class="rtg-reg-line">' + esc(sc.golferLine(info)) + '</div>' +
      btn('open', '🔓 Open registration now', ov === 'open') +
      btn('closed', '🔒 Close registration now', ov === 'closed') +
      btn('automatic', '⏰ Back to the automatic schedule', !ov) +
      '<p class="rtg-help">Automatic follows the Weekly Schedule: it opens at the open time and closes by itself at golf start. Opening or closing by hand wins for today until you tap automatic again.</p>' +
      '<div class="rtg-reg-msg" id="rtg-reg-msg"></div>';
  }
  async function reg(mode) {
    const sc = MS();
    if (!sc) return;
    const msg = () => $('rtg-reg-msg');
    try {
      await sc.setOverride(mode);
      refresh();
    } catch (err) {
      const el = msg();
      if (el) el.textContent = (err && err.message) || 'That did not save.';
    }
  }

  // ---- Set times: opens the real scheduler editor right here -------------------------------------
  function setTimes() {
    go('settings');
    if (enabledCards().length === 1) {
      const b = doc && doc.querySelector('#mgc-weekly-scheduler [data-edit]');
      if (b && b.click) b.click();
    }
  }

  // ---- header, back arrow, bottom bar ------------------------------------------------------------
  function sync(tab) {
    if (!doc) return;
    const key = SCREENS[tab] ? tab : activeTab();
    const s = SCREENS[key] || SCREENS.dashboard;
    const home = key === 'dashboard';
    const t = $('rtg-title'), sub = $('rtg-sub'), bk = $('rtg-back'), logo = $('rtg-logo'), head = $('rtg-header');
    if (t) t.textContent = home ? s[0].toUpperCase() : s[0];
    if (sub) sub.textContent = s[1];
    if (bk) bk.style.display = home ? 'none' : '';
    if (logo) logo.style.display = home ? '' : 'none';
    if (head && head.classList) head.classList.toggle('is-inner', !home);
    const barKey = key === 'tools' ? 'backup' : key;
    doc.querySelectorAll('#rtg-nav [data-rtg-nav]').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-rtg-nav') === barKey);
    });
    refresh();
  }

  // ---- history: the schedule editor counts as one step, so Back closes it first -------------------
  function wireScheduleHistory() {
    if (!doc || doc.__rtgWired) return;
    doc.__rtgWired = true;
    // The scheduler re-draws its card on every tap, so note where the tap landed first (capture),
    // then look at the result after the scheduler has handled it (bubble).
    let inSched = false;
    doc.addEventListener('click', ev => {
      inSched = !!(ev.target && ev.target.closest && ev.target.closest('#mgc-weekly-scheduler'));
    }, true);
    doc.addEventListener('click', () => {
      if (!inSched) return;
      inSched = false;
      const sc = MS();
      const h = root.history;
      const rec = h && h.state && h.state.mgc;
      const editing = !!(sc && sc._mem && sc._mem.edit);
      if (editing && !(rec && rec.schedEdit)) {
        if (root.MGCHistory && root.MGCHistory._publish) root.MGCHistory._publish('push');
      } else if (!editing && rec && rec.schedEdit && h && h.back) {
        h.back();
      }
    });
    const mount = $('mgc-weekly-scheduler');
    if (mount && root.MutationObserver) {
      new root.MutationObserver(() => refresh()).observe(mount, { childList: true });
    }
  }

  function start() {
    wireScheduleHistory();
    refresh();
    if (root.setInterval) root.setInterval(() => {
      const v = $('view-admin-dashboard');
      if (v && !v.classList.contains('hidden')) refresh();
    }, 30000);
  }

  const api = { go, back, sync, refresh, resetHome, setTimes, reg, renderRegistration, scheduleLines, SCREENS, BAR };
  root.MGCRunGame = api;
  if (doc) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
  }
})(typeof window !== 'undefined' ? window : globalThis);
