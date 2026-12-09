/* Money Game Central — assistant panel + page adapters (MGC-18).
 * Connects the router in mgc-assistant.js to the app:
 *   - reads: appState, league history, today's teams/scores, the schedule (no new database tables needed)
 *   - admin writes: ONLY through the existing save paths, and only after Confirm:
 *       announcements  -> the Run the Game announcement form + saveAnnouncement()
 *       hole scores    -> the Run the Game "Score corrections" editor + saveAdminScoreCorrection()
 *       co-admins      -> the existing admin_set_admin() server function (signed-in owner)
 *   - audit: server log_admin_action() when the pending migration is applied; otherwise saved on this device
 *     (and in the app's activity timeline). In Demo mode everything goes to the fake in-browser database.
 * Never prints keys or the admin password. Never changes scoring code.
 */
(function (root) {
  'use strict';
  const Core = root.MGCAssistantCore;
  if (!Core || !root.document) return;
  const doc = root.document;
  const esc = Core.esc;
  const fn = n => (typeof root[n] === 'function' ? root[n] : null);
  const app = () => { try { return root.appState || appState; } catch (_) { return null; } };   // eslint-disable-line no-undef
  const demoOn = () => !!(root.MGCDemo && root.MGCDemo.active);
  const client = () => root.supabaseClient;
  const LOCAL_AUDIT = 'mgc_assistant_audit_v1';
  const SESSION_ADMIN = 'mgc_assistant_admin_session';
  const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

  // ------------------------------------------------------------------------------------------- who is asking
  // The password login keeps working exactly as before; we only note that this tab unlocked Run the Game.
  function wrapAdminLogin() {
    const orig = fn('adminLogin');
    if (!orig || orig.__asst) return;
    const w = function () {
      const r = orig.apply(this, arguments);
      try { const d = doc.getElementById('view-admin-dashboard'); if (d && !d.classList.contains('hidden')) root.sessionStorage.setItem(SESSION_ADMIN, '1'); } catch (_) {}
      return r;
    };
    w.__asst = true; root.adminLogin = w;
  }
  let ownerCache = null;   // { at, value }
  async function refreshOwner() {
    if (demoOn()) return;
    const acc = root.MGCAccounts;
    if (!(acc && acc.isAdmin && acc.isAdmin())) { ownerCache = { value: false, rule: 'not signed-in admin' }; return; }
    try {
      const r = await client().rpc('is_league_owner');
      if (r && !r.error) { ownerCache = { value: !!r.data, rule: 'server' }; return; }
    } catch (_) {}
    // Migration not applied yet: the server today lets ANY signed-in admin manage admins.
    ownerCache = { value: true, rule: 'any signed-in admin (owner-only rule not applied yet)' };
  }
  function demoCoadmins() { try { return (demoDb().tables.assistant_coadmins || []); } catch (_) { return []; } }
  function demoDb() { return root.MGCDemo._db(); }
  function role() {
    const a = app();
    if (demoOn()) {
      const pid = root.localStorage.getItem('gmg_player_id');
      if (!pid) return { isAdmin: true, isOwner: true, actor: 'Gabe (demo league admin)', verified: true, mode: 'demo-owner' };
      const p = a && a.players.find(x => String(x.id) === String(pid));
      const name = (p && p.name) || root.localStorage.getItem('gmg_player_name') || 'Golfer';
      const co = demoCoadmins().find(c => (p && p.league_player_id && String(c.league_player_id) === String(p.league_player_id)) || Core.norm(c.name) === Core.norm(name));
      return co ? { isAdmin: true, isOwner: false, actor: name, verified: true, mode: 'demo-coadmin' } : { isAdmin: false, isOwner: false, actor: name, verified: false, mode: 'golfer' };
    }
    const acc = root.MGCAccounts;
    if (acc && acc.isAdmin && acc.isAdmin()) return { isAdmin: true, isOwner: !!(ownerCache && ownerCache.value), actor: acc.accountName() || 'Admin', verified: true, mode: 'signed-in' };
    let pw = false;
    try { pw = root.sessionStorage.getItem(SESSION_ADMIN) === '1' || (fn('isAdminDevice') && root.isAdminDevice()); } catch (_) {}
    if (pw) return { isAdmin: true, isOwner: false, actor: 'Admin (password login)', verified: false, mode: 'password' };
    const me = root.localStorage.getItem('gmg_player_name');
    return { isAdmin: false, isOwner: false, actor: me || 'Guest', verified: false, mode: me ? 'golfer' : 'guest' };
  }

  // ------------------------------------------------------------------------------------------- reads
  function golfers() {
    const a = app(); if (!a) return [];
    const out = (a.leaguePlayers || []).filter(p => p && p.name).map(p => ({ id: p.id, name: p.name, league: true }));
    const have = new Set(out.map(g => Core.norm(g.name)));
    (a.players || []).filter(p => p.status === 'approved' && p.name && !have.has(Core.norm(p.name))).forEach(p => out.push({ id: p.league_player_id || p.id, name: p.name, todayOnly: true }));
    return out;
  }
  function todayPlayers() {
    const a = app(); if (!a) return [];
    return (a.players || []).filter(p => p.status === 'approved').map(p => ({ id: p.id, name: p.name, team: p.team, league_player_id: p.league_player_id }));
  }
  const isWin = r => !(fn('historyRowIsPush') && root.historyRowIsPush(r)) && (r.won === true || r.is_winner === true || num(r.place || r.finish || r.position) === 1 || String(r.result || '').toLowerCase() === 'win');
  function stats(g) {
    const a = app(); if (!a) return null;
    const player = (a.leaguePlayers || []).find(p => String(p.id) === String(g.id)) || { id: g.id, name: g.name };
    const m = fn('hallCareerMetrics') ? root.hallCareerMetrics(player) : null;
    if (!m) return null;
    const season = fn('currentLeagueSeason') ? root.currentLeagueSeason() : String(new Date().getFullYear());
    const date = r => r.game_date || r.date || r.created_at || '';
    const inSeason = r => (r.season != null ? String(r.season) === season : String(date(r)).slice(0, 4) === season);
    const seasonRows = m.rows.filter(inSeason);
    const recent = m.rows.slice().sort((x, y) => String(date(y)).localeCompare(String(date(x)))).slice(0, 5).map(r => {
      const d = date(r); const dt = d ? new Date(String(d).length === 10 ? d + 'T12:00:00' : d) : null;
      const strokes = fn('historyStrokeScore') ? root.historyStrokeScore(r) : num(r.round_score);
      const pts = fn('historyPointScore') ? root.historyPointScore(r) : num(r.points);
      const place = num(r.place || r.finish || r.position);
      const money = num(r.money_won || r.winnings || r.payout);
      const push = fn('historyRowIsPush') && root.historyRowIsPush(r);
      const day = dt ? dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'Round';
      return { date: d, strokes, points: pts, place, money, push, win: isWin(r),
        label: day + ' · ' + (strokes ? strokes + ' strokes · ' : '') + pts + ' pts · ' + (push ? 'push' : (place ? 'finish #' + place : 'played')) + (money ? ' · $' + money.toFixed(money % 1 ? 2 : 0) : '') };
    });
    return {
      season, rounds: m.games, seasonRounds: seasonRows.length, seasonWins: seasonRows.filter(isWin).length, careerWins: m.wins,
      average: m.average ? Number(m.average.toFixed(1)) : null, bestRound: m.bestRound, bestPoints: m.bestPoints,
      money: m.moneyWon, frontWins: m.frontWins, backWins: m.backWins, recent
    };
  }
  function teamName(id) { return fn('getTeamName') ? root.getTeamName(id) : 'Team ' + id; }
  function todayTeams() {
    const a = app(); if (!a || !fn('getActiveTeams')) return [];
    return root.getActiveTeams().map(t => {
      const ps = a.players.filter(p => p.status === 'approved' && String(p.team) === String(t.id));
      const cap = ps.find(p => fn('isCaptainPlayer') ? root.isCaptainPlayer(p) : p.is_captain);
      return { id: t.id, name: teamName(t.id), captain: cap ? cap.name : '', members: ps.map(p => p.name) };
    }).filter(t => t.members.length);
  }
  function teamOf(g) {
    const p = todayPlayers().find(x => String(x.id) === String(g.id) || String(x.league_player_id || '') === String(g.id) || Core.norm(x.name) === Core.norm(g.name));
    if (!p || !p.team) return null;
    return todayTeams().find(t => String(t.id) === String(p.team)) || null;
  }
  function todayScores() {
    if (!fn('getTeamScoreRows')) return [];
    return root.getTeamScoreRows().map(r => ({ team: teamName(r.team.id), front: num(r.front), back: num(r.back), total: num(r.total), submitted: !!r.submitted }))
      .sort((x, y) => y.total - x.total);
  }
  function schedule() {
    const S = root.MGCScheduler; if (!S || !S.current) return null;
    try { return { text: S.golferLine(S.current()) }; } catch (_) { return null; }
  }
  function holeRead(teamId, hole) {
    const info = root.getHoleInfo(hole);
    const data = root.loadTeamLiveScore(teamId);
    const saved = data.scores[String(hole)];
    return { submitted: !!(saved && saved.submittedAt), playerScores: Object.assign({}, (saved && saved.playerScores) || {}), par: info.par, teamName: teamName(teamId) };
  }

  // ------------------------------------------------------------------------------------------- existing save paths
  // Some existing admin functions finish their sync in the background and alert() afterwards; wait for that inside quietly().
  const linger = (ms = 1500) => new Promise(r => setTimeout(r, ms));
  async function quietly(work) {
    const realAlert = root.alert;
    const said = [];
    root.alert = m => { said.push(String(m)); };
    try { return { value: await work(), said }; } finally { root.alert = realAlert; }
  }
  async function postAnnouncement({ title, message, notify }) {
    const set = (id, v, prop) => { const el = doc.getElementById(id); if (!el) throw new Error('The announcement form is missing.'); el[prop || 'value'] = v; return el; };
    const t = set('announcement-title-input', title); delete t.dataset.editId;   // always a NEW announcement
    set('announcement-message-input', message);
    set('announcement-priority-input', 'normal');
    try { set('announcement-expires-input', ''); } catch (_) {}
    set('announcement-notify-input', !!notify, 'checked');
    await root.saveAnnouncement();
    const st = (doc.getElementById('announcement-save-status') || {}).textContent || '';
    if (!/published/i.test(st)) throw new Error(st.replace(/^Could not save announcement:\s*/, '') || 'The announcement was not saved.');
  }
  async function setHoleScore({ teamId, hole, playerId, strokes }) {
    const team = doc.getElementById('score-admin-team'), holeSel = doc.getElementById('score-admin-hole');
    if (!team || !holeSel) throw new Error('The score-correction screen is missing.');
    root.populateScoreManagementSelectors();
    team.value = String(teamId); holeSel.value = String(hole);
    root.renderScoreManagement();                        // loads every teammate's saved score for that hole
    const input = doc.getElementById('admin-score-' + playerId);
    if (!input) throw new Error('That golfer is not on the score-correction list.');
    input.value = String(strokes);
    root.previewAdminScorePoints();
    const r = await quietly(() => root.saveAdminScoreCorrection());
    const after = holeRead(teamId, hole).playerScores[playerId];
    if (Number(after) !== Number(strokes)) throw new Error(r.said.join(' ') || 'The score was not saved.');
  }

  // ------------------------------------------------------------------------------------------- backends
  function readLocalAudit() { try { return JSON.parse(root.localStorage.getItem(LOCAL_AUDIT) || '[]'); } catch (_) { return []; } }
  function writeLocalAudit(list) { try { root.localStorage.setItem(LOCAL_AUDIT, JSON.stringify(list.slice(0, 300))); } catch (_) {} }
  const toRow = e => ({ action: e.action, subject: e.subject, detail: e.detail, before: e.before, after: e.after, actor: e.actor, verified: e.verified, at: e.at });

  const demoBackend = {
    async logAction(e) {
      const r = await client().from('assistant_audit_log').insert([{ action: e.action, subject_name: e.subject, detail: e.detail, before_value: e.before, after_value: e.after, actor_label: e.actor, verified: e.verified, team_id: e.teamId, golf_date: e.golfDate, source: 'assistant' }]).select('*').single();
      if (r.error) throw r.error;
      return { where: 'demo database', id: r.data.id };
    },
    async listActions(limit) {
      const r = await client().from('assistant_audit_log').select('*').order('created_at', { ascending: false }).limit(limit || 30);
      return { where: 'demo database', rows: (r.data || []).map(x => ({ action: x.action, subject: x.subject_name, detail: x.detail, before: x.before_value, after: x.after_value, actor: x.actor_label, verified: x.verified, at: x.created_at })) };
    },
    async adminCandidates() {
      const co = demoCoadmins();
      return golfers().map(g => ({ id: g.id, name: g.name, linked: true, isOwner: false, isAdmin: co.some(c => String(c.league_player_id) === String(g.id) || Core.norm(c.name) === Core.norm(g.name)) }));
    },
    async listAdmins() {
      return { rows: [{ name: 'Gabe (demo league admin)', isOwner: true }].concat(demoCoadmins().map(c => ({ id: c.league_player_id, name: c.name, isOwner: false, since: c.created_at }))), note: 'Demo: co-admins live in the fake database only.' };
    },
    async setAdmin(g, makeAdmin) {
      if (makeAdmin) { const r = await client().from('assistant_coadmins').insert([{ league_player_id: g.id, name: g.name }]); if (r.error) throw r.error; }
      else { const r = await client().from('assistant_coadmins').delete().eq('league_player_id', g.id); if (r.error) throw r.error; }
    }
  };

  const realBackend = {
    async logAction(e) {
      try {
        const r = await client().rpc('log_admin_action', { p_action: e.action, p_subject_name: e.subject, p_detail: e.detail || '', p_before: e.before, p_after: e.after, p_actor_label: e.actor, p_golf_date: e.golfDate, p_team_id: e.teamId ? Number(e.teamId) : null });
        if (r && !r.error) return { where: 'league audit log', id: r.data && r.data.id };
      } catch (_) {}
      // Server log not installed yet (or a read-only preview): keep it on this device and in the activity timeline.
      const list = readLocalAudit(); list.unshift(toRow(e)); writeLocalAudit(list);
      try { if (fn('recordActivity')) await root.recordActivity('system', 'Admin: ' + e.action.replace(/_/g, ' '), e.subject + ' — by ' + e.actor, { icon: '🛡️', actor: e.actor }); } catch (_) {}
      return { where: 'this device (server audit log not installed yet)' };
    },
    async listActions(limit) {
      const local = readLocalAudit();
      try {
        const r = await client().rpc('admin_recent_actions', { p_limit: limit || 30 });
        if (r && !r.error && Array.isArray(r.data)) {
          return { where: 'league audit log', rows: r.data.map(x => ({ action: x.action, subject: x.subject_name, detail: x.detail, before: x.before_value, after: x.after_value, actor: x.actor_label, verified: x.verified, at: x.created_at })) };
        }
      } catch (_) {}
      return { where: 'this device', rows: local.slice(0, limit || 30) };
    },
    async adminCandidates() {
      const r = await client().rpc('admin_list_profiles');
      if (r.error) throw new Error('Sign in with your admin email to manage co-admins.');
      return (r.data || []).map(x => ({ id: x.league_player_id, name: x.name, linked: !!x.linked, isAdmin: !!x.is_admin, isOwner: !!x.is_owner }));
    },
    async listAdmins() {
      try {
        const r = await client().rpc('admin_list_admins');
        if (r && !r.error) return { rows: (r.data || []).map(x => ({ id: x.league_player_id, name: x.name, isOwner: !!x.is_owner, since: x.admin_granted_at })) };
      } catch (_) {}
      try {
        const r = await client().rpc('admin_list_profiles');
        if (r && !r.error) return { rows: (r.data || []).filter(x => x.is_admin).map(x => ({ id: x.league_player_id, name: x.name, isOwner: false })), note: 'Owner flag shows after the assistant database update is installed.' };
      } catch (_) {}
      return { rows: [], note: 'Sign in with your admin email to see the admin list.' };
    },
    async setAdmin(g, makeAdmin) {
      const r = await client().rpc('admin_set_admin', { p_league_player_id: g.id, p_make_admin: !!makeAdmin });
      if (r.error) throw new Error((root.MGCAccounts && root.MGCAccounts._util && root.MGCAccounts._util.friendly) ? root.MGCAccounts._util.friendly(r.error) : (r.error.message || 'Not saved'));
    }
  };
  const backend = {
    logAction: e => (demoOn() ? demoBackend : realBackend).logAction(e),
    listActions: l => (demoOn() ? demoBackend : realBackend).listActions(l),
    adminCandidates: () => (demoOn() ? demoBackend : realBackend).adminCandidates(),
    listAdmins: () => (demoOn() ? demoBackend : realBackend).listAdmins(),
    setAdmin: (g, m) => (demoOn() ? demoBackend : realBackend).setAdmin(g, m)
  };

  // ------------------------------------------------------------------------------------------- admin reads (MGC-19)
  const S = () => root.MGCScheduler;
  function confirmAlways(work) {          // the Admin Assistant card WAS the confirmation; the old screens ask again
    const realConfirm = root.confirm;
    root.confirm = () => true;
    return quietly(work).finally(() => { root.confirm = realConfirm; });
  }
  const failed = said => said.find(m => /could not|error|failed|not found|select a|required|enter the/i.test(m));
  function announcementsList() {
    const a = app(); if (!a) return [];
    const expired = fn('isAnnouncementExpired');
    return (a.announcements || []).filter(x => !(expired && root.isAnnouncementExpired(x))).map(x => ({ id: x.id, title: x.title, message: x.message, priority: x.priority, created_at: x.created_at }));
  }
  function scheduleNow() { const s = S(); return s ? s.normalize(s._mem && s._mem.schedule) : null; }
  function scheduleState() {
    const s = S(); const i = s.current();
    return { state: i.state, automatic: i.automatic, override: i.override, ymd: i.ymd, openTime: i.openTime, startTime: i.startTime, hasGame: i.hasGame, dayLabel: i.dayLabel };
  }
  function allPlayers() { const a = app(); return a ? (a.players || []).filter(p => p && p.name).map(p => ({ id: p.id, name: p.name, status: p.status, team: p.team, is_captain: !!p.is_captain, league_player_id: p.league_player_id })) : []; }
  function teamsList() {
    const a = app(); if (!a || !fn('getActiveTeams')) return [];
    return root.getActiveTeams().map(t => ({ id: Number(t.team_number || t.id), rowId: t.id, name: teamName(t.id), captainId: t.captain_id || null, submitted: !!t.roster_submitted }));
  }
  const teamRow = n => { const t = teamsList().find(x => Number(x.id) === Number(n)); if (!t) throw new Error('There is no Team ' + n + ' today.'); return t.rowId; };
  function teamCount() {
    const a = app() || {};
    const num = fn('getActiveTeamCount') ? root.getActiveTeamCount() : (a.numTeams || 0);
    return { mode: a.teamMode === 'manual' ? 'manual' : 'auto', num, autoNum: fn('getAutoTeamCount') ? root.getAutoTeamCount() : num, submitted: !!a.teamsSubmitted };
  }
  const gameStarted = () => !!((app() || {}).settings || {}).game_started;
  function todayWeekday() { try { return S().weekdayKey(new Date()); } catch (_) { return null; } }

  // ------------------------------------------------------------------------------------------- admin writes: EXISTING save paths
  async function reloadAll() { try { if (fn('loadAllData')) await root.loadAllData(); } catch (_) {} ['renderHome', 'renderAdminPlayers', 'renderAdminTeams'].forEach(f => { try { if (fn(f)) root[f](); } catch (_) {} }); }
  async function editAnnouncement({ id, title, message, notify }) {
    if (!fn('loadAnnouncementIntoForm')) throw new Error('The announcement editor is missing.');
    root.loadAnnouncementIntoForm(id);                                    // same as tapping Edit on the Announcements screen
    const t = doc.getElementById('announcement-title-input'); if (!t || String(t.dataset.editId) !== String(id)) throw new Error('Could not open that announcement.');
    t.value = title; doc.getElementById('announcement-message-input').value = message;
    doc.getElementById('announcement-notify-input').checked = !!notify;
    await root.saveAnnouncement();
    const st = (doc.getElementById('announcement-save-status') || {}).textContent || '';
    if (!/updated/i.test(st)) throw new Error(st.replace(/^Could not save announcement:\s*/, '') || 'The announcement was not saved.');
  }
  async function pinAnnouncement({ id, pinned }) {
    const cur = announcementsList().find(a => String(a.id) === String(id));
    if (!cur) throw new Error('That announcement is gone.');
    if ((cur.priority === 'pinned') !== !!pinned) await quietly(() => root.toggleAnnouncementPinned(id));
    const now = announcementsList().find(a => String(a.id) === String(id));
    if (!now || (now.priority === 'pinned') !== !!pinned) throw new Error('The pin was not saved.');
  }
  async function deleteAnnouncementAct({ id }) {
    await confirmAlways(() => root.deleteAnnouncement(id));
    if (announcementsList().some(a => String(a.id) === String(id))) throw new Error('The announcement was not removed.');
  }
  async function saveSchedule(next) {
    const s = S(); if (!s) throw new Error('The scheduler is missing.');
    // On the live site the old screen's save needs the admin-password device flag; a signed-in admin uses the
    // same admin-only server save (save_weekly_schedule) directly. Previews and Demo never write remotely.
    const opts = s.remoteWritesAllowed() && role().verified && !s.isAdminClient() ? { forceRemote: true } : undefined;
    await s.save(s.normalize(next), opts);
    try { if (fn('updateSettingsView')) root.updateSettingsView(); if (fn('renderHome')) root.renderHome(); } catch (_) {}
  }
  async function setRegistration(mode) {
    const s = S(); const cur = s.normalize(s._mem.schedule);
    cur.override = mode === 'automatic' ? null : { date: s.ymdInEt(new Date()), mode };   // same as setOverride()
    await saveSchedule(cur);
    try { if (fn('renderAdminPlayers')) root.renderAdminPlayers(); } catch (_) {}
  }
  async function approvePlayer({ id }) {
    const r = await quietly(() => root.approve(id));
    const p = allPlayers().find(x => String(x.id) === String(id));
    if (!p || p.status !== 'approved') throw new Error(failed(r.said) || 'Not approved.');
  }
  async function removePlayer({ id }) {
    const r = await confirmAlways(() => root.deleteP(id));
    if (allPlayers().some(x => String(x.id) === String(id))) throw new Error(failed(r.said) || 'The golfer was not removed.');
  }
  async function addPlayer({ name, teamId, captain }) {
    const nameEl = doc.getElementById('admin-manual-player-name'), teamEl = doc.getElementById('admin-manual-player-team'), capEl = doc.getElementById('admin-manual-player-captain');
    if (!nameEl || !teamEl) throw new Error('The Add player form is missing.');
    if (fn('renderAdminManualPlayerTeams')) root.renderAdminManualPlayerTeams();
    nameEl.value = name;
    const row = teamId ? String(teamRow(teamId)) : '';
    if (row && !Array.from(teamEl.options || []).some(o => o.value === row)) { const o = doc.createElement('option'); o.value = row; o.textContent = teamName(row); teamEl.appendChild(o); }
    teamEl.value = row; if (capEl) capEl.checked = !!captain;
    const r = await quietly(() => root.adminAddPlayerManual());
    if (!allPlayers().some(p => Core.norm(p.name) === Core.norm(name))) throw new Error(failed(r.said) || 'The golfer was not added.');
  }
  async function directAssign(playerId, teamRowId, makeCaptain) {
    // (Team ids are the team numbers 1–5 in this app.) The Players screen reads two inputs per golfer. Use them if they are on screen; otherwise add hidden ones.
    const made = [];
    const ensure = (id, tag) => { let el = doc.getElementById(id); if (!el) { el = doc.createElement(tag); el.id = id; el.style.display = 'none'; doc.body.appendChild(el); made.push(el); } return el; };
    const teamEl = ensure('admin-direct-team-' + playerId, 'input'); const capEl = ensure('admin-direct-captain-' + playerId, 'input');
    if (capEl.tagName === 'INPUT') capEl.type = 'checkbox';
    if (teamEl.tagName === 'SELECT' && teamRowId != null && !Array.from(teamEl.options).some(o => o.value === String(teamRowId))) { const o = doc.createElement('option'); o.value = String(teamRowId); teamEl.appendChild(o); }
    teamEl.value = teamRowId == null ? '' : String(teamRowId); capEl.checked = !!makeCaptain;
    try { return await quietly(() => root.adminSaveDirectPlayerAssignment(playerId)); } finally { made.forEach(el => el.remove()); }
  }
  async function assignTeam({ playerId, teamId }) {
    const row = teamId == null ? null : teamRow(teamId);
    const r = await directAssign(playerId, row, false);
    const p = allPlayers().find(x => String(x.id) === String(playerId));
    if (!p || String(p.team || '') !== String(row || '')) throw new Error(failed(r.said) || 'The team change was not saved.');
  }
  async function setCaptain({ teamId, playerId }) {
    const row = teamRow(teamId);
    const C = root.MGCCaptains;
    if (!demoOn() && C && C.state && C.state().board) {                // signed-in admin on the live site: the Phase 4 server path
      await confirmAlways(() => C.assign(row, playerId || ''));
    } else if (playerId) {
      const r = await directAssign(playerId, row, true);
      if (failed(r.said)) throw new Error(failed(r.said));
    } else {
      const team = (app().teams || []).find(t => String(t.id) === String(row));
      const cap = team && team.captain_id;
      await quietly(() => root.setCaptain(row, ''));
      if (cap) await directAssign(cap, row, false);
    }
    await reloadAll();
    const t = (app().teams || []).find(x => String(x.id) === String(row));
    if (String((t && t.captain_id) || '') !== String(playerId || '')) throw new Error('The captain change was not saved.');
  }
  async function setTeamCount(c) {
    if (c === 'auto') { const r = await quietly(() => root.adminRestoreAutoTeamCount()); if (failed(r.said)) throw new Error(failed(r.said)); }
    else {
      const sel = doc.getElementById('admin-player-team-count'); if (!sel) throw new Error('The team-count control is missing.');
      sel.value = String(c);
      const r = await quietly(() => root.adminApplyPlayerTeamCount()); if (failed(r.said)) throw new Error(failed(r.said));
    }
    const now = teamCount();
    if (c !== 'auto' && Number(now.num) !== Number(c)) throw new Error('The team count was not saved.');
  }
  async function submitTeamsAct() { const r = await quietly(async () => { await root.submitTeams(); await linger(); }); if (failed(r.said)) throw new Error(failed(r.said)); await reloadAll(); }
  async function startGameAct() { const r = await quietly(async () => { await root.startGame(); await linger(); }); if (failed(r.said)) throw new Error(failed(r.said)); await reloadAll(); if (app().settings) app().settings.game_started = true; }
  async function endGameAct() { const r = await quietly(async () => { await root.endGame(); await linger(); }); if (failed(r.said)) throw new Error(failed(r.said)); await reloadAll(); if (app().settings) app().settings.game_started = false; }
  async function clearHole({ teamId, hole }) {
    const row = teamRow(teamId);
    const team = doc.getElementById('score-admin-team'), holeSel = doc.getElementById('score-admin-hole');
    if (!team || !holeSel) throw new Error('The score-correction screen is missing.');
    root.populateScoreManagementSelectors(); team.value = String(row); holeSel.value = String(hole);
    await confirmAlways(() => root.clearAdminHoleScore());
    if (holeRead(row, hole).submitted) throw new Error('The hole was not cleared.');
  }

  // ------------------------------------------------------------------------------------------- the two assistants
  const env = {
    golfers, todayPlayers, role, stats, teamOf, todayTeams, todayScores, schedule, backend,
    me: () => { const n = root.localStorage.getItem('gmg_player_name'); return n ? golfers().find(g => Core.norm(g.name) === Core.norm(n)) || null : null; },
    hole: { read: holeRead },
    points: (ps, par) => root.calculateHolePointsForScores(ps, par),     // read-only use of the scoring engine
    teamTotals: id => { const t = root.getTeamMoneyTotals(id); return { front: num(t.front), back: num(t.back), total: num(t.total) }; },
    todayKey: () => (fn('roundDateKey') ? root.roundDateKey() : null),
    actions: {}                                                          // the regular assistant has NO write actions
  };
  const publicAssistant = Core.createAssistant(Object.assign({}, env, { surface: 'public' }));
  const adminEnv = Object.assign({}, env, {
    surface: 'admin',
    adminHelpChips: () => (root.MGCAdminCommands ? root.MGCAdminCommands.HELP_CHIPS : []),
    admin: { announcements: announcementsList, schedule: scheduleNow, scheduleState, allPlayers, teams: teamsList, teamCount, gameStarted, todayWeekday },
    actions: {
      postAnnouncement, setHoleScore,
      editAnnouncement, pinAnnouncement, deleteAnnouncement: deleteAnnouncementAct, saveSchedule, setRegistration,
      approvePlayer, removePlayer, addPlayer, assignTeam, setCaptain, setTeamCount, submitTeams: submitTeamsAct,
      startGame: startGameAct, endGame: endGameAct, clearHole
    }
  });
  const adminAssistant = Core.createAssistant(adminEnv);
  if (root.MGCAdminCommands) root.MGCAdminCommands.install(adminAssistant, adminEnv);
  if (root.MGCAdminCommands) root.MGCAdminCommands.install(publicAssistant, env, { recognizeOnly: true });   // recognize only → redirect/refuse
  // AI slot: off on both. To connect later: MGCAssistant.assistant.setAiProvider(adapter) (same for .adminAssistant).
  if (root.MGC_ASSISTANT_AI && root.MGC_ASSISTANT_AI.adapter) { try { publicAssistant.setAiProvider(root.MGC_ASSISTANT_AI.adapter); adminAssistant.setAiProvider(root.MGC_ASSISTANT_AI.adapter); } catch (_) {} }
  const adminAllowed = () => { const r = role(); return !!(r.isAdmin && r.verified); };

  // ------------------------------------------------------------------------------------------- navigation
  function navigate(nav) {
    const t = nav.target;
    const q = d => fn('quickNavGo') && root.quickNavGo(d);
    switch (t) {
      case 'admin_assistant': return adminPanel.open(nav.text || undefined);
      case 'profile': return fn('openPlayerProfile') && root.openPlayerProfile(nav.id);
      case 'my_profile': return q('profile');
      case 'scorecard': return nav.id ? root.showPlayerScorecard(nav.id, 'view-home') : q('myteam');
      case 'leaderboard': return fn('showLeaderboard') ? root.showLeaderboard() : q('stats');
      case 'season': return q('season');
      case 'history': return q('history');
      case 'money': return q('money');
      case 'hall': return q('hall');
      case 'trophies': return q('trophies');
      case 'players': return q('players');
      case 'register': return q('register');
      case 'home': return q('home');
      case 'notifications': return q('notifications');
      case 'admin': return q('admin');
      case 'rtg_registration': q('admin'); return setTimeout(() => root.MGCRunGame && root.MGCRunGame.go && root.MGCRunGame.go('registration'), 80);
      default: return null;
    }
  }

  // ------------------------------------------------------------------------------------------- UI (two panels, one engine)
  const CSS = `
.mgc-asst-fab{position:fixed;bottom:86px;z-index:2147482000;height:58px;border:0;box-shadow:0 8px 24px rgba(0,0,0,.45)}
#mgc-asst-fab{right:14px;width:58px;border-radius:50%;background:linear-gradient(135deg,#22c55e,#0ea5e9);color:#04121f;font:900 26px system-ui}
#mgc-admin-asst-fab{right:82px;border-radius:29px;padding:0 16px 0 12px;background:linear-gradient(135deg,#fbbf24,#f97316);color:#1c0f02;font:900 15px system-ui;display:none;align-items:center;gap:6px;border:2px solid #fde68a}
#mgc-admin-asst-fab.show{display:flex}
#mgc-admin-asst-fab span{font-size:22px}
.mgc-asst-panel{position:fixed;inset:0;z-index:2147482500;display:none;flex-direction:column;background:#07111f;color:#e8f0fa;font:600 15px/1.4 system-ui,-apple-system,sans-serif}
.mgc-asst-panel.open{display:flex}
body.mgc-demo .mgc-asst-panel{top:62px}
.mgc-asst-panel header{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid #1e2d44;background:#0b1a2d}
.mgc-asst-panel header b{font:900 17px system-ui;flex:1}
.mgc-asst-panel header small{display:block;color:#8aa0bb;font-weight:700;font-size:12px}
.mgc-asst-panel header button{border:0;background:#16263d;color:#e8f0fa;border-radius:10px;padding:9px 12px;font:800 14px system-ui}
.mgc-asst-panel .demo-as{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px 12px;background:#1b1240;border-bottom:1px solid #3b2a7a;font:800 12px system-ui;color:#d8ccff}
.mgc-asst-panel .demo-as button{border:1px solid #6d5bd0;background:#2a1d5e;color:#fff;border-radius:999px;padding:6px 10px;font:800 12px system-ui}
.mgc-asst-panel .demo-as button.on{background:#a78bfa;color:#160d33}
.mgc-asst-panel .log{flex:1;overflow:auto;padding:12px 12px 4px}
.mgc-asst-panel .msg{max-width:88%;margin:6px 0;padding:10px 12px;border-radius:16px;white-space:pre-wrap;word-wrap:break-word}
.mgc-asst-panel .me{margin-left:auto;background:#1d4ed8;color:#fff;border-bottom-right-radius:4px}
.mgc-asst-panel .bot{background:#12233a;border:1px solid #1f3552;border-bottom-left-radius:4px}
.mgc-asst-panel .bot.refused{border-color:#b45309;background:#2a1a08}
.mgc-asst-panel .bot.redirect{border-color:#f59e0b;background:#2a1d06}
.mgc-asst-panel .bot.done{border-color:#15803d}
.mgc-asst-panel .chips{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px}
.mgc-asst-panel .chips button{border:1px solid #2b4566;background:#0f1d31;color:#bfe3ff;border-radius:999px;padding:8px 12px;font:700 13px system-ui}
.mgc-asst-panel .act{border:0;background:#22c55e;color:#04121f;border-radius:10px;padding:9px 12px;font:900 13px system-ui;margin:6px 6px 0 0}
.mgc-asst-panel .card{background:#0d1c30;border:1px solid #27466b;border-radius:14px;padding:12px;margin:6px 0 10px;max-width:96%}
.mgc-asst-panel .card h4{margin:0 0 8px;font:900 16px system-ui}
.mgc-asst-panel .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.mgc-asst-panel .stat{background:#132a45;border-radius:10px;padding:8px;text-align:center}
.mgc-asst-panel .stat strong{display:block;font:900 19px system-ui;color:#7dd3fc}
.mgc-asst-panel .stat small{color:#9fb3cc;font-weight:700;font-size:11px}
.mgc-asst-panel .row{display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid #1d3350;font-size:14px}
.mgc-asst-panel .row:last-child{border-bottom:0}
.mgc-asst-panel table{width:100%;border-collapse:collapse;font-size:14px}
.mgc-asst-panel td,.mgc-asst-panel th{padding:7px 4px;border-bottom:1px solid #1d3350;text-align:left;vertical-align:top}
.mgc-asst-panel th{color:#8aa0bb;font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.mgc-asst-panel .old{color:#fca5a5;text-decoration:line-through}
.mgc-asst-panel .new{color:#86efac;font-weight:900}
.mgc-asst-panel .confirm{border-color:#f59e0b}
.mgc-asst-panel .confirm .btns{display:flex;gap:8px;margin-top:10px}
.mgc-asst-panel .confirm .btns button{flex:1;min-height:46px;border:0;border-radius:12px;font:900 15px system-ui}
.mgc-asst-panel .yes{background:#22c55e;color:#04121f}
.mgc-asst-panel .no{background:#334155;color:#e2e8f0}
.mgc-asst-panel .warn{color:#fbbf24;font-weight:800;margin-top:6px}
.mgc-asst-panel .muted{color:#8aa0bb;font-size:12px;font-weight:700}
.mgc-asst-panel form{display:flex;gap:8px;padding:10px 12px calc(10px + env(safe-area-inset-bottom));border-top:1px solid #1e2d44;background:#0b1a2d}
.mgc-asst-panel input{flex:1;min-width:0;border:1px solid #2b4566;background:#0f1d31;color:#fff;border-radius:12px;padding:13px 12px;font:600 16px system-ui}
.mgc-asst-panel form button{border:0;background:#22c55e;color:#04121f;border-radius:12px;padding:0 16px;font:900 15px system-ui}
/* Admin Assistant: gold / amber accent so it never looks like the regular one */
.mgc-asst-panel.admin{background:#120c02}
.mgc-asst-panel.admin header{background:linear-gradient(90deg,#3a2504,#2a1a03);border-bottom:2px solid #f59e0b}
.mgc-asst-panel.admin header b{color:#fde68a}
.mgc-asst-panel.admin header small{color:#fbbf24}
.mgc-asst-panel.admin header button{background:#4a300a;color:#fde68a}
.mgc-asst-panel.admin .bot{background:#1f1606;border-color:#5c3d0c}
.mgc-asst-panel.admin .me{background:#b45309}
.mgc-asst-panel.admin .chips button{border-color:#7c5310;background:#1f1606;color:#fde68a}
.mgc-asst-panel.admin .card{background:#1a1205;border-color:#6b4710}
.mgc-asst-panel.admin .card.confirm{border:2px solid #f59e0b}
.mgc-asst-panel.admin .act{background:#f59e0b;color:#1c0f02}
.mgc-asst-panel.admin form{background:#1f1606;border-top-color:#5c3d0c}
.mgc-asst-panel.admin input{border-color:#7c5310;background:#140d03}
.mgc-asst-panel.admin form button{background:#f59e0b;color:#1c0f02}
.mgc-asst-panel.admin .admin-badge{display:inline-block;margin-left:6px;padding:2px 8px;border-radius:999px;background:#f59e0b;color:#1c0f02;font:900 11px system-ui;vertical-align:middle;letter-spacing:.04em}
`;
  let cssDone = false;
  function ensureCss() { if (cssDone) return; cssDone = true; const st = doc.createElement('style'); st.id = 'mgc-asst-css'; st.textContent = CSS; doc.head.appendChild(st); }

  const statsHtml = r => {
    const s = r.stats; const f = v => (v == null || v === 0 ? '—' : v);
    return '<div class="card"><h4>📊 ' + esc(r.golfer.name) + '</h4><div class="grid">' +
      '<div class="stat"><strong>' + s.rounds + '</strong><small>Rounds</small></div>' +
      '<div class="stat"><strong>' + s.seasonWins + '</strong><small>' + esc(s.season) + ' wins</small></div>' +
      '<div class="stat"><strong>' + s.careerWins + '</strong><small>Career wins</small></div>' +
      '<div class="stat"><strong>' + f(s.average) + '</strong><small>Avg score</small></div>' +
      '<div class="stat"><strong>' + f(s.bestRound) + '</strong><small>Best round</small></div>' +
      '<div class="stat"><strong>$' + Math.round(s.money || 0) + '</strong><small>Money won</small></div></div>' +
      '<div style="margin-top:10px" class="muted">RECENT RESULTS</div>' +
      (s.recent.length ? s.recent.map(x => '<div class="row"><span>' + esc(x.label) + '</span><span>' + (x.win ? '🏆' : x.push ? '🤝' : '') + '</span></div>').join('') : '<div class="muted">No completed rounds yet.</div>') +
      '<div class="muted" style="margin-top:6px">Read-only · from league history</div></div>';
  };
  const confirmHtml = r => '<div class="card confirm" data-c="' + esc(r.id) + '"><h4>⚠️ ' + esc(r.title) + '</h4><table><tr><th></th><th>Before</th><th>After</th></tr>' +
    r.rows.map(x => '<tr><td>' + esc(x.label) + '</td><td class="' + (x.before && x.before !== '—' ? 'old' : 'muted') + '">' + esc(x.before) + '</td><td class="new">' + esc(x.after) + '</td></tr>').join('') + '</table>' +
    (r.text ? '<div class="muted" style="margin-top:8px">' + esc(r.text) + '</div>' : '') + (r.warning ? '<div class="warn">' + esc(r.warning) + '</div>' : '') +
    '<div class="muted" style="margin-top:6px">Acting as: ' + esc(role().actor) + '</div>' +
    '<div class="btns"><button class="yes" data-a="confirm" data-c="' + esc(r.id) + '">Confirm</button><button class="no" data-a="cancel" data-c="' + esc(r.id) + '">Cancel</button></div></div>';
  const ACTION_LABEL = { announcement_post: '📢 Announcement', announcement_edit: '📢 Announcement edited', announcement_pin: '📌 Announcement pin', announcement_delete: '📢 Announcement removed',
    hole_score_edit: '⛳ Hole score', hole_clear: '⛳ Hole cleared', schedule_change: '🗓️ Schedule', registration_override: '🚦 Registration', player_approve: '✅ Approved', player_remove: '🗑️ Removed from today',
    player_add: '➕ Walk-up added', team_assign: '🚩 Team', captain_set: '👑 Captain', team_count: '🔢 Team count', teams_submit: '📋 Rosters submitted', game_start: '▶️ Game started', game_end: '⏹️ Game ended',
    coadmin_grant: '🛡️ Co-admin added', coadmin_revoke: '🛡️ Co-admin removed', admin_grant: '🛡️ Admin added', admin_revoke: '🛡️ Admin removed', captain_assign: '👑 Captain set', captain_remove: '👑 Captain removed' };
  const t12 = v => (S() && S().time12 ? S().time12(v) : v);
  function brief(v) {
    if (v == null) return '—';
    if (typeof v !== 'object') return String(v);
    if (v.strokes != null) return v.strokes + ' strokes, ' + v.hole_points + ' hole pts';
    if (v.title) return v.title;
    if (v.is_admin != null) return v.is_admin ? 'admin' : 'not admin';
    if (v.scores) return Object.keys(v.scores).length + ' scores, ' + v.hole_points + ' pts';
    const days = Object.keys(v).filter(k => /^(mon|tue|wed|thu|fri|sat|sun)$/.test(k));
    if (days.length) return days.map(k => k[0].toUpperCase() + k.slice(1) + ' ' + (v[k] && v[k].enabled ? t12(v[k].open) + '–' + t12(v[k].start) : 'off')).join(', ');
    return Object.entries(v).map(([k, x]) => k.replace(/_/g, ' ') + ': ' + (x === true ? 'yes' : x === false ? 'no' : x == null ? '—' : typeof x === 'object' ? '…' : x)).join(', ').slice(0, 90);
  }
  const auditHtml = r => '<div class="card"><h4>🛡️ Audit log</h4><div class="muted" style="margin-bottom:6px">Saved in: ' + esc(r.where || '') + '</div>' +
    (r.rows.length ? r.rows.map(x => '<div class="row" style="display:block"><b>' + esc(ACTION_LABEL[x.action] || x.action) + '</b> · ' + esc(x.subject || '') +
      '<br><span class="old">' + esc(brief(x.before)) + '</span> → <span class="new">' + esc(brief(x.after)) + '</span>' +
      '<br><span class="muted">' + esc(x.actor || 'unknown') + (x.verified === false ? ' (not signed in)' : '') + ' · ' + esc(x.at ? new Date(x.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '') + '</span></div>').join('')
      : '<div class="muted">Nothing yet.</div>') + '</div>';
  const adminsHtml = r => '<div class="card"><h4>🛡️ League admins</h4>' + r.rows.map(x => '<div class="row"><span><b>' + esc(x.name) + '</b><br><span class="muted">' + (x.isOwner ? 'Owner · super admin' : 'Co-admin · same admin powers') + '</span></span>' +
    (r.canManage && !x.isOwner ? '<button class="no" style="border:0;border-radius:10px;padding:8px 10px;font:800 13px system-ui" data-a="chip" data-t="Remove ' + esc(x.name) + ' as admin">Remove</button>' : '') + '</div>').join('') +
    (r.canManage ? '<div class="muted" style="margin-top:8px">To add one, type: "Make &lt;name&gt; an admin". They need their own sign-in so the audit log knows who acted.</div>' : '<div class="muted" style="margin-top:8px">Only the owner can add or remove co-admins.</div>') +
    (r.note ? '<div class="muted">' + esc(r.note) + '</div>' : '') + '</div>';
  const listHtml = r => '<div class="card"><h4>' + esc(r.title || '') + '</h4>' + (r.items.length ? r.items.map(i => '<div class="row"><span>' + esc(i) + '</span></div>').join('') : '<div class="muted">Nothing yet.</div>') + '</div>';

  function whoLabel() {
    const r = role();
    return r.mode === 'demo-owner' ? 'Demo · owner (Gabe)' : r.mode === 'demo-coadmin' ? 'Demo · co-admin: ' + r.actor : r.mode === 'signed-in' ? (r.isOwner ? 'Owner: ' : 'Co-admin: ') + r.actor : r.mode === 'password' ? 'Admin (password login)' : (r.mode === 'golfer' ? 'Golfer: ' + r.actor : 'Guest');
  }

  // ---- Demo: view as owner / co-admin / golfer / captain, so the Admin Assistant can be seen to appear/disappear.
  async function demoViewAs(kind) {
    const D = root.MGCDemo; if (!D || !D.active || !D.viewAs) return 'Demo only.';
    const a = app(); const ps = (a.players || []).filter(p => p.status === 'approved');
    const co = () => demoCoadmins();
    const isCo = p => co().some(c => String(c.league_player_id) === String(p.league_player_id) || Core.norm(c.name) === Core.norm(p.name));
    if (kind === 'owner') { await D.viewAs(''); return 'Viewing as the owner (Gabe).'; }
    if (!ps.length) return 'Sign up golfers first (Demo tools → Sign-ups).';
    if (kind === 'coadmin') {
      let p = ps.find(isCo);
      if (!p) { p = ps.find(x => /birdie barb/i.test(x.name)) || ps[1] || ps[0]; await client().from('assistant_coadmins').insert([{ league_player_id: p.league_player_id || p.id, name: p.name }]); }
      await D.viewAs(p.id); return 'Viewing as co-admin ' + p.name + '.';
    }
    if (kind === 'captain') { const p = ps.find(x => x.is_captain && !isCo(x)); if (!p) return 'No captains yet (Demo tools → Teams).'; await D.viewAs(p.id); return 'Viewing as captain ' + p.name + '.'; }
    const p = ps.find(x => !isCo(x) && !x.is_captain) || ps.find(x => !isCo(x));
    await D.viewAs(p.id); return 'Viewing as golfer ' + p.name + '.';
  }
  function demoKind() { const r = role(); if (r.mode === 'demo-owner') return 'owner'; if (r.mode === 'demo-coadmin') return 'coadmin'; const a = app(); const pid = root.localStorage.getItem('gmg_player_id'); const p = a && (a.players || []).find(x => String(x.id) === String(pid)); return p && p.is_captain ? 'captain' : 'golfer'; }

  function makePanel(cfg) {
    let panel, logEl, inputEl, started = false;
    const replies = new Map(); let rseq = 0;
    function build() {
      if (panel) return;
      ensureCss();
      panel = doc.createElement('div'); panel.id = cfg.id; panel.className = 'mgc-asst-panel' + (cfg.admin ? ' admin' : ''); panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', cfg.title);
      panel.innerHTML = '<header><span style="font-size:24px">' + cfg.icon + '</span><b>' + esc(cfg.title) + (cfg.admin ? '<span class="admin-badge">ADMIN</span>' : '') + '<small id="' + cfg.id + '-who"></small></b><button type="button" data-a="help">Help</button><button type="button" data-a="close" aria-label="Close">✕</button></header>' +
        '<div class="demo-as" id="' + cfg.id + '-demo" style="display:none"></div>' +
        '<div class="log" id="' + cfg.id + '-log" aria-live="polite"></div>' +
        '<form id="' + cfg.id + '-form" autocomplete="off"><input id="' + cfg.id + '-input" placeholder="' + esc(cfg.placeholder) + '" enterkeyhint="send"><button type="submit">Send</button></form>';
      doc.body.appendChild(panel);
      logEl = panel.querySelector('.log'); inputEl = panel.querySelector('input');
      panel.querySelector('form').addEventListener('submit', ev => { ev.preventDefault(); const t = inputEl.value; inputEl.value = ''; send(t); });
      panel.addEventListener('click', onClick);
    }
    function header() {
      const el = doc.getElementById(cfg.id + '-who'); if (el) el.textContent = whoLabel() + ' · built-in (AI off)';
      const d = doc.getElementById(cfg.id + '-demo');
      if (d) {
        if (!demoOn()) { d.style.display = 'none'; return; }
        const k = demoKind();
        d.style.display = 'flex';
        d.innerHTML = 'Demo · view as:' + [['owner', 'Owner'], ['coadmin', 'Co-admin'], ['golfer', 'Golfer'], ['captain', 'Captain']].map(([v, l]) => '<button type="button" data-a="demo-as" data-v="' + v + '" class="' + (k === v ? 'on' : '') + '">' + l + '</button>').join('');
      }
    }
    async function open(text) {
      if (cfg.admin && !adminAllowed()) { refreshButtons(); return null; }
      build(); panel.classList.add('open'); header();
      try { if (fn('loadLeagueModuleData') && !((app() || {}).leagueHistory || []).length) await root.loadLeagueModuleData(); } catch (_) {}
      refreshOwner().then(header).catch(() => {});
      if (!started) { started = true; render(cfg.greeting()); }
      if (text) await send(text);
      setTimeout(() => { try { inputEl.focus(); } catch (_) {} }, 50);
      return true;
    }
    function close() { if (panel) panel.classList.remove('open'); }
    function clear() { if (logEl) logEl.innerHTML = ''; started = false; }
    async function send(text, intent) {
      const t = String(text || '').trim();
      if (!t && !intent) return null;
      if (cfg.admin && !adminAllowed()) { close(); refreshButtons(); return { kind: 'refused', text: 'Admin Assistant is not available for this login.' }; }
      build();
      bubble('me', esc(t || (intent && intent.label) || ''));
      const reply = await cfg.assistant.handle(t, intent ? { intent } : undefined);
      render(reply);
      return reply;
    }
    function bubble(cls, html) { const d = doc.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = html; logEl.appendChild(d); logEl.scrollTop = logEl.scrollHeight; return d; }
    function holder(html) { const d = doc.createElement('div'); d.innerHTML = html; logEl.appendChild(d); logEl.scrollTop = logEl.scrollHeight; return d; }
    function render(r) {
      if (!r) return;
      const id = 'r' + (++rseq); replies.set(id, r);
      if (r.text && r.kind !== 'confirm') bubble('bot' + (r.kind ? ' ' + r.kind : ''), esc(r.text));
      if (r.kind === 'stats') holder(statsHtml(r));
      if (r.kind === 'teams') holder('<div class="card"><h4>Today\'s teams</h4>' + r.teams.map(t => '<div class="row"><span><b>' + esc(t.name) + '</b><br><span class="muted">' + esc(t.members.join(', ')) + '</span></span><span class="muted">' + (t.captain ? '👑 ' + esc(t.captain) : '') + '</span></div>').join('') + '</div>');
      if (r.kind === 'scores') holder('<div class="card"><h4>Live standings</h4><table><tr><th>Team</th><th>F</th><th>B</th><th>Total</th></tr>' + r.scores.map(s => '<tr><td>' + esc(s.team) + (s.submitted ? ' ✅' : '') + '</td><td>' + s.front + '</td><td>' + s.back + '</td><td><b>' + s.total + '</b></td></tr>').join('') + '</table></div>');
      if (r.kind === 'rules') holder('<div class="card"><h4>📘 Rules</h4>' + r.lines.map(l => '<div class="row"><span>' + esc(l) + '</span></div>').join('') + '</div>');
      if (r.kind === 'confirm') holder(confirmHtml(r));
      if (r.kind === 'audit') holder(auditHtml(r));
      if (r.kind === 'admins') holder(adminsHtml(r));
      if (r.kind === 'list') holder(listHtml(r));
      if (r.kind === 'done' && r.audit) holder('<div class="muted" style="margin:-2px 0 8px 4px">🛡️ Logged to ' + esc(r.audit) + '.</div>');
      const btns = [];
      (r.actions || []).forEach((a, i) => btns.push('<button class="act" data-a="nav" data-r="' + id + '" data-i="' + i + '">' + esc(a.label) + '</button>'));
      (r.choices || []).forEach((c, i) => btns.push('<button class="act" data-a="choice" data-r="' + id + '" data-i="' + i + '">' + esc(c.label) + '</button>'));
      if (btns.length) holder('<div>' + btns.join('') + '</div>');
      if (r.chips && r.chips.length) holder('<div class="chips">' + r.chips.map(c => '<button type="button" data-a="chip" data-t="' + esc(c) + '">' + esc(c) + '</button>').join('') + '</div>');
      if (r.nav) setTimeout(() => { close(); navigate(r.nav); }, 350);
    }
    async function onClick(ev) {
      const b = ev.target.closest('[data-a]'); if (!b) return;
      const a = b.dataset.a;
      if (a === 'close') return close();
      if (a === 'help') return send('help');
      if (a === 'chip') return send(b.dataset.t);
      if (a === 'demo-as') { const m = await demoViewAs(b.dataset.v); render({ text: m }); header(); refreshButtons(); if (cfg.admin && !adminAllowed()) close(); return; }
      if (a === 'nav' || a === 'choice') {
        const r = replies.get(b.dataset.r); if (!r) return;
        if (a === 'nav') { const act = r.actions[Number(b.dataset.i)]; close(); return navigate(act.nav); }
        const c = r.choices[Number(b.dataset.i)]; return send(c.label, c.intent);
      }
      if (a === 'confirm' || a === 'cancel') {
        const card = b.closest('.confirm'); card.querySelectorAll('button').forEach(x => { x.disabled = true; });
        const res = a === 'confirm' ? await cfg.assistant.confirm(b.dataset.c) : cfg.assistant.cancel(b.dataset.c);
        card.querySelector('.btns').innerHTML = '<span class="' + (a === 'confirm' && res.kind === 'done' ? 'new' : 'muted') + '">' + (a === 'confirm' ? (res.kind === 'done' ? '✅ Confirmed' : '✖ Not done') : 'Cancelled') + '</span>';
        render(res);
      }
    }
    return { open, close, send, clear, header, isOpen: () => !!(panel && panel.classList.contains('open')) };
  }

  const publicPanel = makePanel({
    id: 'mgc-asst', title: 'Assistant', icon: '⛳', admin: false, assistant: publicAssistant,
    placeholder: "Ask… e.g. what's Chad's stats",
    greeting: () => ({ text: 'Hi! Ask about golfers or open a screen.' + (adminAllowed() ? ' Admin commands are in the gold 🛡️ Admin Assistant.' : ''), chips: ["What's Chad's stats", 'Open the leaderboard', "Today's teams", 'Rules', 'Help'] })
  });
  const adminPanel = makePanel({
    id: 'mgc-admin-asst', title: 'Admin Assistant', icon: '🛡️', admin: true, assistant: adminAssistant,
    placeholder: 'Tell me… e.g. set Saturday tee time to 8:30',
    greeting: () => ({ text: 'Admin Assistant for ' + role().actor + '. Every change shows Before → After and waits for your Confirm. Everything is logged.', chips: ['Help', 'Show the schedule', 'Show announcements', "Today's teams", 'Show the audit log'] })
  });

  let fabs = null;
  function buildButtons() {
    if (fabs) return;
    ensureCss();
    const fab = doc.createElement('button'); fab.id = 'mgc-asst-fab'; fab.className = 'mgc-asst-fab'; fab.type = 'button'; fab.setAttribute('aria-label', 'Open the assistant'); fab.textContent = '💬';
    fab.addEventListener('click', () => publicPanel.open());
    const afab = doc.createElement('button'); afab.id = 'mgc-admin-asst-fab'; afab.className = 'mgc-asst-fab'; afab.type = 'button'; afab.setAttribute('aria-label', 'Open the Admin Assistant'); afab.innerHTML = '<span>🛡️</span>Admin';
    afab.addEventListener('click', () => adminPanel.open());
    doc.body.appendChild(afab); doc.body.appendChild(fab);
    fabs = { fab, afab };
  }
  function refreshButtons() {
    buildButtons();
    const ok = adminAllowed();
    fabs.afab.classList.toggle('show', ok);
    fabs.afab.setAttribute('aria-hidden', ok ? 'false' : 'true');
    if (!ok && adminPanel.isOpen()) adminPanel.close();
    const tile = doc.getElementById('rtg-admin-assistant-tile'); if (tile) tile.style.display = ok ? '' : 'none';
    const menu = doc.getElementById('quick-nav-admin-assistant'); if (menu) menu.style.display = ok ? '' : 'none';
  }

  function init() {
    wrapAdminLogin(); buildButtons(); refreshButtons();
    refreshOwner().then(refreshButtons).catch(() => {});
    setInterval(refreshButtons, 1500);                                   // sign-in / sign-out / demo view changes
  }
  root.MGCAssistant = {
    open: t => publicPanel.open(t), close: () => publicPanel.close(), send: (t, i) => publicPanel.send(t, i), clear: () => publicPanel.clear(),
    openAdmin: t => adminPanel.open(t), closeAdmin: () => adminPanel.close(), sendAdmin: (t, i) => adminPanel.send(t, i), clearAdmin: () => adminPanel.clear(),
    adminAllowed, refreshButtons, demoViewAs,
    assistant: publicAssistant, adminAssistant, role, env, adminEnv, navigate, _backends: { demoBackend, realBackend }
  };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();
})(typeof window !== 'undefined' ? window : globalThis);
