/* Money Game Central — today's captains (Phase 4).
 *
 * Admin: a captain picker for today in Admin -> Teams (one dropdown per team, from today's list). It saves through
 * the server (admin_assign_captain), which makes the same changes the existing captain screens make
 * (players.is_captain, players.team, teams.captain_id), so captain QR codes, drafting and live scoring work as before.
 * Golfer: a small "You're captain of Team N today" card on the home screen.
 * Scorekeeping is NOT changed here (that is Phase 5). Hides itself if the database functions are not installed.
 */
(function (root) {
  'use strict';

  const state = { available: true, board: null, mine: null, busy: false, message: '' };

  const esc = v => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  const FRIENDLY = {
    not_admin: 'Only league admins can do that.',
    team_not_found: 'That team was not found. Refresh and try again.',
    not_on_todays_list: 'That golfer is not on today’s list.',
    player_declined: 'That golfer was declined today.',
    not_signed_in: 'Please sign in first.'
  };
  function friendly(err) {
    const msg = String((err && err.message) || err || '');
    for (const k of Object.keys(FRIENDLY)) if (new RegExp('\\b' + k + '\\b').test(msg)) return FRIENDLY[k];
    return 'Something went wrong. Please try again.';
  }
  function isMissingFunction(err) {
    const msg = String((err && err.message) || '');
    return !!err && (err.code === 'PGRST202' || err.code === '42883' || /could not find the function|schema cache/i.test(msg));
  }
  const client = () => root.supabaseClient;
  async function rpc(name, args) {
    const { data, error } = await client().rpc(name, args || {});
    if (error) throw error;
    return data;
  }
  const accounts = () => root.MGCAccounts;
  const linked = () => !!(accounts() && accounts().isLinked && accounts().isLinked());
  const isAdmin = () => linked() && !!(accounts().isAdmin && accounts().isAdmin());

  // Only show the teams the app is using today (Auto/Manual team count), when the app can tell us.
  function activeTeams(teams) {
    try {
      if (typeof root.getActiveTeams === 'function') {
        const ids = new Set(root.getActiveTeams().map(t => String(t.id)));
        if (ids.size) return teams.filter(t => ids.has(String(t.team_id)));
      }
    } catch (_) {}
    return teams;
  }

  async function refresh() {
    if (!state.available || !client()) return render();
    if (!linked()) { state.mine = null; state.board = null; return render(); }
    try {
      state.mine = await rpc('my_captain_today');
      state.board = isAdmin() ? await rpc('admin_captain_board') : null;
    } catch (err) {
      if (isMissingFunction(err)) { state.available = false; state.mine = null; state.board = null; }
      else state.message = friendly(err);
    }
    render();
    return state.board;
  }

  async function reloadApp() {
    try { if (typeof root.loadAllData === 'function') await root.loadAllData(); } catch (_) {}
    for (const fn of ['renderAdminTeams', 'renderAdminPlayers', 'renderCaptainQRList', 'renderHome']) {
      try { if (typeof root[fn] === 'function') root[fn](); } catch (_) {}
    }
  }

  // teamId: teams.id; rowId: today's players.id, or '' to clear the captain
  async function assign(teamId, rowId) {
    if (state.busy || !state.board) return null;
    const team = state.board.teams.find(t => String(t.team_id) === String(teamId));
    const player = rowId ? state.board.roster.find(p => String(p.row_id) === String(rowId)) : null;
    if (!team) return null;
    const q = player
      ? 'Make ' + player.name + ' captain of ' + team.team_name + ' for today?' + (team.captain_name && team.captain_name !== player.name ? ' ' + team.captain_name + ' stays on the team as a player.' : '')
      : 'Clear the captain of ' + team.team_name + ' for today?';
    if (typeof root.confirm === 'function' && !root.confirm(q)) { render(); return null; }
    state.busy = true; state.message = ''; render();
    let out = null;
    try {
      out = await rpc('admin_assign_captain', { p_team_id: Number(teamId), p_player_row_id: rowId || null });
      state.board = out;
      state.message = player ? player.name + ' is captain of ' + team.team_name + ' today.' : team.team_name + ' has no captain now.';
      try {
        if (typeof root.recordActivity === 'function') {
          await root.recordActivity('team', 'Admin Captain Assignment', state.message, { icon: '👑', actor: 'Admin' });
        }
      } catch (_) {}
    } catch (err) { state.message = friendly(err); }
    state.busy = false;
    await reloadApp();
    await refresh();
    return out;
  }

  // ---- views ----------------------------------------------------------------------------------------------
  const msgHtml = () => (state.message ? '<div class="award-empty" style="margin:6px 0;">' + esc(state.message) + '</div>' : '');

  function golferHtml() {
    if (!state.available || !linked() || !state.mine || !state.mine.is_captain) return '';
    return '<div class="dashboard-panel" id="mgc-captain-card" style="margin:10px 0;"><strong>👑 You’re captain of ' + esc(state.mine.team_name) + ' today.</strong></div>';
  }

  function adminHtml() {
    if (!state.available) return '';
    if (!isAdmin()) return '<div class="award-empty" style="margin:8px 0;">Sign in with your admin email to pick today’s captains here.</div>';
    const b = state.board;
    if (!b) return '<div class="award-empty">Loading today’s captains...</div>';
    const dis = state.busy ? ' disabled' : '';
    const roster = b.roster || [];
    const teams = activeTeams(b.teams || []);
    const rows = teams.map(t => {
      const opts = ['<option value="">— No captain —</option>'].concat(roster.map(p =>
        '<option value="' + esc(p.row_id) + '"' + (String(p.row_id) === String(t.captain_row_id || '') ? ' selected' : '') + '>' +
        esc(p.name) + (p.status === 'pending' ? ' (pending)' : '') + (p.is_captain && String(p.row_id) !== String(t.captain_row_id || '') ? ' (captain elsewhere)' : '') + '</option>')).join('');
      return '<div class="avg-line" style="display:grid;grid-template-columns:1fr 2fr;gap:8px;align-items:center;">' +
        '<span><strong>' + esc(t.team_name) + '</strong></span>' +
        '<select id="mgc-captain-' + esc(t.team_id) + '"' + dis + ' onchange="MGCCaptains.assign(' + Number(t.team_id) + ', this.value)">' + opts + '</select></div>';
    }).join('');
    return '<div class="dashboard-panel" id="mgc-admin-captains-card" style="margin:10px 0;"><h3>👑 Today’s captains</h3>' +
      (roster.length ? '' : '<div class="award-empty">No one is on today’s list yet.</div>') + rows + msgHtml() + '</div>';
  }

  function render() {
    const d = root.document; if (!d) return;
    const set = (id, html) => { const el = d.getElementById(id); if (el) el.innerHTML = html; };
    set('mgc-captain-today', golferHtml());
    set('mgc-admin-captains', adminHtml());
  }

  const api = { refresh, assign, render, state: () => state, _html: { golfer: golferHtml, admin: adminHtml }, _util: { friendly, isMissingFunction } };
  root.MGCCaptains = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
