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

  const env = {
    golfers, todayPlayers, role, stats, teamOf, todayTeams, todayScores, schedule, backend,
    me: () => { const n = root.localStorage.getItem('gmg_player_name'); return n ? golfers().find(g => Core.norm(g.name) === Core.norm(n)) || null : null; },
    hole: { read: holeRead },
    points: (ps, par) => root.calculateHolePointsForScores(ps, par),     // read-only use of the scoring engine
    teamTotals: id => { const t = root.getTeamMoneyTotals(id); return { front: num(t.front), back: num(t.back), total: num(t.total) }; },
    todayKey: () => (fn('roundDateKey') ? root.roundDateKey() : null),
    actions: { postAnnouncement, setHoleScore }
  };
  const assistant = Core.createAssistant(env);
  // AI slot: off. To connect later: MGCAssistant.assistant.setAiProvider(adapter) from a config file.
  if (root.MGC_ASSISTANT_AI && root.MGC_ASSISTANT_AI.adapter) { try { assistant.setAiProvider(root.MGC_ASSISTANT_AI.adapter); } catch (_) {} }

  // ------------------------------------------------------------------------------------------- navigation
  function navigate(nav) {
    const t = nav.target;
    const q = d => fn('quickNavGo') && root.quickNavGo(d);
    switch (t) {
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

  // ------------------------------------------------------------------------------------------- UI
  const CSS = `
#mgc-asst-fab{position:fixed;right:14px;bottom:86px;z-index:2147482000;width:58px;height:58px;border-radius:50%;border:0;background:linear-gradient(135deg,#22c55e,#0ea5e9);color:#04121f;font:900 26px system-ui;box-shadow:0 8px 24px rgba(0,0,0,.45)}
#mgc-asst{position:fixed;inset:0;z-index:2147482500;display:none;flex-direction:column;background:#07111f;color:#e8f0fa;font:600 15px/1.4 system-ui,-apple-system,sans-serif}
#mgc-asst.open{display:flex}
body.mgc-demo #mgc-asst{top:62px}
#mgc-asst header{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid #1e2d44;background:#0b1a2d}
#mgc-asst header b{font:900 17px system-ui;flex:1}
#mgc-asst header small{display:block;color:#8aa0bb;font-weight:700;font-size:12px}
#mgc-asst header button{border:0;background:#16263d;color:#e8f0fa;border-radius:10px;padding:9px 12px;font:800 14px system-ui}
#mgc-asst .log{flex:1;overflow:auto;padding:12px 12px 4px}
#mgc-asst .msg{max-width:88%;margin:6px 0;padding:10px 12px;border-radius:16px;white-space:pre-wrap;word-wrap:break-word}
#mgc-asst .me{margin-left:auto;background:#1d4ed8;color:#fff;border-bottom-right-radius:4px}
#mgc-asst .bot{background:#12233a;border:1px solid #1f3552;border-bottom-left-radius:4px}
#mgc-asst .bot.refused{border-color:#b45309;background:#2a1a08}
#mgc-asst .bot.done{border-color:#15803d}
#mgc-asst .chips{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px}
#mgc-asst .chips button{border:1px solid #2b4566;background:#0f1d31;color:#bfe3ff;border-radius:999px;padding:8px 12px;font:700 13px system-ui}
#mgc-asst .act{border:0;background:#22c55e;color:#04121f;border-radius:10px;padding:9px 12px;font:900 13px system-ui;margin:6px 6px 0 0}
#mgc-asst .card{background:#0d1c30;border:1px solid #27466b;border-radius:14px;padding:12px;margin:6px 0 10px;max-width:96%}
#mgc-asst .card h4{margin:0 0 8px;font:900 16px system-ui}
#mgc-asst .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
#mgc-asst .stat{background:#132a45;border-radius:10px;padding:8px;text-align:center}
#mgc-asst .stat strong{display:block;font:900 19px system-ui;color:#7dd3fc}
#mgc-asst .stat small{color:#9fb3cc;font-weight:700;font-size:11px}
#mgc-asst .row{display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid #1d3350;font-size:14px}
#mgc-asst .row:last-child{border-bottom:0}
#mgc-asst table{width:100%;border-collapse:collapse;font-size:14px}
#mgc-asst td,#mgc-asst th{padding:7px 4px;border-bottom:1px solid #1d3350;text-align:left;vertical-align:top}
#mgc-asst th{color:#8aa0bb;font-size:12px;text-transform:uppercase;letter-spacing:.06em}
#mgc-asst .old{color:#fca5a5;text-decoration:line-through}
#mgc-asst .new{color:#86efac;font-weight:900}
#mgc-asst .confirm{border-color:#f59e0b}
#mgc-asst .confirm .btns{display:flex;gap:8px;margin-top:10px}
#mgc-asst .confirm .btns button{flex:1;min-height:46px;border:0;border-radius:12px;font:900 15px system-ui}
#mgc-asst .yes{background:#22c55e;color:#04121f}
#mgc-asst .no{background:#334155;color:#e2e8f0}
#mgc-asst .warn{color:#fbbf24;font-weight:800;margin-top:6px}
#mgc-asst .muted{color:#8aa0bb;font-size:12px;font-weight:700}
#mgc-asst form{display:flex;gap:8px;padding:10px 12px calc(10px + env(safe-area-inset-bottom));border-top:1px solid #1e2d44;background:#0b1a2d}
#mgc-asst input{flex:1;min-width:0;border:1px solid #2b4566;background:#0f1d31;color:#fff;border-radius:12px;padding:13px 12px;font:600 16px system-ui}
#mgc-asst form button{border:0;background:#22c55e;color:#04121f;border-radius:12px;padding:0 16px;font:900 15px system-ui}
`;
  let panel, logEl, inputEl;
  function build() {
    if (panel) return;
    const st = doc.createElement('style'); st.id = 'mgc-asst-css'; st.textContent = CSS; doc.head.appendChild(st);
    const fab = doc.createElement('button'); fab.id = 'mgc-asst-fab'; fab.type = 'button'; fab.setAttribute('aria-label', 'Open the assistant'); fab.textContent = '💬';
    fab.addEventListener('click', () => open());
    doc.body.appendChild(fab);
    panel = doc.createElement('div'); panel.id = 'mgc-asst'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Assistant');
    panel.innerHTML = '<header><span style="font-size:24px">⛳</span><b>Assistant<small id="mgc-asst-who"></small></b><button type="button" data-a="help">Help</button><button type="button" data-a="close" aria-label="Close">✕</button></header>' +
      '<div class="log" id="mgc-asst-log" aria-live="polite"></div>' +
      '<form id="mgc-asst-form" autocomplete="off"><input id="mgc-asst-input" placeholder="Ask or tell me… e.g. what\'s Chad\'s stats" enterkeyhint="send"><button type="submit">Send</button></form>';
    doc.body.appendChild(panel);
    logEl = panel.querySelector('#mgc-asst-log'); inputEl = panel.querySelector('#mgc-asst-input');
    panel.querySelector('#mgc-asst-form').addEventListener('submit', ev => { ev.preventDefault(); const t = inputEl.value; inputEl.value = ''; send(t); });
    panel.addEventListener('click', onClick);
  }
  function whoLine() {
    const r = role();
    const label = r.mode === 'demo-owner' ? 'Demo · league admin (owner)' : r.mode === 'demo-coadmin' ? 'Demo · co-admin: ' + r.actor : r.mode === 'signed-in' ? (r.isOwner ? 'Owner: ' : 'Admin: ') + r.actor : r.mode === 'password' ? 'Admin (password login)' : (r.mode === 'golfer' ? 'Golfer: ' + r.actor : 'Guest');
    const el = doc.getElementById('mgc-asst-who'); if (el) el.textContent = label + ' · built-in (AI off)';
  }
  let started = false;
  async function open(text) {
    build(); panel.classList.add('open'); whoLine();
    try { if (fn('loadLeagueModuleData') && !((app() || {}).leagueHistory || []).length) await root.loadLeagueModuleData(); } catch (_) {}
    refreshOwner().then(whoLine).catch(() => {});
    if (!started) { started = true; render({ text: 'Hi! Ask about golfers, open a screen, or (admins) run a command. Nothing is changed without your Confirm.', chips: ["What's Chad's stats", 'Open the leaderboard', "Today's teams", 'Rules', 'Help'] }); }
    if (text) await send(text);
    setTimeout(() => { try { inputEl.focus(); } catch (_) {} }, 50);
  }
  function close() { if (panel) panel.classList.remove('open'); }
  const replies = new Map(); let rseq = 0;
  async function send(text, intent) {
    const t = String(text || '').trim();
    if (!t && !intent) return;
    bubble('me', esc(t || (intent && intent.label) || ''));
    const reply = await assistant.handle(t, intent ? { intent } : undefined);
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
    if (r.kind === 'done' && r.audit) holder('<div class="muted" style="margin:-2px 0 8px 4px">🛡️ Logged to ' + esc(r.audit) + '.</div>');
    const btns = [];
    (r.actions || []).forEach((a, i) => btns.push('<button class="act" data-a="nav" data-r="' + id + '" data-i="' + i + '">' + esc(a.label) + '</button>'));
    (r.choices || []).forEach((c, i) => btns.push('<button class="act" data-a="choice" data-r="' + id + '" data-i="' + i + '">' + esc(c.label) + '</button>'));
    if (btns.length) holder('<div>' + btns.join('') + '</div>');
    if (r.chips && r.chips.length) holder('<div class="chips">' + r.chips.map(c => '<button type="button" data-a="chip" data-t="' + esc(c) + '">' + esc(c) + '</button>').join('') + '</div>');
    if (r.nav) setTimeout(() => { close(); navigate(r.nav); }, 350);
  }
  function statsHtml(r) {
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
  }
  function confirmHtml(r) {
    return '<div class="card confirm" data-c="' + esc(r.id) + '"><h4>⚠️ ' + esc(r.title) + '</h4><table><tr><th></th><th>Before</th><th>After</th></tr>' +
      r.rows.map(x => '<tr><td>' + esc(x.label) + '</td><td class="' + (x.before && x.before !== '—' ? 'old' : 'muted') + '">' + esc(x.before) + '</td><td class="new">' + esc(x.after) + '</td></tr>').join('') + '</table>' +
      (r.text ? '<div class="muted" style="margin-top:8px">' + esc(r.text) + '</div>' : '') + (r.warning ? '<div class="warn">' + esc(r.warning) + '</div>' : '') +
      '<div class="muted" style="margin-top:6px">Acting as: ' + esc(role().actor) + '</div>' +
      '<div class="btns"><button class="yes" data-a="confirm" data-c="' + esc(r.id) + '">Confirm</button><button class="no" data-a="cancel" data-c="' + esc(r.id) + '">Cancel</button></div></div>';
  }
  const ACTION_LABEL = { announcement_post: '📢 Announcement', hole_score_edit: '⛳ Hole score', coadmin_grant: '🛡️ Co-admin added', coadmin_revoke: '🛡️ Co-admin removed', admin_grant: '🛡️ Admin added', admin_revoke: '🛡️ Admin removed', captain_assign: '👑 Captain set', captain_remove: '👑 Captain removed' };
  const brief = v => (v == null ? '—' : typeof v === 'object' ? (v.strokes != null ? v.strokes + ' strokes, ' + v.hole_points + ' hole pts' : v.title ? v.title : v.is_admin != null ? (v.is_admin ? 'admin' : 'not admin') : JSON.stringify(v)) : String(v));
  function auditHtml(r) {
    return '<div class="card"><h4>🛡️ Audit log</h4><div class="muted" style="margin-bottom:6px">Saved in: ' + esc(r.where || '') + '</div>' +
      (r.rows.length ? r.rows.map(x => '<div class="row" style="display:block"><b>' + esc(ACTION_LABEL[x.action] || x.action) + '</b> · ' + esc(x.subject || '') +
        '<br><span class="old">' + esc(brief(x.before)) + '</span> → <span class="new">' + esc(brief(x.after)) + '</span>' +
        '<br><span class="muted">' + esc(x.actor || 'unknown') + (x.verified === false ? ' (not signed in)' : '') + ' · ' + esc(x.at ? new Date(x.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '') + '</span></div>').join('')
        : '<div class="muted">Nothing yet.</div>') + '</div>';
  }
  function adminsHtml(r) {
    return '<div class="card"><h4>🛡️ League admins</h4>' + r.rows.map(x => '<div class="row"><span><b>' + esc(x.name) + '</b><br><span class="muted">' + (x.isOwner ? 'Owner · super admin' : 'Co-admin · same admin powers') + '</span></span>' +
      (r.canManage && !x.isOwner ? '<button class="no" style="border:0;border-radius:10px;padding:8px 10px;font:800 13px system-ui" data-a="chip" data-t="Remove ' + esc(x.name) + ' as admin">Remove</button>' : '') + '</div>').join('') +
      (r.canManage ? '<div class="muted" style="margin-top:8px">To add one, type: "Make &lt;name&gt; an admin". They need their own sign-in so the audit log knows who acted.</div>' : '<div class="muted" style="margin-top:8px">Only the owner can add or remove co-admins.</div>') +
      (r.note ? '<div class="muted">' + esc(r.note) + '</div>' : '') + '</div>';
  }
  async function onClick(ev) {
    const b = ev.target.closest('[data-a]'); if (!b) return;
    const a = b.dataset.a;
    if (a === 'close') return close();
    if (a === 'help') return send('help');
    if (a === 'chip') return send(b.dataset.t);
    if (a === 'nav' || a === 'choice') {
      const r = replies.get(b.dataset.r); if (!r) return;
      if (a === 'nav') { const act = r.actions[Number(b.dataset.i)]; close(); return navigate(act.nav); }
      const c = r.choices[Number(b.dataset.i)]; return send(c.label, c.intent);
    }
    if (a === 'confirm' || a === 'cancel') {
      const card = b.closest('.confirm'); card.querySelectorAll('button').forEach(x => { x.disabled = true; });
      const res = a === 'confirm' ? await assistant.confirm(b.dataset.c) : assistant.cancel(b.dataset.c);
      card.querySelector('.btns').innerHTML = '<span class="' + (a === 'confirm' && res.kind === 'done' ? 'new' : 'muted') + '">' + (a === 'confirm' ? (res.kind === 'done' ? '✅ Confirmed' : '✖ Not done') : 'Cancelled') + '</span>';
      render(res);
    }
  }

  function init() { wrapAdminLogin(); build(); whoLine(); }
  root.MGCAssistant = { open, close, send, assistant, role, env, navigate, _backends: { demoBackend, realBackend } };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();
})(typeof window !== 'undefined' ? window : globalThis);
