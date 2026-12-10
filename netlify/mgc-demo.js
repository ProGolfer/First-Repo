/* Money Game Central — Demo mode.
 *
 * Opens with  ?demo=1  (or from Run the Game → Demo mode). Everything runs on FAKE golfers kept in this browser:
 *   - supabase.createClient() is replaced by an in-memory fake, so the app's own code (scoring, teams, captains,
 *     payouts, leaderboards, history) runs unchanged but can only ever see the demo data;
 *   - the network is fenced: any request to the league database (supabase), its realtime socket, beacons, or the
 *     real league's Google Sheet is refused or answered with fake data. The real database is never contacted;
 *   - localStorage is redirected to a separate demo namespace, so nothing here touches the real app's device keys.
 * When demo mode is not on, this file does nothing at all.
 * The scoring engine is NOT touched or copied: demo data and the auto-fill button call the page's own functions
 * (scoreToPoints, calculateHolePointsForScores, calculateMoneyGamePayouts, buildCanonicalHistoryPayload ...).
 */
(function (root) {
  'use strict';

  const FLAG = 'mgc_demo_on';
  const PREFIX = 'mgc_demo::';
  const DB_KEY = '__db';
  const SUPABASE_HOST = /(^|[./])supabase\.(co|in|net|com)(\b|\/|:|$)/i;
  const SHEET_HOST = /docs\.google\.com\/spreadsheets/i;

  // ------------------------------------------------------------------------------------------------ course
  // Fallback only (the page's CLIFFSIDE_HOLES is used when available): the real Cliffside pars, par 72.
  const FALLBACK_PARS = [4, 4, 5, 3, 4, 3, 4, 4, 5, 5, 4, 4, 3, 4, 4, 3, 4, 5];

  // ------------------------------------------------------------------------------------------------ fake golfers
  // The demo league: 12 obviously fictional golfers (golf-pun names, no real people, no emails).
  // hcp = how many strokes over par (72) they usually shoot. Mean 14.7 → league average ≈ 86.7.
  // Ids are permanent (same scheme as before): golfer n is always 'd3300000-0000-4000-8000-' + n padded to 11 digits.
  const GOLFERS = [
    ['Birdie Barb', 2], ['Eagle Eddie', 6], ['Par-Fect Paula', 8], ['Ace Annie', 10], ['Fairway Fran', 12],
    ['Putter Pete', 14], ['Chip Shotz', 15], ['Tee Tina', 17], ['Sandy Trap', 19], ['Hook Henry', 21],
    ['Mulligan Mike', 24], ['Bogey Bob', 28]
  ].map((g, i) => ({
    id: 'd3300000-0000-4000-8000-' + String(100000000000 + i + 1).slice(1),
    name: g[0], hcp: g[1], n: i + 1
  }));
  const ROUNDS = 10;        // completed rounds already in the demo league's history (today is round 11)
  const DB_VERSION = 3;     // bump to throw away an older saved demo (e.g. the 20-golfer one) and reseed
  const DEFAULT_HCP = 16;   // walk-ups typed in by a visitor

  // ------------------------------------------------------------------------------------------------ pure data generation
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function normal(rng) {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  // Strokes over par on one hole: a skewed spread (mostly par/bogey, sometimes birdie, sometimes double+),
  // tilted so the average matches what that golfer usually makes on the hole.
  const BASE = [[-2, 0.003], [-1, 0.13], [0, 1], [1, 0.95], [2, 0.5], [3, 0.17], [4, 0.05]];
  const tiltCache = {};
  function tilted(mu) {
    const key = Math.round(mu * 100);
    if (tiltCache[key]) return tiltCache[key];
    const mk = th => {
      const w = BASE.map(([d, b]) => b * Math.exp(th * d));
      const s = w.reduce((a, c) => a + c, 0);
      return w.map(x => x / s);
    };
    const mean = p => p.reduce((a, c, i) => a + c * BASE[i][0], 0);
    let lo = -6, hi = 6;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (mean(mk(mid)) < key / 100) lo = mid; else hi = mid;
    }
    return (tiltCache[key] = mk((lo + hi) / 2));
  }
  function sampleDiff(mu, rng) {
    const p = tilted(mu);
    let r = rng(), i = 0;
    while (i < p.length - 1 && r >= p[i]) { r -= p[i]; i++; }
    return BASE[i][0];
  }

  // One 18-hole gross round for a golfer who usually shoots (72 + hcp). Totals stay roughly 72–106.
  function genRound(hcp, rng, pars, opts) {
    pars = pars || FALLBACK_PARS;
    const lo = (opts && opts.min) || 72, hi = (opts && opts.max) || 105;
    const par = pars.reduce((a, b) => a + b, 0);
    const weights = pars.map(p => (p === 3 ? 0.85 : p === 5 ? 1.1 : 1));
    const wsum = weights.reduce((a, b) => a + b, 0);
    const norm = weights.map(w => (w * pars.length) / wsum);
    let scores = null;
    for (let attempt = 0; attempt < 80; attempt++) {
      const form = Math.max(-5, Math.min(5, normal(rng) * 2.4));       // good day / bad day
      const perHole = (hcp + form) / pars.length;
      scores = pars.map((p, i) => {
        const mu = Math.max(0.03, Math.min(2.4, perHole * norm[i]));
        return Math.max(1, p + sampleDiff(mu, rng));
      });
      const total = scores.reduce((a, b) => a + b, 0);
      if (total >= lo && total <= hi) break;
      if (attempt === 79) {      // nudge into range
        let t = total, i = 0;
        while (t < lo && i++ < 60) { const h = Math.floor(rng() * 18); scores[h]++; t++; }
        while (t > hi && i++ < 120) { const h = Math.floor(rng() * 18); if (scores[h] > 1) { scores[h]--; t--; } }
      }
    }
    const front = scores.slice(0, 9).reduce((a, b) => a + b, 0);
    const back = scores.slice(9).reduce((a, b) => a + b, 0);
    return { scores, front, back, total: front + back, par };
  }

  function ymd(d) {
    const l = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return l.toISOString().slice(0, 10);
  }
  function lastSaturdays(n, now) {
    const out = [];
    const d = new Date(now); d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - 1);
    while (d.getDay() !== 6) d.setDate(d.getDate() - 1);
    for (let i = 0; i < n; i++) { out.push(ymd(d)); d.setDate(d.getDate() - 7); }
    return out;    // newest first
  }

  // Ten past Saturdays of fake rounds, built with the page's own scoring + payout functions.
  // Every golfer plays every round: 12 golfers → 3 teams of 4, teams re-drawn each week.
  // Returns the history rows the app reads, plus the hole-by-hole cards they were computed from (demo-only record).
  function buildHistory(env, now) { return buildSeason(env, now).rows; }
  function buildSeason(env, now) {
    const pars = env.pars || FALLBACK_PARS;
    const toPts = env.scoreToPoints, best3 = env.calculateHolePointsForScores, pay = env.calculateMoneyGamePayouts;
    const rng = mulberry32(20261207);
    const dates = lastSaturdays(env.weeks || ROUNDS, now || new Date()).reverse();
    const rows = [], cards = [];
    let id = 0;
    dates.forEach((date, di) => {
      const field = GOLFERS.map(g => ({ g, k: rng() })).sort((a, b) => a.k - b.k).map(x => x.g);   // everyone plays; seeded shuffle
      const nTeams = Math.min(8, Math.max(2, Math.ceil(field.length / 4)));
      const teams = Array.from({ length: nTeams }, (_, i) => ({ id: i + 1, members: [] }));
      field.forEach((g, i) => teams[i % nTeams].members.push(g));
      const rounds = {};
      field.forEach(g => { rounds[g.id] = genRound(g.hcp, rng, pars); });
      cards.push({ round: di + 1, game_date: date, pot: field.length * 20,
        teams: teams.map(t => ({ team_id: t.id, captain_id: t.members[0].id, player_ids: t.members.map(m => m.id) })),
        scores: Object.fromEntries(field.map(g => [g.id, rounds[g.id].scores.slice()])) });
      const teamRows = teams.map(t => {
        let front = 0, back = 0;
        for (let h = 0; h < 18; h++) {
          const ps = {};
          t.members.forEach(m => { ps[m.id] = rounds[m.id].scores[h]; });
          const pts = best3(ps, pars[h]);
          if (h < 9) front += pts; else back += pts;
        }
        return { team: { id: t.id }, players: t.members, front, back, total: front + back, _t: t };
      });
      const standings = teamRows.slice().sort((a, b) => b.total - a.total);
      const payoutData = pay(standings, field.length * 20);
      const cat = payoutData.categories || {};
      standings.forEach((row, ri) => {
        const teamPayout = Number((payoutData.payouts.get(String(row.team.id)) || {}).grandTotal || 0);
        const per = row.players.length ? teamPayout / row.players.length : 0;
        const won = f => (!payoutData.everyTeamTied && cat[f] && cat[f].winners.some(w => String(w.team.id) === String(row.team.id)) ? 1 : 0);
        const place = ri + 1;
        row.players.forEach((g, gi) => {
          const r = rounds[g.id];
          const points = r.scores.reduce((a, s, h) => a + toPts(s, pars[h]), 0);
          const item = {
            player: { id: g.id, name: g.name, league_player_id: g.id }, team: { id: row.team.id },
            teamPlace: place, teamFront: row.front, teamBack: row.back, teamTotal: row.total,
            roundScore: r.total, playerPoints: points, moneyWon: Number(per.toFixed(2)),
            birdies: r.scores.filter((s, h) => s < pars[h]).length,
            frontWin: won('front'), backWin: won('back'), totalWin: won('total'),
            isCaptain: gi === 0, completeTie: !!payoutData.everyTeamTied,
            totalPush: !!cat.total?.push
          };
          const stamp = date + 'T14:30:00.000Z';
          const base = env.buildCanonicalHistoryPayload ? env.buildCanonicalHistoryPayload(item, date, 'Demo') : localPayload(item, date);
          rows.push(Object.assign({}, base, { id: ++id, team_name: 'Team ' + row.team.id, created_at: stamp, finalized_at: stamp, finalized_by: 'Demo' }));
        });
      });
    });
    return { rows, cards };
  }
  // Same fields the app writes when a round is finalized (used only if the page's builder is not available).
  function localPayload(i, dateKey) {
    const won = !i.totalPush && Number(i.teamPlace) === 1;
    return {
      league_player_id: i.player.league_player_id, player_id: i.player.league_player_id, player_name: i.player.name, name: i.player.name,
      game_date: dateKey, date: dateKey, season: String(dateKey).slice(0, 4), team_id: i.team.id, team_name: 'Team ' + i.team.id,
      place: i.teamPlace, finish: i.teamPlace, position: i.teamPlace, won, is_winner: won,
      result: won ? 'win' : ((i.totalPush || i.completeTie) ? 'push' : 'played'), is_captain: !!i.isCaptain, was_captain: !!i.isCaptain, captain: !!i.isCaptain,
      captain_win: i.isCaptain && won ? 1 : 0, round_score: i.roundScore, stroke_score: i.roundScore, points: i.playerPoints,
      total_points: i.playerPoints, front_score: i.teamFront, back_score: i.teamBack, total_score: i.playerPoints, team_total: i.teamTotal,
      money_won: i.moneyWon, winnings: i.moneyWon, payout: i.moneyWon, front_win: i.frontWin, back_win: i.backWin, total_win: i.totalWin,
      birdies: i.birdies
    };
  }

  function legacySheetCsv(history) {
    const by = {};
    history.forEach(r => { (by[r.player_name] = by[r.player_name] || []).push(r); });
    const lines = ['Player,Rounds,Last Round,Avg'];
    GOLFERS.forEach(g => {
      const rs = (by[g.name] || []).slice().sort((a, b) => String(a.game_date).localeCompare(String(b.game_date)));
      if (!rs.length) return;
      const avg = rs.reduce((a, r) => a + r.stroke_score, 0) / rs.length;
      lines.push([g.name, rs.length, rs[rs.length - 1].stroke_score, avg.toFixed(1)].join(','));
    });
    return lines.join('\n');
  }

  // Round 11 (today) starts ready: every demo golfer is signed up and approved, on one of 3 teams with a captain,
  // rosters submitted so Live Scoring is open. Same snake draft (strongest first) the demo "Pick captains & teams" tool uses.
  const todayPlayerId = n => 'd3310000-0000-4000-8000-' + String(100000000000 + n).slice(1);
  function todayRoster(at) {
    const sorted = GOLFERS.slice().sort((a, b) => a.hcp - b.hcp);
    const nTeams = 3;
    const teams = Array.from({ length: nTeams }, (_, i) => ({ id: i + 1, members: [] }));
    sorted.slice(0, nTeams).forEach((g, i) => teams[i].members.push(g));
    let dir = 1, t = 0;
    sorted.slice(nTeams).forEach(g => {
      teams[t].members.push(g);
      t += dir;
      if (t >= nTeams) { t = nTeams - 1; dir = -1; }
      if (t < 0) { t = 0; dir = 1; }
    });
    const rows = [], caps = {};
    teams.forEach(tm => tm.members.forEach((g, i) => {
      if (i === 0) caps[tm.id] = todayPlayerId(g.n);
      rows.push({ id: todayPlayerId(g.n), name: g.name, league_player_id: g.id, course: 'Cliffside Golf Club', status: 'approved',
        team: tm.id, is_captain: i === 0, registered_at: at, device_token: null });
    }));
    return { rows, caps };
  }
  function seedTodayRoster(db, at) {
    const r = todayRoster(at);
    db.tables.players = r.rows;
    db.tables.teams.forEach(tm => {
      if (r.caps[tm.id]) { tm.captain_id = r.caps[tm.id]; tm.roster_submitted = true; tm.roster_submitted_at = at; }
    });
    const app = db.tables.settings.find(s => s.key === 'app');
    if (app) { app.teams_submitted = true; app.game_started = true; }
    db.demo_today = todayKeyOf(new Date(at));
  }
  const pad2 = n => String(n).padStart(2, '0');
  const todayKeyOf = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());

  // ------------------------------------------------------------------------------------------------ fake database
  const TABLES = ['players', 'teams', 'settings', 'league_players', 'player_profiles', 'game_history', 'live_team_scores',
    'notifications', 'announcements', 'activity_log', 'season_awards', 'special_awards', 'scores', 'daily_captains'];
  const NUM_ID = { teams: 1, notifications: 1, game_history: 1, activity_log: 1, announcements: 1, season_awards: 1, special_awards: 1 };
  const UNIQUE = {
    league_players: [['normalized_name']], settings: [['key']], teams: [['team_number']],
    live_team_scores: [['game_date', 'team_id']], player_profiles: [['player_id']]
  };

  function uuid() {
    const c = root.crypto;
    if (c && c.randomUUID) return c.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
  }
  const clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

  function freshDb(env, now) {
    const t0 = (now || new Date()).toISOString();
    const db = { v: DB_VERSION, seq: {}, tables: {} };
    TABLES.forEach(t => { db.tables[t] = []; });
    for (let n = 1; n <= 8; n++) {
      db.tables.teams.push({ id: n, team_number: n, captain_id: null, team_name: null, team_score: null, score_submitted_at: null,
        front_score: null, back_score: null, roster_submitted: false, roster_submitted_at: null, created_at: t0 });
    }
    db.seq.teams = 8;
    db.tables.settings.push({
      key: 'app', value: null, game_started: false, game_ended: false, cutoff_time: '23:59', open_time: '00:00', registration_closed: false,
      team_mode: 'auto', num_teams: 3, teams_submitted: false, draft_mode: 'down_down_up', draft_first_team: 1, draft_custom_sequence: '',
      draft_default_mode: 'down_down_up', draft_default_first_team: 1, draft_default_custom_sequence: '', updated_at: t0
    });
    GOLFERS.forEach(g => {
      db.tables.league_players.push({ id: g.id, name: g.name, normalized_name: g.name.toLowerCase(), active: true, created_at: t0, updated_at: t0 });
    });
    const season = buildSeason(env, now);
    const hist = season.rows;
    db.tables.game_history = hist;
    db.demo_cards = season.cards;         // hole-by-hole cards behind the history (demo-only; the app has no table for these)
    seedTodayRoster(db, t0);              // round 11 is ready to play: 12 signed up + approved, 3 teams of 4 with captains, rosters submitted
    db.seq.game_history = hist.length;
    if (env.scheduleJson) db.tables.settings.push({ key: 'weekly_schedule', value: env.scheduleJson, updated_at: t0 });
    return db;
  }

  // ---- PostgREST-style query over the in-memory tables
  const looseEq = (a, b) => (a === null || a === undefined || b === null || b === undefined) ? (a == null && b == null) : String(a) === String(b);
  function cmp(a, b) {
    if (a == null && b == null) return 0;
    if (a == null) return 1;           // nulls last (ascending)
    if (b == null) return -1;
    const na = Number(a), nb = Number(b);
    if (typeof a !== 'object' && typeof b !== 'object' && a !== '' && b !== '' && Number.isFinite(na) && Number.isFinite(nb) && !/^\d{4}-\d{2}/.test(String(a))) return na - nb;
    const sa = String(a), sb = String(b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  }
  function testOp(row, col, op, val) {
    const v = row[col];
    switch (op) {
      case 'eq': return looseEq(v, val);
      case 'neq': return !looseEq(v, val);
      case 'gt': return v != null && cmp(v, val) > 0;
      case 'gte': return v != null && cmp(v, val) >= 0;
      case 'lt': return v != null && cmp(v, val) < 0;
      case 'lte': return v != null && cmp(v, val) <= 0;
      case 'is': return val === null || val === 'null' ? v == null : String(v) === String(val);
      case 'in': return (Array.isArray(val) ? val : String(val).replace(/^\(|\)$/g, '').split(',')).some(x => looseEq(v, String(x).replace(/^"|"$/g, '')));
      case 'like': case 'ilike': {
        const re = new RegExp('^' + String(val).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', op === 'ilike' ? 'i' : '');
        return re.test(String(v == null ? '' : v));
      }
      default: return true;
    }
  }
  function splitTop(s) {
    const out = []; let cur = '', q = false, depth = 0;
    for (const ch of s) {
      if (ch === '"') q = !q;
      if (!q && ch === '(') depth++;
      if (!q && ch === ')') depth--;
      if (ch === ',' && !q && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }
  function parseOr(str) {
    return splitTop(String(str)).map(part => {
      const m = part.match(/^([a-z_0-9]+)\.(eq|neq|gt|gte|lt|lte|is|like|ilike|in)\.(.*)$/i);
      if (!m) return () => true;
      let val = m[3].replace(/^"|"$/g, '');
      if (m[2] === 'is') val = val === 'null' ? null : val;
      return row => testOp(row, m[1], m[2].toLowerCase(), val);
    });
  }

  function makeStore(getDb, save, emit, onExec) {
    function error(code, message) { return { data: null, error: { code, message, details: null, hint: null }, count: null, status: 400, statusText: 'Bad Request' }; }
    function ok(data) { return { data, error: null, count: null, status: 200, statusText: 'OK' }; }

    function defaults(table, row, db) {
      const r = Object.assign({}, row);
      if (r.id === undefined && table !== 'settings' && table !== 'player_profiles') {
        if (NUM_ID[table]) r.id = (db.seq[table] = (db.seq[table] || 0) + 1);
        else r.id = uuid();
      } else if (typeof r.id === 'number' && NUM_ID[table]) db.seq[table] = Math.max(db.seq[table] || 0, r.id);
      const now = new Date().toISOString();
      if (table === 'players' && !r.registered_at) r.registered_at = now;
      if (table !== 'settings' && table !== 'live_team_scores' && !r.created_at) r.created_at = now;
      if (table === 'players') {
        if (r.status === undefined) r.status = 'pending';
        if (r.is_captain === undefined) r.is_captain = false;
        if (r.team === undefined) r.team = null;
        if (r.score === undefined) r.score = null;
      }
      return r;
    }
    function conflictsWith(table, rows, row, ignore) {
      for (const cols of (UNIQUE[table] || [])) {
        const hit = rows.find(x => x !== ignore && cols.every(c => looseEq(x[c], row[c])));
        if (hit) return cols;
      }
      return null;
    }

    function exec(q) {
      if (onExec) { try { onExec(q.table, q.op); } catch (_) {} }
      const db = getDb();
      const rows = db.tables[q.table] || (db.tables[q.table] = []);
      const match = row => q.filters.every(f => f(row)) ;
      let result;
      if (q.op === 'select') {
        let out = rows.filter(match).map(clone);
        if (q._order.length) {
          out.sort((a, b) => {
            for (const o of q._order) { const c = cmp(a[o.col], b[o.col]); if (c) return o.asc ? c : -c; }
            return 0;
          });
        }
        if (q._limit != null) out = out.slice(0, q._limit);
        result = out;
      } else if (q.op === 'insert' || q.op === 'upsert') {
        const list = Array.isArray(q.payload) ? q.payload : [q.payload];
        const saved = [];
        for (const raw of list) {
          let existing = null;
          if (q.op === 'upsert') {
            const cols = String((q.opts && q.opts.onConflict) || 'id').split(',').map(s => s.trim());
            if (cols.every(c => raw[c] !== undefined)) existing = rows.find(x => cols.every(c => looseEq(x[c], raw[c])));
          }
          if (existing) {
            const old = clone(existing);
            Object.assign(existing, clone(raw));
            saved.push(existing);
            emit(q.table, 'UPDATE', existing, old);
          } else {
            const row = defaults(q.table, clone(raw), db);
            const bad = conflictsWith(q.table, rows, row);
            if (bad) {
              if (q.opts && q.opts.ignoreDuplicates) continue;
              return error('23505', 'duplicate key value violates unique constraint "' + q.table + '_' + bad.join('_') + '_key"');
            }
            rows.push(row);
            saved.push(row);
            emit(q.table, 'INSERT', row, null);
          }
        }
        result = q.returning ? saved.map(clone) : null;
      } else if (q.op === 'update') {
        const hit = rows.filter(match);
        hit.forEach(r => {
          const old = clone(r);
          Object.assign(r, clone(q.payload));
          emit(q.table, 'UPDATE', r, old);
        });
        result = q.returning ? hit.map(clone) : null;
      } else if (q.op === 'delete') {
        const gone = rows.filter(match);
        gone.forEach(r => {
          rows.splice(rows.indexOf(r), 1);
          if (q.table === 'players') {          // same rule as the real database: teams.captain_id → null when the player is deleted
            db.tables.teams.forEach(t => { if (looseEq(t.captain_id, r.id)) { const o = clone(t); t.captain_id = null; emit('teams', 'UPDATE', t, o); } });
          }
          emit(q.table, 'DELETE', null, r);
        });
        result = q.returning ? gone.map(clone) : null;
      }
      save();
      if (q._single || q._maybe) {
        const arr = Array.isArray(result) ? result : (result ? [result] : []);
        if (arr.length === 1) return ok(arr[0]);
        if (!arr.length && q._maybe) return ok(null);
        return error('PGRST116', 'JSON object requested, multiple (or no) rows returned');
      }
      return ok(result);
    }

    class Q {
      constructor(table) { this.table = table; this.op = 'select'; this.filters = []; this._order = []; this._limit = null; this.payload = null; this.opts = {}; this.returning = false; this._single = false; this._maybe = false; }
      select() { if (this.op !== 'select') this.returning = true; return this; }
      insert(p, o) { this.op = 'insert'; this.payload = p; this.opts = o || {}; return this; }
      upsert(p, o) { this.op = 'upsert'; this.payload = p; this.opts = o || {}; return this; }
      update(p) { this.op = 'update'; this.payload = p; return this; }
      delete() { this.op = 'delete'; return this; }
      _f(col, op, val) { this.filters.push(row => testOp(row, col, op, val)); return this; }
      eq(c, v) { return this._f(c, 'eq', v); }
      neq(c, v) { return this._f(c, 'neq', v); }
      gt(c, v) { return this._f(c, 'gt', v); }
      gte(c, v) { return this._f(c, 'gte', v); }
      lt(c, v) { return this._f(c, 'lt', v); }
      lte(c, v) { return this._f(c, 'lte', v); }
      is(c, v) { return this._f(c, 'is', v); }
      in(c, v) { return this._f(c, 'in', v); }
      like(c, v) { return this._f(c, 'like', v); }
      ilike(c, v) { return this._f(c, 'ilike', v); }
      match(o) { Object.keys(o || {}).forEach(k => this._f(k, 'eq', o[k])); return this; }
      not(c, op, v) { this.filters.push(row => !testOp(row, c, String(op).toLowerCase(), v)); return this; }
      or(str) { const parts = parseOr(str); this.filters.push(row => parts.some(p => p(row))); return this; }
      order(col, o) { this._order.push({ col, asc: !(o && o.ascending === false) }); return this; }
      limit(n) { this._limit = n; return this; }
      range() { return this; }
      single() { this._single = true; return this; }
      maybeSingle() { this._maybe = true; return this; }
      then(res, rej) { return Promise.resolve().then(() => exec(this)).then(res, rej); }
      catch(rej) { return this.then(undefined, rej); }
      finally(f) { return this.then(v => { f(); return v; }, e => { f(); throw e; }); }
    }
    return { from: table => new Q(table), exec };
  }

  // ------------------------------------------------------------------------------------------------ boot
  const api = {
    active: false, blocked: [], realClientCalls: 0, GOLFERS,
    ROUNDS, _gen: { mulberry32, genRound, buildHistory, buildSeason, lastSaturdays, legacySheetCsv, freshDb, makeStore, tilted, sampleDiff, FALLBACK_PARS, DEFAULT_HCP },
    hcpFor(player) {
      if (!player) return DEFAULT_HCP;
      const byId = GOLFERS.find(g => g.id === String(player.league_player_id || ''));
      if (byId) return byId.hcp;
      const nm = String(player.name || '').trim().toLowerCase();
      const byName = GOLFERS.find(g => g.name.toLowerCase() === nm);
      return byName ? byName.hcp : DEFAULT_HCP;
    }
  };
  root.MGCDemo = api;

  let realLS = null, realSS = null;
  try { realLS = root.localStorage; } catch (_) {}
  try { realSS = root.sessionStorage; } catch (_) {}
  const search = (root.location && root.location.search) || '';
  const params = (typeof URLSearchParams !== 'undefined') ? new URLSearchParams(search) : { get: () => null };
  if (realSS) {
    try {
      if (params.get('demo') === '1') realSS.setItem(FLAG, '1');
      if (params.get('demo') === '0') realSS.removeItem(FLAG);
    } catch (_) {}
  }
  let on = params.get('demo') === '1';
  if (params.get('demo') !== '0' && !on && realSS) { try { on = realSS.getItem(FLAG) === '1'; } catch (_) {} }
  api.active = !!on;

  // Entering and leaving work in every mode.
  api.enter = function () {
    try { if (realSS) realSS.setItem(FLAG, '1'); } catch (_) {}
    const loc = root.location;
    loc.href = (loc.pathname || '/') + '?demo=1';
  };
  api.exit = function () {
    try { if (realSS) realSS.removeItem(FLAG); } catch (_) {}
    const loc = root.location;
    loc.replace(loc.pathname || '/');
  };
  api.tile = function () { if (api.active) api.openTools(); else api.enter(); };

  if (!api.active) {
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    return;
  }

  // ================================================================ everything below only runs in demo mode
  const doc = root.document;
  const blocked = api.blocked;
  const note = what => { blocked.push(what); try { root.console && root.console.info('[demo] blocked:', what); } catch (_) {} };

  // The weekly schedule saves on this device only (never through the server), even if this page is on the live address.
  root.MGC_SCHEDULER_REMOTE_WRITES = false;

  // ---- 1. localStorage → demo namespace (a Proxy, so Object.keys(localStorage) and localStorage.key still work)
  const demoLS = (function () {
    const mine = () => { const ks = []; if (realLS) for (let i = 0; i < realLS.length; i++) { const k = realLS.key(i); if (k && k.indexOf(PREFIX) === 0) ks.push(k.slice(PREFIX.length)); } return ks; };
    const visible = () => mine().filter(k => k.indexOf('__') !== 0);
    const methods = {
      getItem: k => (realLS ? realLS.getItem(PREFIX + k) : null),
      setItem: (k, v) => { if (realLS) realLS.setItem(PREFIX + k, String(v)); },
      removeItem: k => { if (realLS) realLS.removeItem(PREFIX + k); },
      clear: () => { mine().filter(k => k.indexOf('__') !== 0).forEach(k => realLS.removeItem(PREFIX + k)); },
      key: i => visible()[i] || null
    };
    return new Proxy({}, {
      get: (t, p) => {
        if (p === 'length') return visible().length;
        if (typeof p === 'string' && methods[p]) return methods[p];
        if (typeof p === 'symbol') return undefined;
        const v = methods.getItem(p); return v === null ? undefined : v;
      },
      set: (t, p, v) => { methods.setItem(String(p), v); return true; },
      deleteProperty: (t, p) => { methods.removeItem(String(p)); return true; },
      has: (t, p) => visible().indexOf(String(p)) >= 0 || !!methods[p] || p === 'length',
      ownKeys: () => visible(),
      getOwnPropertyDescriptor: (t, p) => (visible().indexOf(String(p)) >= 0 ? { enumerable: true, configurable: true, writable: true, value: methods.getItem(String(p)) } : undefined)
    });
  })();
  try { Object.defineProperty(root, 'localStorage', { configurable: true, get: () => demoLS }); } catch (_) {}
  api._ls = demoLS;

  // ---- 2. network fence
  const csvNow = () => legacySheetCsv(getDbObj().tables.game_history);
  function urlOf(x) { try { return typeof x === 'string' ? x : (x && (x.url || x.href)) || String(x); } catch (_) { return ''; } }
  if (typeof root.fetch === 'function') {
    const realFetch = root.fetch.bind(root);
    root.fetch = function (input, init) {
      const u = urlOf(input);
      if (SUPABASE_HOST.test(u)) { note('fetch ' + u); return Promise.reject(new TypeError('Demo mode: the league database is not reachable from the demo.')); }
      if (SHEET_HOST.test(u)) { return Promise.resolve(new root.Response(csvNow(), { status: 200, headers: { 'Content-Type': 'text/csv' } })); }
      return realFetch(input, init);
    };
  }
  if (root.XMLHttpRequest && root.XMLHttpRequest.prototype) {
    const proto = root.XMLHttpRequest.prototype, realOpen = proto.open;
    proto.open = function (method, url) {
      if (SUPABASE_HOST.test(urlOf(url))) { note('xhr ' + url); throw new Error('Demo mode: the league database is not reachable from the demo.'); }
      return realOpen.apply(this, arguments);
    };
  }
  if (typeof root.WebSocket === 'function') {
    root.WebSocket = new Proxy(root.WebSocket, { construct(T, args) {
      if (SUPABASE_HOST.test(urlOf(args[0]))) { note('websocket ' + args[0]); throw new Error('Demo mode: realtime is not available in the demo.'); }
      return Reflect.construct(T, args);
    } });
  }
  if (root.navigator && typeof root.navigator.sendBeacon === 'function') {
    const realBeacon = root.navigator.sendBeacon.bind(root.navigator);
    try { root.navigator.sendBeacon = function (u, d) { if (SUPABASE_HOST.test(urlOf(u))) { note('beacon ' + u); return false; } return realBeacon(u, d); }; } catch (_) {}
  }
  try { if (root.navigator && root.navigator.serviceWorker) Object.defineProperty(root.navigator.serviceWorker, 'register', { configurable: true, value: () => Promise.reject(new Error('Demo mode: phone alerts are off.')) }); } catch (_) {}
  try { if (root.Notification) root.Notification.requestPermission = () => Promise.resolve('denied'); } catch (_) {}

  // ---- 3. the fake database client
  let dbObj = null;
  function loadSaved() { try { const raw = demoLS.getItem(DB_KEY); const d = raw ? JSON.parse(raw) : null; return d && d.v === DB_VERSION ? d : null; } catch (_) { return null; } }
  function pageEnv() {
    const env = {};
    const pick = (name, get) => { try { const v = get(); if (typeof v === 'function') env[name] = v; } catch (_) {} };
    pick('scoreToPoints', () => scoreToPoints);                                   // eslint-disable-line no-undef
    pick('calculateHolePointsForScores', () => calculateHolePointsForScores);     // eslint-disable-line no-undef
    pick('calculateMoneyGamePayouts', () => calculateMoneyGamePayouts);           // eslint-disable-line no-undef
    pick('buildCanonicalHistoryPayload', () => buildCanonicalHistoryPayload);     // eslint-disable-line no-undef
    try { if (typeof CLIFFSIDE_HOLES !== 'undefined') env.pars = CLIFFSIDE_HOLES.map(h => h.par); } catch (_) {}   // eslint-disable-line no-undef
    return env;
  }
  function scheduleJson() {
    try {
      const S = root.MGCScheduler;
      if (!S || !S.defaultSchedule) return null;
      const s = S.defaultSchedule();
      s.override = { date: S.ymdInEt(new Date()), mode: 'open' };       // registration starts OPEN so the demo works at any hour
      return JSON.stringify(s);
    } catch (_) { return null; }
  }
  const PLAY_KEY = '__play_as';          // demo-only: which golfer this device plays as (a league id, or 'admin')
  // A demo opened on a later day: yesterday's roster and rosters were cleared by the app's own daily reset (in memory).
  // Put today's round back the way the demo starts, so the sales demo is never a dead end.
  function rolloverToday(db) {
    const today = todayKeyOf(new Date());
    if (!db) return false;
    if (db.demo_today === today && (db.tables.players || []).length) return false;
    db.demo_today = today;
    if (!(db.tables.players || []).length) {
      seedTodayRoster(db, new Date().toISOString());
    } else {
      const start = new Date(); start.setHours(0, 0, 0, 0);
      const at = new Date().toISOString();
      db.tables.players.forEach(p => { if (!p.registered_at || new Date(p.registered_at) < start) p.registered_at = at; });
      const used = new Set(db.tables.players.map(p => Number(p.team)).filter(Boolean));
      db.tables.teams.forEach(tm => { if (used.has(Number(tm.id))) { tm.roster_submitted = true; tm.roster_submitted_at = at; } });
    }
    persist();
    return true;
  }
  function getDbObj() {
    if (dbObj) return dbObj;
    dbObj = loadSaved();
    if (dbObj) rolloverToday(dbObj);
    if (!dbObj) {
      const env = pageEnv();
      if (!env.scoreToPoints || !env.calculateHolePointsForScores || !env.calculateMoneyGamePayouts) {
        throw new Error('Demo mode could not find the scoring functions.');
      }
      env.scheduleJson = scheduleJson();
      dbObj = freshDb(env, new Date());
      try { if (typeof roundDateKey === 'function') demoLS.setItem('gmg_last_reset_date', roundDateKey()); } catch (_) {}   // eslint-disable-line no-undef
      persist();
    }
    return dbObj;
  }
  function persist() { try { demoLS.setItem(DB_KEY, JSON.stringify(dbObj)); } catch (_) {} }
  api._db = () => getDbObj();

  const channels = [];
  function emit(table, type, row, old) {
    channels.forEach(ch => ch.handlers.forEach(h => {
      if (h.table && h.table !== table) return;
      if (h.event !== '*' && h.event !== type) return;
      setTimeout(() => { try { h.cb({ schema: 'public', table, eventType: type, commit_timestamp: new Date().toISOString(), new: row ? clone(row) : {}, old: old ? clone(old) : {}, errors: null }); } catch (_) {} }, 0);
    }));
  }
  // Every read/write the app makes in demo lands here (in memory). Kept as a list so tests can prove where writes went.
  api.ops = [];
  const store = makeStore(getDbObj, persist, emit, (table, op) => { if (api.ops.length < 5000) api.ops.push(op + ' ' + table); });

  function makeChannel() {
    const ch = { handlers: [] };
    ch.on = function (kind, filter, cb) { ch.handlers.push({ table: filter && filter.table, event: (filter && filter.event) || '*', cb }); return ch; };
    ch.subscribe = function (cb) { if (typeof cb === 'function') setTimeout(() => cb('SUBSCRIBED'), 0); return ch; };
    ch.unsubscribe = function () { const i = channels.indexOf(ch); if (i >= 0) channels.splice(i, 1); return Promise.resolve('ok'); };
    channels.push(ch);
    return ch;
  }
  const fakeClient = {
    __mgcDemo: true,
    from: t => store.from(t),
    rpc: async (name) => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.' + name + ' in the schema cache (demo mode has no server functions)' } }),
    channel: () => makeChannel(),
    removeChannel: ch => (ch && ch.unsubscribe ? ch.unsubscribe() : Promise.resolve('ok')),
    removeAllChannels: () => { channels.length = 0; return Promise.resolve([]); },
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({ data: { user: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signInWithOtp: async () => ({ data: {}, error: { message: 'Sign-in is turned off in Demo mode.' } }),
      verifyOtp: async () => ({ data: {}, error: { message: 'Sign-in is turned off in Demo mode.' } }),
      signOut: async () => ({ error: null })
    },
    storage: { from: () => ({
      upload: async () => ({ data: null, error: { message: 'Photo uploads are turned off in Demo mode.' } }),
      remove: async () => ({ data: null, error: { message: 'Photo uploads are turned off in Demo mode.' } }),
      getPublicUrl: () => ({ data: { publicUrl: '' } })
    }) },
    functions: { invoke: async () => ({ data: null, error: { message: 'Not available in Demo mode.' } }) }
  };
  api.client = fakeClient;
  const realSupabase = root.supabase;
  root.supabase = Object.assign({}, realSupabase && typeof realSupabase === 'object' ? realSupabase : {}, {
    createClient: function () { return fakeClient; }     // the real createClient is never called in demo mode
  });

  // ---- 4. banner, tools sheet, and the "I am" switcher
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const css = `
body.mgc-demo{padding-top:28px !important}
#mgc-demo-bar{position:fixed;top:0;left:0;right:0;z-index:2147483000;height:28px;box-sizing:border-box;display:flex;align-items:center;gap:6px;padding:0 8px;background:#2e1065;color:#e9d5ff;font:600 11px/1 system-ui,sans-serif;border-bottom:1px solid rgba(192,132,252,.35)}
#mgc-demo-bar b{color:#f5d0fe;letter-spacing:.12em;font-weight:900;font-size:10px}
#mgc-demo-bar span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.85}
#mgc-demo-bar button{border:1px solid rgba(216,180,254,.4);border-radius:999px;padding:3px 9px;font:700 11px system-ui,sans-serif;background:transparent;color:#f3e8ff;white-space:nowrap}
#mgc-demo-bar button.pri{background:rgba(192,132,252,.22)}
#mgc-demo-sheet{position:fixed;inset:0;z-index:2147483100;background:rgba(0,0,0,.6);display:none;align-items:flex-end;justify-content:center}
#mgc-demo-sheet.open{display:flex}
#mgc-demo-sheet .box{width:min(560px,100%);max-height:88vh;overflow:auto;background:#0b1220;color:#f1f5f9;border-radius:18px 18px 0 0;padding:14px 14px 22px;font:600 14px/1.35 system-ui,sans-serif;border-top:3px solid #c026d3}
#mgc-demo-sheet h3{font:900 18px system-ui,sans-serif;margin:2px 0 4px}
#mgc-demo-sheet h4{margin:14px 0 6px;font:900 12px system-ui,sans-serif;letter-spacing:.1em;color:#d8b4fe;text-transform:uppercase}
#mgc-demo-sheet .row{display:flex;gap:8px;flex-wrap:wrap;margin:6px 0}
#mgc-demo-sheet button,#mgc-demo-sheet select{border:1px solid #334155;background:#16233a;color:#f1f5f9;border-radius:11px;padding:11px 12px;font:800 14px system-ui,sans-serif;flex:1 1 150px;min-height:44px;text-align:left}
#mgc-demo-sheet button.go{background:#6d28d9;border-color:#8b5cf6}
#mgc-demo-sheet button.warn{background:#3b1d1d;border-color:#7f1d1d}
#mgc-demo-sheet .msg{color:#86efac;min-height:20px;margin-top:6px}
#mgc-demo-sheet small{color:#94a3b8;font-weight:600}
.mgc-demo-fill{margin:12px 0;padding:10px;border:1px dashed #c026d3;border-radius:12px;background:rgba(192,38,211,.08)}
.mgc-demo-fill button{margin:4px 6px 4px 0;border:0;border-radius:10px;padding:10px 12px;background:#6d28d9;color:#fff;font:800 13px system-ui,sans-serif}
body.mgc-demo #account-banner,body.mgc-demo #quick-nav-account,body.mgc-demo #mgc-admin-captains,body.mgc-demo #mgc-admin-registration{display:none !important}
body.mgc-demo .quick-nav-panel{top:36px !important;max-height:calc(100vh - 44px) !important}
body.mgc-demo #view-money-central > .header{top:36px !important}
body.mgc-demo .admin-sidebar{top:36px !important}
@media (min-width:1100px){body.mgc-demo{padding-top:28px !important}}
`;
  function addStyle() { if (!doc || doc.getElementById('mgc-demo-css')) return; const s = doc.createElement('style'); s.id = 'mgc-demo-css'; s.textContent = css; (doc.head || doc.documentElement).appendChild(s); }

  const say = t => { const m = doc.getElementById('mgc-demo-msg'); if (m) m.textContent = t || ''; };
  const app = () => { try { return appState; } catch (_) { return null; } };         // eslint-disable-line no-undef
  const fn = n => (typeof root[n] === 'function' ? root[n] : null);
  async function reload() { if (fn('loadAllData')) await root.loadAllData(); if (fn('renderHome')) root.renderHome(); }

  function approvedPlayers() { const a = app(); return a ? a.players.filter(p => p.status === 'approved') : []; }
  const stateLine = () => {
    const a = app(); if (!a) return '';
    const ap = approvedPlayers();
    const teams = a.teams ? a.players.filter(p => p.status === 'approved' && p.team).length : 0;
    return ap.length + ' golfers signed up · ' + teams + ' on teams';
  };

  async function signUp(count) {
    await reload();
    const have = new Set(app().players.map(p => String(p.league_player_id || '')));
    const todo = GOLFERS.filter(g => !have.has(g.id)).slice(0, count);
    if (!todo.length) return 'All ' + GOLFERS.length + ' demo golfers are already signed up.';
    // The same table write a signed-in golfer's "Register to Play Today" makes: approved, linked to their profile.
    for (const g of todo) {
      await fakeClient.from('players').insert([{ name: g.name, league_player_id: g.id, course: 'Cliffside Golf Club', status: 'approved', team: null, is_captain: false, registered_at: new Date().toISOString() }]);
    }
    await reload();
    return todo.length + ' golfers signed up. ' + stateLine();
  }

  // Captains + teams using the app's own admin functions (assign captain, assign player, submit teams).
  async function pickTeams() {
    await reload();
    const need = ['assignCaptainToTeam', 'assignPlayerToTeam', 'submitTeams', 'getActiveTeams'];
    if (need.some(n => !fn(n))) return 'Team tools are not ready yet.';
    const players = approvedPlayers();
    if (players.length < 4) return 'Sign up at least 4 golfers first.';
    const teams = root.getActiveTeams();
    const byStrength = players.slice().sort((a, b) => api.hcpFor(a) - api.hcpFor(b));
    const captains = byStrength.slice(0, teams.length);
    for (let i = 0; i < teams.length; i++) await root.assignCaptainToTeam(captains[i].id, teams[i].id);
    const rest = byStrength.slice(teams.length);
    let dir = 1, t = 0;
    for (const p of rest) {                       // snake order, strongest first, like a fair draft
      await root.assignPlayerToTeam(p.id, teams[t].id);
      t += dir;
      if (t >= teams.length) { t = teams.length - 1; dir = -1; }
      if (t < 0) { t = 0; dir = 1; }
    }
    await root.submitTeams();
    await reload();
    return teams.length + ' teams picked with captains. ' + stateLine();
  }

  const roundCache = {};
  function roundFor(player, fresh) {
    const key = String(player.id);
    if (fresh || !roundCache[key]) {
      const pars = (function () { try { return CLIFFSIDE_HOLES.map(h => h.par); } catch (_) { return FALLBACK_PARS; } })();   // eslint-disable-line no-undef
      roundCache[key] = genRound(api.hcpFor(player), Math.random, pars).scores;
    }
    return roundCache[key];
  }
  function teamPlayers(teamId) { return approvedPlayers().filter(p => String(p.team) === String(teamId)); }

  // Whole 18-hole scorecards for every team, written in the exact shape the captain's "Submit Hole" writes.
  async function fillAllTeams() {
    await reload();
    const teams = root.getActiveTeams ? root.getActiveTeams() : [];
    let n = 0;
    for (const team of teams) {
      const ps = teamPlayers(team.id);
      if (!ps.length) continue;
      const data = { currentHole: 18, scores: {} };
      ps.forEach(p => roundFor(p, true));
      for (let h = 1; h <= 18; h++) {
        const par = root.getHoleInfo(h).par;
        const playerScores = {};
        ps.forEach(p => { playerScores[p.id] = roundCache[String(p.id)][h - 1]; });
        data.scores[String(h)] = { hole: h, par, playerScores, holePoints: root.calculateHolePointsForScores(playerScores, par), submittedAt: new Date().toISOString() };
      }
      root.localStorage.setItem(root.getLiveScoreStorageKey(team.id), JSON.stringify(data));
      await root.persistTeamLiveScoreToDb(team.id, data);
      n++;
    }
    try { const a = app(); if (a && a.myTeam && typeof liveScoreState !== 'undefined') { const mine = root.loadTeamLiveScore(a.myTeam); liveScoreState.scores = mine.scores; liveScoreState.currentHole = mine.currentHole; } } catch (_) {}   // eslint-disable-line no-undef
    await reload();
    if (fn('renderLiveScorecard')) root.renderLiveScorecard();
    return n ? 'Filled 18 holes for ' + n + ' teams.' : 'No teams with players yet. Pick teams first.';
  }

  // Same write the captain's "Submit Official Team Score" makes: players.score = the team's total.
  async function submitAllTeams() {
    await reload();
    const teams = root.getActiveTeams ? root.getActiveTeams() : [];
    let n = 0;
    for (const team of teams) {
      const ps = teamPlayers(team.id);
      if (!ps.length) continue;
      const totals = root.getTeamMoneyTotals(team.id);
      if (!totals.total && !Object.keys(root.loadTeamLiveScore(team.id).scores).length) continue;
      await fakeClient.from('players').update({ score: totals.total }).in('id', ps.map(p => p.id));
      n++;
    }
    await reload();
    ['renderLiveStandings', 'renderLiveResults', 'renderLeaderboard', 'renderMoneyGameCentral', 'updateRoundFinalizeAdmin'].forEach(f => { try { if (fn(f)) root[f](); } catch (_) {} });
    return n ? 'Submitted official scores for ' + n + ' teams. Money Game results are ready.' : 'Nothing to submit yet. Fill the scorecards first.';
  }

  async function viewAs(id) {
    const a = app();
    const ls = root.localStorage;
    let p = null;
    if (!id) {
      // deleteProperty goes through the demo storage proxy (a bare removeItem() call on the proxy is not the proxy's method)
      ['gmg_player_id', 'gmg_player_name'].forEach(k => { try { delete ls[k]; } catch (_) {} });
      try { ls.removeItem('gmg_player_id'); ls.removeItem('gmg_player_name'); } catch (_) {}
      try { ls.removeItem(root.getCaptainAccessKey()); } catch (_) {}
      if (a) a.myPlayerName = '';            // otherwise the app re-links this device by name on the next render
      try { ls.removeItem('gmg_league_player_id'); } catch (_) {}
    } else {
      p = a.players.find(x => String(x.id) === String(id));
      if (!p) return 'That golfer is not signed up today.';
      ls.setItem('gmg_player_id', String(p.id));
      ls.setItem('gmg_player_name', p.name);
      if (a) a.myPlayerName = p.name;
      const team = a.teams.find(t => String(t.id) === String(p.team));
      try {
        if (p.is_captain && team) ls.setItem(root.getCaptainAccessKey(), JSON.stringify({ captainId: p.id, teamId: team.id, captainName: p.name, teamName: root.getTeamName(team.id), date: root.getTodayKey() }));
        else ls.removeItem(root.getCaptainAccessKey());
      } catch (_) {}
    }
    try { demoLS.setItem(PLAY_KEY, id ? String(p.league_player_id || '') || 'row:' + String(p.id) : 'admin'); } catch (_) {}
    await reload();
    try { if (fn('updateCaptainAccessUi')) root.updateCaptainAccessUi(); } catch (_) {}
    try { root.showView('view-home'); } catch (_) {}
    return id ? 'Now playing as ' + p.name + (p.is_captain ? ' (captain).' : '.') : 'Now viewing as the league admin (no golfer).';
  }

  async function finalizeRound() {
    if (!fn('finalizeRoundToLeague')) return 'Finalize is not ready.';
    const ok = await root.finalizeRoundToLeague();
    return ok ? 'Round posted to DEMO history.' : '';
  }

  function go(dest) {
    closeTools();
    try {
      if (dest === 'admin') root.quickNavGo('admin');
      else if (dest.indexOf('rtg:') === 0) { root.quickNavGo('admin'); setTimeout(() => root.MGCRunGame && root.MGCRunGame.go(dest.slice(4)), 60); }
      else root.quickNavGo(dest);
    } catch (_) {}
  }

  function sheetHtml() {
    const a = app();
    const players = a ? a.players.filter(p => p.status === 'approved') : [];
    const me = currentLinked();
    const opts = ['<option value="">League admin (no golfer)</option>'].concat(players.map(p =>
      '<option value="' + esc(p.id) + '"' + (me && String(me.id) === String(p.id) ? ' selected' : '') + '>' + esc(p.name) + (p.is_captain ? ' — captain' : '') + (p.team ? ' (' + esc(root.getTeamName ? root.getTeamName(p.team) : 'Team ' + p.team) + ')' : '') + '</option>'));
    return '<div class="box">' +
      '<h3>🎭 Demo league</h3><small>12 fictional golfers with ' + ROUNDS + ' rounds already played. Nothing here touches the real league.</small>' +
      '<h4>Play round ' + (ROUNDS + 1) + ' (today)</h4>' +
      '<div class="row"><button class="go" data-d="signup">1 · Sign up all ' + GOLFERS.length + ' golfers</button></div>' +
      '<div class="row"><button class="go" data-d="teams">2 · Pick captains &amp; teams</button></div>' +
      '<div class="row"><button class="go" data-d="fill">3 · 🎲 Auto-fill all scorecards</button><button class="go" data-d="submit">4 · Submit team scores</button></div>' +
      '<div class="row"><button class="go" data-d="finalize">5 · Finalize round</button><button data-d="go:money">See payouts</button></div>' +
      '<div class="msg" id="mgc-demo-msg"></div>' +
      '<h4>Go to</h4>' +
      '<div class="row"><button data-d="go:rtg:registration">Registration (open / close)</button><button data-d="go:rtg:players">Players</button><button data-d="go:rtg:teams">Teams &amp; captains</button>' +
      '<button data-d="go:myteam">Live scorecard</button><button data-d="go:money">Money Game</button><button data-d="go:stats">📊 Leaderboard</button><button data-d="go:history">History</button><button data-d="go:season">Season</button><button data-d="go:admin">Run the Game</button></div>' +
      '<h4>Play as</h4><small>Pick any of the 12 golfers. Captains can keep score.</small><div class="row"><select id="mgc-demo-as">' + opts.join('') + '</select><button class="go" data-d="as">Play as this golfer</button></div>' +
      '<h4>Demo</h4><div class="row"><button class="warn" data-d="reset">↺ Reset demo</button><button class="warn" data-d="exit">Exit demo</button><button data-d="close">Close</button></div>' +
      '</div>';
  }
  function sheet() {
    let s = doc.getElementById('mgc-demo-sheet');
    if (!s) {
      s = doc.createElement('div'); s.id = 'mgc-demo-sheet';
      s.addEventListener('click', async ev => {
        if (ev.target === s) return closeTools();
        const b = ev.target.closest && ev.target.closest('[data-d]'); if (!b) return;
        const d = b.getAttribute('data-d');
        try {
          if (d === 'close') return closeTools();
          if (d === 'exit') return api.exit();
          if (d === 'reset') { if (root.confirm && !root.confirm('Reset demo? Everything you did is cleared and the league goes back to its ' + ROUNDS + ' played rounds.')) return; return api.reset(); }
          if (d.indexOf('go:') === 0) return go(d.slice(3));
          say('Working…');
          let m = '';
          if (d === 'signup') m = await signUp(GOLFERS.length);
          else if (d === 'teams') m = await pickTeams();
          else if (d === 'fill') m = await fillAllTeams();
          else if (d === 'submit') m = await submitAllTeams();
          else if (d === 'finalize') { closeTools(); m = await finalizeRound(); }
          else if (d === 'as') m = await viewAs((doc.getElementById('mgc-demo-as') || {}).value);
          say(m);
          if (d !== 'finalize') refreshSheet(m);
        } catch (err) { say('Something went wrong: ' + (err && err.message ? err.message : err)); }
      });
      doc.body.appendChild(s);
    }
    return s;
  }
  function refreshSheet(msg) { const s = sheet(); const as = (doc.getElementById('mgc-demo-as') || {}).value; s.innerHTML = sheetHtml(); const sel = doc.getElementById('mgc-demo-as'); if (sel && as) sel.value = as; say(msg || ''); }
  function openTools() { const s = sheet(); refreshSheet(''); s.classList.add('open'); }
  function closeTools() { const s = doc.getElementById('mgc-demo-sheet'); if (s) s.classList.remove('open'); }
  api.openTools = openTools;
  api.viewAs = viewAs;            // used by the assistants' Demo "view as" chips

  api.reset = function () {
    try {
      const drop = [];
      for (let i = 0; i < realLS.length; i++) { const k = realLS.key(i); if (k && k.indexOf(PREFIX) === 0) drop.push(k); }
      drop.forEach(k => realLS.removeItem(k));
    } catch (_) {}
    dbObj = null;
    root.location.reload();
  };

  function mountBar() {
    if (!doc || !doc.body || doc.getElementById('mgc-demo-bar')) return;
    addStyle();
    doc.body.classList.add('mgc-demo');
    const bar = doc.createElement('div'); bar.id = 'mgc-demo-bar';
    bar.setAttribute('role', 'status');
    bar.innerHTML = '<b>DEMO MODE</b><span>Fictional league · nothing is saved</span><button class="pri" id="mgc-demo-tools-btn">Tools</button><button id="mgc-demo-exit-btn">Exit</button>';
    doc.body.insertBefore(bar, doc.body.firstChild);
    doc.getElementById('mgc-demo-tools-btn').addEventListener('click', openTools);
    doc.getElementById('mgc-demo-exit-btn').addEventListener('click', api.exit);
  }

  // ---- 5. small wrappers (presentation only; no scoring code)
  function wrapAll() {
    // Run the Game: no password in demo (it only ever shows fake data). The gate stays in the real app.
    if (typeof root.showAdminLogin === 'function' && !root.showAdminLogin.__demo) {
      const w = function () {
        try {
          const i = doc.getElementById('admin-password');
          if (i && typeof adminLogin === 'function' && typeof ADMIN_PASSWORD !== 'undefined') { i.value = ADMIN_PASSWORD; adminLogin(); i.value = ''; return; }   // eslint-disable-line no-undef
        } catch (_) {}
        return root.showView('view-admin');
      };
      w.__demo = true; root.showAdminLogin = w;
    }
    if (typeof root.setStatus === 'function' && !root.setStatus.__demo) {
      const origStatus = root.setStatus;
      const w = function (t) { return origStatus.call(this, 'Demo · ' + t); };
      w.__demo = true; root.setStatus = w;
    }
    // Live scorecard: add an auto-fill helper for this captain's team.
    if (typeof root.renderLiveScorecard === 'function' && !root.renderLiveScorecard.__demo) {
      const orig = root.renderLiveScorecard;
      const w = function () {
        const out = orig.apply(this, arguments);
        try { addFillBox(); } catch (_) {}
        return out;
      };
      w.__demo = true; root.renderLiveScorecard = w;
    }
  }
  function addFillBox() {
    const mount = doc.getElementById('live-scorecard'); const a = app();
    if (!mount || !a || !a.myTeam || mount.querySelector('.mgc-demo-fill')) return;
    if (!mount.querySelector('.hole-points-strip') && !mount.querySelector('.hole-par-line')) return;
    const box = doc.createElement('div'); box.className = 'mgc-demo-fill';
    box.innerHTML = '<b>🎭 Demo: auto-fill</b><br><small>Fills realistic scores for your team (real 18-hole totals, about 72–105 each). You still tap Submit.</small><br>' +
      '<button type="button" data-f="hole">🎲 This hole</button><button type="button" data-f="all">🎲 All 18 holes</button>';
    box.addEventListener('click', async ev => {
      const f = ev.target && ev.target.getAttribute && ev.target.getAttribute('data-f'); if (!f) return;
      try {
        const ps = root.getMyTeamPlayers();
        if (f === 'hole') {
          const h = liveScoreState.currentHole, par = root.getHoleInfo(h).par;   // eslint-disable-line no-undef
          const saved = liveScoreState.scores[String(h)] || { playerScores: {}, holePoints: 0 };   // eslint-disable-line no-undef
          ps.forEach(p => { saved.playerScores[p.id] = roundFor(p, false)[h - 1]; });
          saved.holePoints = root.calculateHolePointsForScores(saved.playerScores, par);
          saved.par = par; saved.hole = h;
          liveScoreState.scores[String(h)] = saved;   // eslint-disable-line no-undef
          root.renderLiveScorecard();
        } else {
          ps.forEach(p => roundFor(p, true));
          const data = { currentHole: 18, scores: {} };
          for (let h = 1; h <= 18; h++) {
            const par = root.getHoleInfo(h).par, playerScores = {};
            ps.forEach(p => { playerScores[p.id] = roundCache[String(p.id)][h - 1]; });
            data.scores[String(h)] = { hole: h, par, playerScores, holePoints: root.calculateHolePointsForScores(playerScores, par), submittedAt: new Date().toISOString() };
          }
          liveScoreState.scores = data.scores; liveScoreState.currentHole = 18;   // eslint-disable-line no-undef
          root.localStorage.setItem(root.getLiveScoreStorageKey(a.myTeam), JSON.stringify(data));
          await root.persistTeamLiveScoreToDb(a.myTeam, data);
          root.renderLiveScorecard();
        }
      } catch (err) { root.alert && root.alert('Demo auto-fill: ' + (err && err.message ? err.message : err)); }
    });
    mount.appendChild(box);
  }

  function labelTile() {
    const t = doc.getElementById('rtg-demo-tile');
    if (t) { const s = t.querySelector('small'); if (s) s.textContent = 'You are in the demo. Tap for tools'; }
  }
  // ---- "Play as": this device is linked to a demo golfer (a captain by default) so My Team, Money Game, the live
  // scorecard and the captain views work right away. Uses the same device keys the app's own registration / captain QR set.
  function playAsChoice() { try { return demoLS.getItem(PLAY_KEY); } catch (_) { return null; } }
  function findPlayAsPlayer(choice) {
    const ps = (app() && app().players) || [];
    if (choice === 'admin') return null;
    if (choice && choice.indexOf('row:') === 0) { const hit = ps.find(p => String(p.id) === choice.slice(4)); if (hit) return hit; }
    if (choice) { const hit = ps.find(p => String(p.league_player_id || '') === choice); if (hit) return hit; }
    const approved = ps.filter(p => p.status === 'approved' && p.team);
    const caps = approved.filter(p => p.is_captain).sort((a, b) => Number(a.team) - Number(b.team));
    return caps[0] || approved[0] || null;
  }
  function currentLinked() {
    try { const me = fn('getMyPlayer') ? root.getMyPlayer() : null; return me || null; } catch (_) { return null; }
  }
  async function ensurePlayAs(force) {
    const choice = playAsChoice();
    if (choice === 'admin' && !force) return null;
    const linked = currentLinked();
    if (linked && !force) {
      // already linked to someone signed up today: keep it, and remember it for next time
      if (!choice) { try { demoLS.setItem(PLAY_KEY, String(linked.league_player_id || '') || 'row:' + String(linked.id)); } catch (_) {} }
      return linked;
    }
    const p = findPlayAsPlayer(choice);
    if (!p) return null;
    const ls = root.localStorage;
    ls.setItem('gmg_player_id', String(p.id));
    ls.setItem('gmg_player_name', p.name);
    const a = app(); if (a) a.myPlayerName = p.name;
    const team = a && a.teams.find(t => String(t.id) === String(p.team));
    try {
      if (p.is_captain && team) ls.setItem(root.getCaptainAccessKey(), JSON.stringify({ captainId: p.id, teamId: team.id, captainName: p.name, teamName: root.getTeamName(team.id), date: root.getTodayKey() }));
    } catch (_) {}
    if (!choice) { try { demoLS.setItem(PLAY_KEY, String(p.league_player_id || '') || 'row:' + String(p.id)); } catch (_) {} }
    await reload();
    try { if (fn('renderMyTeamLiveDashboard')) root.renderMyTeamLiveDashboard(); } catch (_) {}
    try { if (fn('updateCaptainAccessUi')) root.updateCaptainAccessUi(); } catch (_) {}
    return p;
  }
  api.ensurePlayAs = ensurePlayAs;

  // After the app's own daily reset (a demo left open past midnight) put the round and the device link back.
  function wrapDailyReset() {
    if (typeof root.resetDailyGameIfNeeded !== 'function' || root.resetDailyGameIfNeeded.__demo) return;
    const orig = root.resetDailyGameIfNeeded;
    const w = async function () {
      const out = await orig.apply(this, arguments);
      if (out) {
        try { rolloverToday(getDbObj()); } catch (_) {}
        try { await reload(); await ensurePlayAs(false); rerenderVisible(); } catch (_) {}
      }
      return out;
    };
    w.__demo = true; root.resetDailyGameIfNeeded = w;
  }
  function rerenderVisible() {
    ['renderHome', 'renderMyTeamLiveDashboard', 'renderMoneyGameCentral', 'renderLiveScorecard'].forEach(f => { try { if (fn(f)) root[f](); } catch (_) {} });
  }

  async function demoReady() {
    for (let i = 0; i < 80; i++) {           // wait for the app's own startup (initApp) to finish
      const st = doc.getElementById('live-status');
      if (fn('getMyPlayer') && st && /Connected/.test(st.textContent || '')) break;
      await new Promise(r => setTimeout(r, 150));
    }
    wrapDailyReset();
    try { if (rolloverToday(getDbObj())) await reload(); } catch (_) {}
    try { await ensurePlayAs(false); } catch (_) {}
    rerenderVisible();
  }

  function start() {
    mountBar(); wrapAll(); labelTile();
    // The app defines its functions after this file loads; wrap again once everything is up.
    root.addEventListener('load', () => { wrapAll(); labelTile(); mountBar(); demoReady(); });
  }
  if (doc) { if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start(); }

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
