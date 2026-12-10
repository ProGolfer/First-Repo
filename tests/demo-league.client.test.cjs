'use strict';
// Demo league (issue #11): 12 fictional golfers × 10 completed rounds. Every number in the seeded history is
// re-derived here by replaying each round's hole-by-hole cards through the app's REAL live-round code
// (getPlayerScorecardData, getTeamMoneyTotals, getFinalRecapData → calculateMoneyGamePayouts) loaded straight
// out of netlify/index.html. Nothing in this file re-implements a scoring rule.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadApp } = require('./helpers/load-app.cjs');
const { scoringSandbox } = require('./helpers/scoring-sandbox.cjs');

const DEMO_SRC = fs.readFileSync(path.join(__dirname, '../netlify/mgc-demo.js'), 'utf8');
const ENGINE = ['CLIFFSIDE_HOLES', 'scoreToPoints', 'calculateHolePointsForScores', 'splitPoolAmongTeams', 'calculateMoneyGamePayouts',
  'getTeamName', 'buildCanonicalHistoryPayload'];
const NOW = new Date('2026-12-10T15:00:00Z');

function seed(now = NOW) {
  const sb = loadApp(ENGINE, {
    appState: { players: [], teams: [], leagueHistory: [] },
    location: { search: '', hostname: 'localhost', pathname: '/', href: 'http://localhost/' },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    URLSearchParams, Proxy, Reflect, Promise, setTimeout
  });
  sb.ctx.window = undefined;
  vm.runInContext(DEMO_SRC, sb.ctx, { filename: 'mgc-demo.js' });
  const demo = sb.ctx.MGCDemo;
  assert.equal(demo.active, false);                     // demo is off here: we only use its pure seed builder
  const env = { scoreToPoints: sb.ctx.scoreToPoints, calculateHolePointsForScores: sb.ctx.calculateHolePointsForScores,
    calculateMoneyGamePayouts: sb.ctx.calculateMoneyGamePayouts, buildCanonicalHistoryPayload: sb.ctx.buildCanonicalHistoryPayload,
    pars: sb.run('CLIFFSIDE_HOLES').map(h => h.par) };
  return { demo, env, db: JSON.parse(JSON.stringify(demo._gen.freshDb(env, now))) };
}

// Replay one seeded round through the app's own live-round scoring, exactly as if captains had entered it hole by hole.
function replay(card) {
  const teams = card.teams.map(t => ({ id: t.team_id, team_number: t.team_id, team_name: 'Team ' + t.team_id }));
  const players = [];
  card.teams.forEach(t => t.player_ids.forEach(pid => players.push({ id: pid, name: pid, status: 'approved', team: t.team_id, is_captain: pid === t.captain_id, score: null })));
  const sb = scoringSandbox({ players, teams, numTeams: teams.length });
  card.teams.forEach(t => {
    const offs = {};
    t.player_ids.forEach(pid => { offs[pid] = card.scores[pid].map((s, h) => s - sb.holes[h].par); });
    sb.saveTeamRound(t.team_id, offs);
  });
  const totals = {};
  card.teams.forEach(t => { totals[t.team_id] = { ...sb.ctx.getTeamMoneyTotals(t.team_id) }; });
  players.forEach(p => { p.score = totals[p.team].total; });      // every captain submitted the official score
  const recap = sb.ctx.getFinalRecapData();
  const cards = {};
  players.forEach(p => { const d = sb.ctx.getPlayerScorecardData(p.id); cards[p.id] = { strokes: d.totalScore, front: d.frontScore, back: d.backScore, points: d.totalPoints, completed: d.completed }; });
  return { totals, recap, cards };
}

test('12 fictional golfers with permanent demo ids, no real-looking names, no emails', () => {
  const { demo, db } = seed();
  const G = JSON.parse(JSON.stringify(demo.GOLFERS));
  assert.equal(G.length, 12);
  assert.deepEqual(G.map(g => g.name), ['Birdie Barb', 'Eagle Eddie', 'Par-Fect Paula', 'Ace Annie', 'Fairway Fran', 'Putter Pete',
    'Chip Shotz', 'Tee Tina', 'Sandy Trap', 'Hook Henry', 'Mulligan Mike', 'Bogey Bob']);
  G.forEach((g, i) => assert.equal(g.id, 'd3300000-0000-4000-8000-' + String(i + 1).padStart(11, '0')));
  assert.deepEqual(db.tables.league_players.map(p => p.id), G.map(g => g.id));
  db.tables.league_players.forEach(p => assert.equal(p.email, undefined));
  assert.doesNotMatch(DEMO_SRC, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.(com|net|org|io|us)\b/);
  assert.doesNotMatch(DEMO_SRC, /Chad Carter/);
});

test('every golfer has exactly 10 completed rounds on the last 10 Saturdays; 3 teams of 4 each week', () => {
  const { demo, db } = seed();
  const rows = db.tables.game_history;
  assert.equal(demo.ROUNDS, 10);
  assert.equal(rows.length, 120);
  demo.GOLFERS.forEach(g => {
    const mine = rows.filter(r => r.league_player_id === g.id);
    assert.equal(mine.length, 10, g.name);
    assert.equal(new Set(mine.map(r => r.game_date)).size, 10, g.name + ' plays each round once');
    mine.forEach(r => assert.equal(r.player_name, g.name));
  });
  const dates = [...new Set(rows.map(r => r.game_date))].sort();
  assert.equal(dates.length, 10);
  dates.forEach(d => {
    assert.equal(new Date(d + 'T12:00:00').getDay(), 6, d);
    assert.ok(new Date(d + 'T12:00:00') < NOW);
  });
  assert.equal(db.demo_cards.length, 10);
  db.demo_cards.forEach(c => {
    assert.equal(c.teams.length, 3);
    c.teams.forEach(t => assert.equal(t.player_ids.length, 4));
    assert.equal(new Set(c.teams.flatMap(t => t.player_ids)).size, 12);
    Object.values(c.scores).forEach(s => { assert.equal(s.length, 18); s.forEach(x => assert.ok(Number.isInteger(x) && x >= 1)); });
  });
  // registration is fresh for round 11: nobody signed up yet, auto team mode → 12 golfers make 3 teams
  assert.equal(db.tables.players.length, 0);
  const app = db.tables.settings.find(s => s.key === 'app');
  assert.equal(app.team_mode, 'auto');
  assert.equal(app.registration_closed, false);
});

