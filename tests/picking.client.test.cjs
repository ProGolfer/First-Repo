'use strict';
// Picking polish — display only: "Picks so far", who's on the clock, Add confirmation, tidier captain page.
// REAL functions from netlify/index.html; fake golfers only. Draft order and pick logic must not change.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadApp, index } = require('./helpers/load-app.cjs');

const NAMES = ['buildSharedDraftOrder', 'getDraftCaptainTeams', 'getDraftPickedPlayers', 'getCurrentDraftSlot', 'getCurrentDraftSettings',
  'rotateDraftTeams', 'parseCustomDraftSequence', 'getActiveTeams', 'getActiveTeamCount', 'isCaptainPlayer', 'cleanName', 'getTeamName',
  'getCaptainForTeamId', 'draftModeLabel', 'escapeHtml', 'getDraftSeenMap', 'getPicksSoFar', 'renderDraftClockHtml'];
const T = '2026-11-28T13:00:00Z';
function app() {
  const a = loadApp(NAMES, { getTodayKey: () => '2026-11-28' });
  const teams = [1, 2, 3].map(n => ({ id: n, team_number: n, team_name: 'Team ' + n, captain_id: 'c' + n }));
  const players = [1, 2, 3].map(n => ({ id: 'c' + n, name: 'Cap ' + n, status: 'approved', team: n, is_captain: true, registered_at: T }))
    .concat(['A', 'B', 'C', 'D', 'E', 'F'].map((x, i) => ({ id: 'g' + x, name: 'Golfer ' + x, status: 'approved', team: null, is_captain: false, registered_at: T })));
  a.ctx.appState = { teams, players, teamMode: 'manual', numTeams: 3, settings: { draft_mode: 'down_down_up', draft_first_team: 1 }, teamsSubmitted: false };
  vm.runInContext('var appState = this.appState', a.ctx);
  return a;
}
const J = v => JSON.parse(JSON.stringify(v));
const pick = (a, id, team) => { a.ctx.appState.players.find(p => p.id === id).team = team; };

test('Picks so far: numbered in draft order with the right team and golfer; on the clock is the next slot', () => {
  const a = app();
  assert.deepEqual(J(a.run('getPicksSoFar()')), { picks: [], total: 6 });
  pick(a, 'gD', 1); a.run('getPicksSoFar()');          // this device sees D picked first...
  pick(a, 'gA', 2); a.run('getPicksSoFar()');          // ...then A
  const r = J(a.run('getPicksSoFar()'));
  assert.deepEqual(r.picks, [{ number: 1, teamId: '1', name: 'Golfer D' }, { number: 2, teamId: '2', name: 'Golfer A' }]);
  const html = a.run("renderDraftClockHtml({ myTeamId: 3 })");
  assert.match(html, /You’re on the clock/); assert.match(html, /Cap 3 · Team 3/); assert.match(html, /Pick #3 of 6/); assert.match(html, /2\/6/);
  assert.doesNotMatch(a.run('renderDraftClockHtml({ myTeamId: 1 })'), /You’re on the clock/);
});

test('Picks so far: a player the admin placed out of order still shows; draft complete state', () => {
  const a = app();
  pick(a, 'gB', 3);                                    // admin shortcut: Team 3 got someone on pick #1
  const r = J(a.run('getPicksSoFar()'));
  assert.equal(r.picks.length, 1); assert.equal(r.picks[0].name, 'Golfer B'); assert.equal(r.picks[0].teamId, '3');
  ['gA', 'gC', 'gD', 'gE', 'gF'].forEach((id, i) => pick(a, id, (i % 3) + 1));
  const html = a.run('renderDraftClockHtml()');
  assert.match(html, /Draft complete/); assert.match(html, /All 6 picks made/); assert.match(html, /6\/6/);
});

test('Picks so far: names are escaped, and showing it never changes the draft order or players', () => {
  const a = app();
  a.ctx.appState.players.find(p => p.id === 'gA').name = '<img src=x onerror=alert(1)>';
  pick(a, 'gA', 1);
  const before = [JSON.stringify(a.run('buildSharedDraftOrder()')), JSON.stringify(a.ctx.appState.players)];
  const html = a.run('renderDraftClockHtml()');
  assert.ok(!html.includes('<img')); assert.match(html, /&lt;img/);
  assert.deepEqual([JSON.stringify(a.run('buildSharedDraftOrder()')), JSON.stringify(a.ctx.appState.players)], before);
});

test('Captain page: Add shows an escaped confirmation; one "Available Players" heading; rules behind a toggle', () => {
  const { decls, html } = index();
  const add = decls.get('captainSubmitPlayerToTeam');
  assert.match(add, /showToast\('✅ Player added', `\$\{escapeHtml\(player\.name \|\| 'Player'\)\} added to \$\{escapeHtml\(getTeamName\(teamId\)\)\}`\)/);
  const page = decls.get('renderCaptainTeamsPage');
  assert.match(page, /<details class="mgc-how"><summary>How picking works<\/summary>/);
  assert.match(page, /renderDraftClockHtml\(\{ myTeamId: myTeam\?\.id \}\)/);
  const view = html.slice(html.indexOf('id="view-captain-teams"'), html.indexOf('id="captain-submit-team-btn"'));
  assert.equal((view.match(/Available Players/g) || []).length, 0, 'static page no longer has its own "Available Players" heading');
  assert.equal((page.match(/Available Players/g) || []).length, 1);
  assert.match(decls.get('renderAdminTeams'), /admin-draft-clock[\s\S]*renderDraftClockHtml\(\)/);
  assert.ok(html.includes('<div id="admin-draft-clock"></div>'));
});

test('Draft order and pick logic are byte-for-byte what they were', () => {
  const { decls } = index();
  const crypto = require('node:crypto');
  const h = n => crypto.createHash('sha256').update(decls.get(n)).digest('hex').slice(0, 16);
  assert.deepEqual(['buildSharedDraftOrder', 'getDraftPickedPlayers', 'getCurrentDraftSlot', 'isMyCaptainDraftTurn', 'getDraftCaptainTeams'].map(h),
    PINNED);
});
const PINNED = require('./picking-hashes.json');

test('Picks so far: database pick time (picked_at) wins over what this device saw', () => {
  const a = app();
  pick(a, 'gA', 1); pick(a, 'gD', 1);
  a.run('getPicksSoFar()');                                  // device "saw" A and D at the same moment, A first by id
  const P = id => a.ctx.appState.players.find(p => p.id === id);
  P('gA').picked_at = '2026-11-28T13:20:00Z'; P('gD').picked_at = '2026-11-28T13:05:00Z';
  pick(a, 'gB', 2); P('gB').picked_at = '2026-11-28T13:10:00Z';
  const r = J(a.run('getPicksSoFar()'));
  // order T1, T2, T3, T1...: Team 1's first pick is D (earlier picked_at), second is A
  assert.deepEqual(r.picks.map(p => [p.number, p.teamId, p.name]), [[1, '1', 'Golfer D'], [2, '2', 'Golfer B'], [3, '1', 'Golfer A']]);
});
