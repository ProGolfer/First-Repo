'use strict';
// MGC-17 — tie = push payout rule (Gabe, Dec 7 2026). Uses the REAL calculateMoneyGamePayouts from netlify/index.html.
// $20 buy-in per player; pot 25% Front / 25% Back / 50% Total.
// A tie for the BEST score on a piece = push: every player gets that piece's share back ($5 / $5 / $10).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scoringSandbox } = require('./helpers/scoring-sandbox.cjs');
const { loadApp } = require('./helpers/load-app.cjs');

const row = (id, front, back, total, n = 4) => ({ team: { id }, players: Array.from({ length: n }, (_, i) => ({ id: `p${id}-${i}` })), front, back, total });
const pay = (rows, pot) => scoringSandbox().ctx.calculateMoneyGamePayouts(rows, pot);
const team = (r, id) => ({ ...r.payouts.get(String(id)) });
const sumPaid = r => [...r.payouts.values()].reduce((s, p) => s + p.grandTotal, 0);

test('no ties: each piece pays its single winning team (unchanged)', () => {
  const r = pay([row(1, 82, 83, 165), row(2, 81, 82, 163), row(3, 83, 81, 164)], 240);
  assert.equal(r.everyTeamTied, false);
  assert.deepEqual(team(r, 1), { front: 0, back: 60, total: 120, refund: 0, grandTotal: 180 });
  assert.deepEqual(team(r, 3), { front: 60, back: 0, total: 0, refund: 0, grandTotal: 60 });
  assert.equal(team(r, 2).grandTotal, 0);
  assert.equal(sumPaid(r), 240);
  for (const f of ['front', 'back', 'total']) assert.equal(r.categories[f].push, false);
});

test('Front-only tie for best: Front is a push ($5 back each); Back and Total pay normally', () => {
  // Front: T1 & T2 tie at 80. Back: T2 75. Total: T2 155.
  const r = pay([row(1, 80, 70, 150), row(2, 80, 75, 155), row(3, 70, 74, 144)], 240);
  assert.equal(r.categories.front.push, true);
  assert.equal(r.categories.back.push, false);
  assert.equal(r.categories.total.push, false);
  assert.equal(r.everyTeamTied, false);
  assert.equal(r.categories.front.winners.length, 0, 'push = no winner');
  // 4 players each: refund 4*5 = 20 per team
  assert.equal(team(r, 1).refund, 20);
  assert.equal(team(r, 3).refund, 20);
  assert.deepEqual(team(r, 2), { front: 0, back: 60, total: 120, refund: 20, grandTotal: 200 });
  assert.equal(sumPaid(r), 240);
});

test('Back-only tie for best: Back is a push ($5 back each)', () => {
  const r = pay([row(1, 85, 80, 165), row(2, 80, 80, 160), row(3, 70, 70, 140)], 240);
  assert.equal(r.categories.front.push, false);
  assert.equal(r.categories.back.push, true);
  assert.equal(r.categories.total.push, false);
  assert.equal(team(r, 1).front, 60);
  assert.equal(team(r, 1).total, 120);
  for (const id of [1, 2, 3]) assert.equal(team(r, id).refund, 20);
  assert.equal(team(r, 1).back, 0);
  assert.equal(team(r, 2).back, 0);
  assert.equal(sumPaid(r), 240);
});

test('Total-only tie for best: Total is a push ($10 back each); Front and Back still pay', () => {
  const r = pay([row(1, 90, 70, 160), row(2, 80, 80, 160), row(3, 70, 60, 130)], 240);
  assert.equal(r.categories.front.push, false);
  assert.equal(r.categories.back.push, false);
  assert.equal(r.categories.total.push, true);
  assert.equal(r.everyTeamTied, false);
  assert.equal(team(r, 1).front, 60);
  assert.equal(team(r, 2).back, 60);
  assert.equal(team(r, 1).total, 0);
  assert.equal(team(r, 2).total, 0);
  for (const id of [1, 2, 3]) assert.equal(team(r, id).refund, 40); // 4 players * $10
  assert.equal(sumPaid(r), 240);
});

