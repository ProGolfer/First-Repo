'use strict';
// H4 / M6: Eastern calendar dates (America/New_York, DST-safe) and season/history date keys.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./helpers/load-app.cjs');

const NAMES = [
  'mgcTimeZone', 'easternDateKey', 'easternStartOfDay', 'getTodayKey',
  'roundDateKey', 'historyRowDateKey', 'seasonRowDate', 'currentLeagueSeason',
  'findOfficialHistoryRowForPlayer', 'cleanName', 'playerNameFromRow'
];

function app(extra = {}) {
  return loadApp(NAMES, extra);
}

test('mgcTimeZone is America/New_York', () => {
  const { ctx } = app();
  assert.equal(ctx.mgcTimeZone(), 'America/New_York');
});

test('YYYY-MM-DD calendar strings are kept as-is (the H1 date-key bug)', () => {
  const { ctx } = app();
  assert.equal(ctx.easternDateKey('2026-09-01'), '2026-09-01');
  assert.equal(ctx.historyRowDateKey({ game_date: '2026-09-01' }), '2026-09-01');
  assert.equal(ctx.roundDateKey('2026-09-01'), '2026-09-01');
  // The old code parsed '2026-09-01' as UTC midnight and shifted it to 2026-08-31 in ET.
  assert.notEqual(ctx.historyRowDateKey({ game_date: '2026-09-01' }), '2026-08-31');
});

test('7 PM Eastern in winter stays on the Eastern date (UTC already next day)', () => {
  const { ctx } = app();
  // 2026-12-05 19:00 EST = 2026-12-06T00:00:00.000Z
  const sevenPm = new Date('2026-12-06T00:00:00.000Z');
  assert.equal(ctx.easternDateKey(sevenPm), '2026-12-05');
  assert.equal(ctx.roundDateKey(sevenPm), '2026-12-05');
  // Old getTodayKey used toISOString().slice(0,10) and would return 2026-12-06.
  assert.notEqual(sevenPm.toISOString().slice(0, 10), '2026-12-05');
});

test('7 PM Eastern in summer (EDT) stays on the Eastern date', () => {
  const { ctx } = app();
  // 2026-07-04 19:00 EDT = 2026-07-04T23:00:00.000Z still July 4 UTC;
  // 20:00 EDT = 2026-07-05T00:00:00.000Z
  const eightPm = new Date('2026-07-05T00:00:00.000Z');
  assert.equal(ctx.easternDateKey(eightPm), '2026-07-04');
});

test('Eastern midnight winter and summer', () => {
  const { ctx } = app();
  // 2026-12-02 00:00 EST = 2026-12-02T05:00:00.000Z
  const justBefore = new Date('2026-12-02T04:59:59.000Z'); // 23:59:59 Dec 1 EST
  const exactly = new Date('2026-12-02T05:00:00.000Z');
  assert.equal(ctx.easternDateKey(justBefore), '2026-12-01');
  assert.equal(ctx.easternDateKey(exactly), '2026-12-02');
  const start = ctx.easternStartOfDay(exactly);
  assert.equal(start.toISOString(), '2026-12-02T05:00:00.000Z');

  // 2026-07-04 00:00 EDT = 2026-07-04T04:00:00.000Z
  const julyStart = ctx.easternStartOfDay(new Date('2026-07-04T16:00:00.000Z'));
  assert.equal(julyStart.toISOString(), '2026-07-04T04:00:00.000Z');
  assert.equal(ctx.easternDateKey(new Date('2026-07-04T03:59:59.000Z')), '2026-07-03');
  assert.equal(ctx.easternDateKey(new Date('2026-07-04T04:00:00.000Z')), '2026-07-04');
});

test('DST spring forward 2026 (2026-03-08): midnight is unique, 2 AM is skipped', () => {
  const { ctx } = app();
  // 00:00 EST = 05:00Z; clocks jump 02:00 → 03:00 EDT.
  const midnight = ctx.easternStartOfDay('2026-03-08');
  assert.equal(midnight.toISOString(), '2026-03-08T05:00:00.000Z');
  assert.equal(ctx.easternDateKey(new Date('2026-03-08T04:59:59.000Z')), '2026-03-07');
  assert.equal(ctx.easternDateKey(new Date('2026-03-08T05:00:00.000Z')), '2026-03-08');
  // 02:30 does not exist; 07:00Z is 03:00 EDT, still March 8.
  assert.equal(ctx.easternDateKey(new Date('2026-03-08T07:00:00.000Z')), '2026-03-08');
});

test('DST fall back 2026 (2026-11-01): midnight is unique, the repeated hour stays Nov 1', () => {
  const { ctx } = app();
  // 00:00 EDT = 04:00Z; 01:00 EDT repeats at 06:00Z as 01:00 EST.
  const midnight = ctx.easternStartOfDay('2026-11-01');
  assert.equal(midnight.toISOString(), '2026-11-01T04:00:00.000Z');
  assert.equal(ctx.easternDateKey(new Date('2026-11-01T03:59:59.000Z')), '2026-10-31');
  assert.equal(ctx.easternDateKey(new Date('2026-11-01T04:00:00.000Z')), '2026-11-01');
  assert.equal(ctx.easternDateKey(new Date('2026-11-01T05:30:00.000Z')), '2026-11-01');
  assert.equal(ctx.easternDateKey(new Date('2026-11-01T06:30:00.000Z')), '2026-11-01');
  assert.equal(ctx.easternDateKey(new Date('2026-11-02T05:00:00.000Z')), '2026-11-02');
});

test('M6: January 1 official DATE stays in that season, not December 31', () => {
  const { ctx } = app();
  const d = ctx.seasonRowDate({ game_date: '2026-01-01' });
  assert.ok(d);
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 0);
  assert.equal(d.getDate(), 1);
  assert.equal(ctx.historyRowDateKey({ game_date: '2026-01-01' }), '2026-01-01');
});

test('findOfficialHistoryRowForPlayer matches a 2026-09-01 DATE row on that date key', () => {
  const appState = {
    leagueHistory: [
      { id: 1, league_player_id: 'lp-1', player_name: 'Fake Alpha', game_date: '2026-09-01' }
    ]
  };
  const { ctx } = app({ appState });
  const found = ctx.findOfficialHistoryRowForPlayer({ league_player_id: 'lp-1', name: 'Fake Alpha' }, '2026-09-01');
  assert.ok(found);
  assert.equal(found.id, 1);
  const missed = ctx.findOfficialHistoryRowForPlayer({ league_player_id: 'lp-1', name: 'Fake Alpha' }, '2026-08-31');
  assert.equal(missed, null);
});
