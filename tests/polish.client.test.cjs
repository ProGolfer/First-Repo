'use strict';
// Home-screen card polish (Phase 3/4 look only): mock state, no database.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function sandbox(extra = {}) {
  const els = {}; const head = [];
  const doc = {
    head: { appendChild: el => { head.push(el); els[el.id] = el; } },
    createElement: () => ({ id: '', textContent: '' }),
    getElementById: id => els[id] || null
  };
  for (const id of ['mgc-register-today', 'mgc-admin-registration', 'mgc-captain-today', 'mgc-admin-captains']) els[id] = { id, innerHTML: '' };
  const ctx = vm.createContext({ document: doc, MGCAccounts: { isLinked: () => true, isAdmin: () => false }, console, ...extra });
  ctx.window = ctx;
  for (const f of ['mgc-registration.js', 'mgc-captains.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../netlify', f), 'utf8'), ctx);
  return { ctx, els, head };
}
const iso = ms => new Date(Date.now() + ms).toISOString();
const base = { open_time: '06:00', lock_time: '09:30', force_closed: false, server_now: iso(0), registered: false, can_unregister: false };

test('polish: scoped styles are injected once, only for our cards', () => {
  const { ctx, head } = sandbox();
  ctx.MGCRegistration.state().status = { ...base, opens_at: iso(-3600e3), locks_at: iso(3600e3) };
  ctx.MGCCaptains.state().mine = { is_captain: true, team_id: 1, team_number: 1, team_name: 'Team 1' };
  for (let i = 0; i < 3; i++) { ctx.MGCRegistration.render(); ctx.MGCCaptains.render(); }
  assert.deepEqual(head.map(h => h.id).sort(), ['mgc-cap-css', 'mgc-reg-css']);
  for (const h of head) {
    const selectors = h.textContent.replace(/@media[^{]+\{/g, '').replace(/@keyframes[\s\S]*?\}\}/g, '').match(/(^|\})\s*([^{}@]+)\{/g) || [];
    for (const sel of selectors) for (const part of sel.replace(/[{}]/g, '').split(',')) assert.match(part.trim(), /^\.mgc-/, 'scoped: ' + part);
  }
});

test('polish: register card shows a status pill and big button in each state', () => {
  const { ctx } = sandbox();
  const R = ctx.MGCRegistration, H = () => R._html.golfer();
  const set = s => { R.state().status = { ...base, ...s }; };
  set({ opens_at: iso(42 * 60e3), locks_at: iso(4 * 3600e3) });
  assert.match(H(), /mgc-pill amber[^>]*>.*Opens 6:00 AM/); assert.match(H(), /<button class="btn btn-primary" disabled>Register to Play Today/);
  set({ opens_at: iso(-3600e3), locks_at: iso(88 * 60e3) });
  assert.match(H(), /Registration open/); assert.match(H(), /<strong>1h 28m<\/strong><small>left to sign up/);
  set({ opens_at: iso(-3600e3), locks_at: iso(88 * 60e3), registered: true, status: 'approved', can_unregister: true });
  assert.match(H(), /You’re in ✅/); assert.match(H(), /mgc-reg-out[^>]*>Can’t make it/);
  set({ opens_at: iso(-5 * 3600e3), locks_at: iso(-60e3) });
  assert.match(H(), /mgc-pill grey[^>]*>.*Closed/); assert.doesNotMatch(H(), /<button/);
  set({ opens_at: iso(-3600e3), locks_at: iso(3600e3), force_closed: true });
  assert.match(H(), /data-state="closed"/); assert.match(H(), /The admin closed registration today/);
});

test('polish: captain card — crown badge, big team name, teammates from today\'s roster; no scorekeeping claims', () => {
  const players = [{ team: 2, status: 'approved' }, { team: 2, status: 'approved' }, { team: 2, status: 'declined' }, { team: 1, status: 'approved' }];
  const { ctx } = sandbox({ appState: { players } });
  ctx.MGCCaptains.state().mine = { is_captain: true, team_id: 2, team_number: 2, team_name: 'Team 2' };
  const h = ctx.MGCCaptains._html.golfer();
  assert.match(h, /mgc-cap-badge[^>]*>👑/);
  assert.match(h, /class="mgc-cap-team">Team <span>2<\/span>/);
  assert.match(h, /<strong>1<\/strong><small>Teammate<\/small>/);
  assert.match(h, /You’re captain of Team 2 today\./);
  assert.doesNotMatch(h, /score/i);
  ctx.appState.players = [];
  assert.doesNotMatch(ctx.MGCCaptains._html.golfer(), /mgc-cap-count/, 'no count when the roster is not loaded');
  ctx.MGCCaptains.state().mine = { is_captain: true, team_id: 3, team_number: 3, team_name: '<b>Birdies</b>' };
  assert.match(ctx.MGCCaptains._html.golfer(), /&lt;b&gt;Birdies&lt;\/b&gt;/, 'escaped');
});

test('polish: modules find the app\'s `let appState` (a global binding, not a window property)', () => {
  const { ctx } = sandbox();
  vm.runInContext("let appState = { players: [{ team: 4, status: 'approved' }, { team: 4, status: 'approved' }], settings: { open_time: '06:00', cutoff_time: '09:30' } };", ctx);
  assert.equal(ctx.window.appState, undefined, 'not on window, same as the real app');
  ctx.MGCCaptains.state().mine = { is_captain: true, team_id: 4, team_number: 4, team_name: 'Team 4' };
  assert.match(ctx.MGCCaptains._html.golfer(), /<strong>1<\/strong><small>Teammate/);
  ctx.MGCRegistration.state().status = { ...base, lock_time: '10:15', opens_at: iso(-1), locks_at: iso(1) };
  ctx.MGCRegistration.mirrorToApp();
  assert.equal(vm.runInContext('appState.settings.cutoff_time', ctx), '10:15', 'server lock time now reaches the old screens');
});