test('Front and Total tied: both push ($5 + $10 = $15 each); Back pays its winner', () => {
  const r = pay([row(1, 80, 70, 150), row(2, 80, 75, 155), row(3, 75, 80, 155)], 240);
  assert.equal(r.categories.front.push, true);
  assert.equal(r.categories.total.push, true);
  assert.equal(r.categories.back.push, false);
  assert.equal(r.everyTeamTied, false);
  assert.equal(team(r, 3).back, 60);
  for (const id of [1, 2, 3]) assert.equal(team(r, id).refund, 60); // 4 * (5+10)
  assert.equal(sumPaid(r), 240);
});

test('all three pieces tied: everyone gets the full $20 back', () => {
  const r = pay([row(1, 80, 80, 160), row(2, 80, 80, 160), row(3, 70, 70, 140)], 240);
  assert.equal(r.everyTeamTied, true);
  for (const id of [1, 2, 3]) assert.deepEqual(team(r, id), { front: 0, back: 0, total: 0, refund: 80, grandTotal: 80 });
  assert.equal(sumPaid(r), 240);
});

test('last-place tie does not matter: pays normally (old rule wrongly refunded the whole game)', () => {
  // Total: T1 170 wins alone; T2 and T3 tie at 150 (last). Front: T1 90. Back: T1 80.
  const r = pay([row(1, 90, 80, 170), row(2, 80, 70, 150), row(3, 75, 75, 150)], 240);
  assert.equal(r.everyTeamTied, false);
  for (const f of ['front', 'back', 'total']) assert.equal(r.categories[f].push, false);
  assert.deepEqual(team(r, 1), { front: 60, back: 60, total: 120, refund: 0, grandTotal: 240 });
  assert.equal(team(r, 2).grandTotal, 0);
  assert.equal(team(r, 3).grandTotal, 0);
});

test('3-way tie for best on a piece is a push', () => {
  const r = pay([row(1, 80, 70, 150), row(2, 80, 75, 155), row(3, 80, 60, 140)], 240);
  assert.equal(r.categories.front.push, true);
  assert.equal(r.categories.front.tiedLeaders.length, 3);
  for (const id of [1, 2, 3]) assert.equal(team(r, id).refund, 20);
  assert.equal(team(r, 2).back, 60);
  assert.equal(team(r, 2).total, 120);
  assert.equal(sumPaid(r), 240);
});

test('uneven team sizes: the refund is per player, not per team', () => {
  // 2 + 5 + 3 = 10 players, pot 200 -> 50 / 50 / 100
  const r = pay([row(1, 80, 70, 150, 2), row(2, 80, 75, 155, 5), row(3, 70, 60, 130, 3)], 200);
  assert.equal(r.categories.front.push, true);
  assert.equal(team(r, 1).refund, 10);  // 2 * $5
  assert.equal(team(r, 2).refund, 25);  // 5 * $5
  assert.equal(team(r, 3).refund, 15);  // 3 * $5
  assert.equal(team(r, 2).back, 50);
  assert.equal(team(r, 2).total, 100);
  assert.equal(sumPaid(r), 200);
});

test('display text: push wording per piece', () => {
  const { ctx } = loadApp(['formatMoneyAmount', 'PUSH_PIECE_LABEL', 'pushPieceText'], { getTeamName: id => 'Team ' + id });
  assert.equal(ctx.pushPieceText('front', { refundPerPlayer: 5 }), 'Tie on the Front — push, everyone gets $5 back');
  assert.equal(ctx.pushPieceText('back', { refundPerPlayer: 5 }), 'Tie on the Back — push, everyone gets $5 back');
  assert.equal(ctx.pushPieceText('total', { refundPerPlayer: 10 }), 'Tie on the Total — push, everyone gets $10 back');
});

test('history rows: a push piece records no front/back/total win; payouts and wins for non-tied pieces unchanged', () => {
  // currentRoundOfficialRows (unchanged from main) reads payout categories:
  // teamWon = winners includes team. A push piece has winners [] so no team gets front/back/total win.
  const r = pay([row(1, 80, 70, 150), row(2, 80, 75, 155), row(3, 75, 80, 155)], 240);
  assert.equal(r.categories.front.winners.length, 0);
  assert.equal(r.categories.total.winners.length, 0);
  assert.equal(r.categories.back.winners.length, 1);
  assert.equal(String(r.categories.back.winners[0].team.id), '3');
});