test('scores vary realistically: totals 72–105, mostly 80s, golfers spread from low 70s to about 100', () => {
  const { demo, db } = seed();
  const rows = db.tables.game_history;
  rows.forEach(r => assert.ok(r.stroke_score >= 72 && r.stroke_score <= 105, String(r.stroke_score)));
  const avg = rows.reduce((a, r) => a + r.stroke_score, 0) / rows.length;
  assert.ok(avg >= 84 && avg <= 90, 'league average ' + avg);
  const per = demo.GOLFERS.map(g => { const m = rows.filter(r => r.league_player_id === g.id); return m.reduce((a, r) => a + r.stroke_score, 0) / m.length; });
  assert.ok(Math.min(...per) < 79 && Math.max(...per) > 95, per.join(','));
  demo.GOLFERS.forEach(g => assert.ok(new Set(rows.filter(r => r.league_player_id === g.id).map(r => r.stroke_score)).size >= 4, g.name + ' should not shoot the same score every week'));
});

test('EVERY seeded number matches the app\'s own scoring code: strokes, points, Best 3 Front/Back/Total, places, payouts', () => {
  const { db } = seed();
  const rows = db.tables.game_history;
  let checked = 0;
  db.demo_cards.forEach(card => {
    const day = rows.filter(r => r.game_date === card.game_date);
    assert.equal(day.length, 12);
    const { totals, recap, cards } = replay(card);
    assert.ok(recap, 'all teams submitted');
    assert.equal(recap.pot, card.pot);
    assert.equal(recap.pot, 240);
    const money = {};
    for (const [tid, v] of recap.payoutData.payouts.entries()) money[String(tid)] = Number(v.grandTotal || 0);
    const placeOf = {};
    recap.standings.forEach((s, i) => { placeOf[String(s.team.id)] = i + 1; });
    day.forEach(r => {
      const c = cards[r.league_player_id];
      const t = totals[r.team_id];
      assert.equal(c.completed, 18);
      assert.equal(r.stroke_score, c.strokes, 'strokes');
      assert.equal(r.round_score, c.strokes);
      assert.equal(r.points, c.points, 'player points (scoreToPoints)');
      assert.equal(r.total_points, c.points);
      assert.equal(r.front_score, t.front, 'team Best 3 front');
      assert.equal(r.back_score, t.back, 'team Best 3 back');
      assert.equal(r.team_total, t.total, 'team Best 3 total');
      assert.equal(t.total, t.front + t.back);
      assert.equal(Number(r.place), placeOf[String(r.team_id)], 'place');
      assert.equal(r.money_won, Number((money[String(r.team_id)] / 4).toFixed(2)), 'payout share');
      checked++;
    });
    const paid = day.reduce((a, r) => a + r.money_won, 0);
    assert.ok(Math.abs(paid - 240) < 0.06, card.game_date + ' paid ' + paid);
  });
  assert.equal(checked, 120);
});

test('averages the app shows (the league sheet) are the true averages of each golfer\'s 10 rounds', () => {
  const { demo, db } = seed();
  const rows = db.tables.game_history;
  const lines = demo._gen.legacySheetCsv(rows).split('\n');
  assert.equal(lines[0], 'Player,Rounds,Last Round,Avg');
  assert.equal(lines.length, 13);
  lines.slice(1).forEach(l => {
    const [name, n, last, avg] = l.split(',');
    const mine = rows.filter(r => r.player_name === name).sort((a, b) => a.game_date.localeCompare(b.game_date));
    assert.equal(Number(n), 10);
    assert.equal(Number(last), mine[9].stroke_score);
    assert.equal(avg, (mine.reduce((a, r) => a + r.stroke_score, 0) / 10).toFixed(1));
  });
});

test('Reset demo restores the same baseline: rebuilding gives identical golfers, rounds, scores and payouts', () => {
  const a = seed(), b = seed();
  const strip = rs => rs.map(r => { const o = { ...r }; delete o.created_at; delete o.finalized_at; return o; });
  assert.deepEqual(strip(a.db.tables.game_history), strip(b.db.tables.game_history));
  assert.deepEqual(a.db.demo_cards, b.db.demo_cards);
  assert.match(DEMO_SRC, /const DB_VERSION = 2;/);        // an older saved demo (the 20-golfer one) is thrown away and reseeded
});

test('the demo indicator is a slim strip, and the tools say Sign up all 12 / Reset demo', () => {
  assert.match(DEMO_SRC, /DEMO MODE<\/b><span>Fictional league · nothing is saved/);
  assert.match(DEMO_SRC, /body\.mgc-demo\{padding-top:28px !important\}/);
  assert.match(DEMO_SRC, /Sign up all ' \+ GOLFERS\.length \+ ' golfers/);
  assert.match(DEMO_SRC, /↺ Reset demo</);
  assert.doesNotMatch(DEMO_SRC, /signup4/);
});
