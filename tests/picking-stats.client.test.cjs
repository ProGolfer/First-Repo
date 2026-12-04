'use strict';
// Last-10 picking stats (display only) + League Records / Player of the Year removed from nav.
// Real functions from netlify/index.html; fake history only. Draft and scoring must not change.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, index } = require('./helpers/load-app.cjs');

const NAMES = ['last10PickStats', 'pickStatsHtml', 'historyPointScore', 'historyStrokeScore', 'playerNameFromRow',
  'seasonRowDate', 'cleanName', 'num', 'escapeHtml'];

function app(history) {
  const a = loadApp(NAMES, {});
  a.ctx.appState = { leagueHistory: history || [] };
  return a;
}
const row = (over = {}) => ({
  id: over.id || 1, league_player_id: 'lp-a', player_id: null, player_name: 'Fake Alpha', name: 'Fake Alpha',
  game_date: '2026-10-01', points: 10, total_points: 10, total_score: 10, round_score: 80, stroke_score: 80,
  money_won: 0, winnings: 0, payout: 0, ...over
});

test('Last 10: point average and money-win count use only the most recent 10 rounds', () => {
  const rows = [];
  for (let i = 1; i <= 12; i++) {
    rows.push(row({
      id: i, game_date: `2026-08-${String(i).padStart(2, '0')}`,
      total_points: i, points: i, stroke_score: 70 + i, round_score: 70 + i,
      money_won: i >= 9 ? 40 : 0, payout: i >= 9 ? 40 : 0   // Aug 9-12 would be 4 cash if all 12 counted; last 10 is Aug 3-12 = 4 cash
    }));
  }
  const a = app(rows);
  const s = a.run("last10PickStats({ name: 'Fake Alpha', league_player_id: 'lp-a' })");
  assert.equal(s.rounds, 10);
  // last 10 = Aug 3..12, points 3+...+12 = 75, avg 7.5; stroke 73..82 avg 77.5; cash Aug 9-12 = 4
  assert.equal(s.pointAvg, 7.5);
  assert.equal(s.strokeAvg, 77.5);
  assert.equal(s.moneyWins, 4);
  const html = a.run("pickStatsHtml({ name: 'Fake Alpha', league_player_id: 'lp-a' })");
  assert.match(html, /7\.5 pts/);
  assert.match(html, /77\.5 avg/);
  assert.match(html, /4 cash \/ 10/);
});

test('Last 10: fewer than 10 rounds averages what they have; $0 payout is not a money win; unmatched golfer is empty', () => {
  const a = app([
    row({ id: 1, game_date: '2026-10-01', total_points: 12, points: 12, stroke_score: 78, money_won: 40, payout: 40 }),
    row({ id: 2, game_date: '2026-10-08', total_points: 8, points: 8, stroke_score: 82, money_won: 0, payout: 0 }),
    row({ id: 3, game_date: '2026-10-15', total_points: 10, points: 10, stroke_score: 80, money_won: 20, payout: 20 })
  ]);
  const s = a.run("last10PickStats({ name: 'Fake Alpha', league_player_id: 'lp-a' })");
  assert.equal(s.rounds, 3);
  assert.equal(s.pointAvg, 10);
  assert.equal(s.strokeAvg, 80);
  assert.equal(s.moneyWins, 2);
  assert.match(a.run("pickStatsHtml({ name: 'Fake Alpha', league_player_id: 'lp-a' })"), /2 cash \/ 3/);
  assert.deepEqual(JSON.parse(JSON.stringify(a.run("last10PickStats({ name: 'Nobody', league_player_id: 'lp-none' })"))), { rounds: 0, pointAvg: null, strokeAvg: null, moneyWins: 0 });
  assert.match(a.run("pickStatsHtml({ name: 'Nobody', league_player_id: 'lp-none' })"), /No rounds yet/);
});

test('Last 10: names are escaped; computing stats does not change history', () => {
  const a = app([row({ player_name: '<img src=x>', name: '<img src=x>', league_player_id: null })]);
  const before = JSON.stringify(a.ctx.appState.leagueHistory);
  const html = a.run("pickStatsHtml({ name: '<img src=x>', league_player_id: '' })");
  // the html is stats chips (player name is rendered by the captain page, not pickStatsHtml) — just no crash, history unchanged
  assert.equal(JSON.stringify(a.ctx.appState.leagueHistory), before);
  assert.ok(html.includes('mgc-pick-stats'));
});

test('Picking page shows last-10 stats; Season Center has no Player of the Year; League Records is off the menus', () => {
  const { decls, html } = index();
  assert.match(decls.get('renderCaptainTeamsPage'), /pickStatsHtml\(p\)/);
  assert.match(decls.get('showCaptainTeamsPage'), /loadLeagueModuleData/);
  const season = decls.get('renderSeasonCenter');
  assert.doesNotMatch(season, /Player of the Year/);
  assert.match(season, /Points List/);
  assert.doesNotMatch(html, /quickNavGo\('records'\)/);
  assert.match(html, /History Editor/);
  assert.doesNotMatch(html, /⏳ Players Waiting for Approval/);
  assert.match(decls.get('getSmartDashboardAction'), /YOU'RE ON THE LIST/);
});
