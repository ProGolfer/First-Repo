// MGC-19 Admin Assistant: two surfaces on one engine, the admin command plugin, confirm-before-write, permission
// re-checks, owner-only admin management and the audit trail. Pure fake data; network is a tripwire.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const netCalls = [];
globalThis.fetch = (...a) => { netCalls.push(String(a[0])); throw new Error('network is not allowed in assistant tests'); };
globalThis.XMLHttpRequest = function () { netCalls.push('xhr'); throw new Error('network is not allowed'); };

const Core = require(path.join(__dirname, '..', 'netlify', 'mgc-assistant.js'));
const Admin = require(path.join(__dirname, '..', 'netlify', 'mgc-admin-commands.js'));

const ROLES = {
  owner: { isAdmin: true, isOwner: true, actor: 'Gabe B', verified: true, mode: 'account' },
  coadmin: { isAdmin: true, isOwner: false, actor: 'Birdie Barb', verified: true, mode: 'account' },
  password: { isAdmin: true, isOwner: false, actor: 'Admin (password login)', verified: false, mode: 'password' },
  captain: { isAdmin: false, isOwner: false, actor: 'Ace Annie', verified: true, mode: 'golfer' },
  golfer: { isAdmin: false, isOwner: false, actor: 'Tee Tina', verified: true, mode: 'golfer' },
  guest: { isAdmin: false, isOwner: false, actor: 'Guest', verified: false, mode: 'guest' }
};
const GOLFERS = [{ id: 'g1', name: 'Chad Carter' }, { id: 'g2', name: 'Birdie Barb' }, { id: 'g3', name: 'Tee Tina' }, { id: 'g4', name: 'Ace Annie' }, { id: 'g5', name: 'Pending Pete' }, { id: 'g7', name: 'Gabe B' }];

function world(roleName = 'owner', surface = 'admin') {
  const calls = [];
  const log = [];
  const rec = name => async args => { calls.push([name, args]); return { ok: true }; };
  const state = {
    announcements: [{ id: 'a1', title: 'Lunch after golf', message: 'Burgers at 12:30', priority: 'normal' }],
    schedule: { days: Object.fromEntries(Admin.DAY_KEYS.map(k => [k, { enabled: true, open: '06:00', start: '09:30' }])), override: null },
    players: [
      { id: 'g1', name: 'Chad Carter', status: 'approved', team: 1, is_captain: false },
      { id: 'g2', name: 'Birdie Barb', status: 'approved', team: 1, is_captain: true },
      { id: 'g3', name: 'Tee Tina', status: 'approved', team: 2, is_captain: false },
      { id: 'g4', name: 'Ace Annie', status: 'approved', team: 2, is_captain: true },
      { id: 'g5', name: 'Pending Pete', status: 'pending', team: null, is_captain: false }
    ],
    teams: [{ id: 1, name: 'Team 1', captainId: 'g2', submitted: false }, { id: 2, name: 'Team 2', captainId: 'g4', submitted: false }],
    started: false
  };
  const holes = { '1:9': { submitted: true, par: 4, teamName: 'Team 1', playerScores: { g1: 4, g2: 5 } } };
  const env = {
    surface, _role: ROLES[roleName], role: () => env._role,
    golfers: () => GOLFERS.map(g => ({ ...g, isAdmin: g.id === 'g7', isOwner: g.id === 'g7', linked: true })),
    todayPlayers: () => state.players.filter(p => p.status === 'approved'),
    me: () => GOLFERS[2], stats: () => ({ rounds: 1, seasonWins: 0, careerWins: 0, season: 2026, recent: [] }),
    todayTeams: () => [], teamOf: () => null, todayScores: () => [],
    hole: { read: (team, h) => holes[team + ':' + h] || { submitted: false, par: 4, teamName: 'Team ' + team, playerScores: {} } },
    points: (ps, par) => Object.values(ps).reduce((s, v) => s + Math.max(0, par + 2 - v), 0),   // fake, NOT the real engine
    teamTotals: () => ({ front: 20, back: 15, total: 35 }),
    todayKey: () => '2026-12-09',
    adminHelpChips: () => Admin.HELP_CHIPS,
    admin: {
      announcements: () => state.announcements, schedule: () => state.schedule,
      scheduleState: () => ({ state: 'open', automatic: 'open', override: state.schedule.override, ymd: '2026-12-09', openTime: '06:00', startTime: '09:30' }),
      allPlayers: () => state.players, teams: () => state.teams,
      teamCount: () => ({ mode: 'auto', num: 2, autoNum: 2, submitted: false }), gameStarted: () => state.started, todayWeekday: () => 'wed'
    },
    actions: Object.fromEntries(['postAnnouncement', 'setHoleScore', 'editAnnouncement', 'pinAnnouncement', 'deleteAnnouncement', 'saveSchedule', 'setRegistration',
      'approvePlayer', 'removePlayer', 'addPlayer', 'assignTeam', 'setCaptain', 'setTeamCount', 'submitTeams', 'startGame', 'endGame', 'clearHole'].map(n => [n, rec(n)])),
    backend: {
      logAction: async e => { log.push(e); return { where: 'test' }; },
      listActions: async () => ({ rows: log.slice().reverse(), where: 'test' }),
      listAdmins: async () => ({ rows: [{ name: 'Gabe B', owner: true }] }),
      adminCandidates: async () => env.golfers(),
      setAdmin: async (g, on) => { calls.push(['setAdmin', [g.id, on]]); }
    }
  };
  const a = Core.createAssistant(env);
  Admin.install(a, env, surface === 'public' ? { recognizeOnly: true } : undefined);
  return { a, env, calls, log, state };
}
const best = (a, t) => { const b = a.parse(t).best; return b && b.type; };

// phrase -> [intent, action called on Confirm, audit action]
const WRITES = {
  'post announcement: Range closed | Use the far tee and notify': ['admin.announce', 'postAnnouncement', 'announcement_post'],
  'change the lunch announcement to Burgers moved to 1:00': ['admin.announce_edit', 'editAnnouncement', 'announcement_edit'],
  'pin the lunch announcement': ['admin.announce_pin', 'pinAnnouncement', 'announcement_pin'],
  'delete the lunch announcement': ['admin.announce_delete', 'deleteAnnouncement', 'announcement_delete'],
  'set Saturday tee time to 8:30': ['admin.schedule_set', 'saveSchedule', 'schedule_change'],
  'registration opens at 6:30 on Saturday': ['admin.schedule_set', 'saveSchedule', 'schedule_change'],
  'every day 6:00 to 9:00': ['admin.schedule_set', 'saveSchedule', 'schedule_change'],
  'set game times sat 6:30-9am': ['admin.schedule_set', 'saveSchedule', 'schedule_change'],
  'no game on Tuesday': ['admin.schedule_set', 'saveSchedule', 'schedule_change'],
  'close registration now': ['admin.registration', 'setRegistration', 'registration_override'],
  'open registration': ['admin.registration', 'setRegistration', 'registration_override'],
  'approve Pete': ['admin.player_approve', 'approvePlayer', 'player_approve'],
  'approve everyone': ['admin.player_approve_all', 'approvePlayer', 'player_approve'],
  'remove Chad from today': ['admin.player_remove', 'removePlayer', 'player_remove'],
  'add walk-up Pat Lee to team 2': ['admin.player_add', 'addPlayer', 'player_add'],
  'put Chad on team 2': ['admin.team_assign', 'assignTeam', 'team_assign'],
  'make Chad captain': ['admin.captain_set', 'setCaptain', 'captain_set'],
  'remove the captain from team 2': ['admin.captain_clear', 'setCaptain', 'captain_set'],
  'set 3 teams': ['admin.team_count', 'setTeamCount', 'team_count'],
  'submit teams': ['admin.teams_submit', 'submitTeams', 'teams_submit'],
  'start the game': ['admin.game_start', 'startGame', 'game_start'],
  'change Chad hole 9 to 3': ['admin.hole_score', 'setHoleScore', 'hole_score_edit'],
  'clear team 1 hole 9': ['admin.hole_clear', 'clearHole', 'hole_clear'],
  'make Tee Tina an admin': ['admin.coadmin_add', 'setAdmin', 'coadmin_grant']
};
const READS = { 'show announcements': 'admin.announce_list', 'show the schedule': 'admin.schedule_show', 'show the audit log': 'admin.audit', 'list admins': 'admin.coadmin_list', 'end the game': 'admin.game_end', 'auto teams': 'admin.team_count', 'registration back to automatic': 'admin.registration', 'remove Gabe as admin': 'admin.coadmin_remove' };

test('parsing: every admin phrase maps to its intent on the Admin Assistant', () => {
  const { a } = world('owner');
  for (const [t, [want]] of Object.entries(WRITES)) assert.equal(best(a, t), want, t);
  for (const [t, want] of Object.entries(READS)) assert.equal(best(a, t), want, t);
  assert.equal(best(a, "what's Chad's stats"), 'lookup.stats', 'lookups still work in the Admin Assistant');
});

test('parsing: entities for schedule, registration, team and hole commands', () => {
  const { a } = world('owner');
  const e = t => a.parse(t).best.entities;
  assert.deepEqual([e('set Saturday tee time to 8:30').days, e('set Saturday tee time to 8:30').start], [['sat'], '08:30']);
  assert.deepEqual([e('registration opens at 6:30 on Saturday').open, e('registration opens at 6:30 on Saturday').days], ['06:30', ['sat']]);
  const r = e('every day 6:00 to 9:00'); assert.equal(r.days.length, 7); assert.equal(r.open, '06:00'); assert.equal(r.start, '09:00');
  assert.deepEqual(e('set game times sat 6:30-9am'), Object.assign({}, e('set game times sat 6:30-9am'), { open: '06:30', start: '09:00' }));
  assert.equal(e('no game on Tuesday').enable, false);
  assert.equal(e('close registration now').mode, 'closed'); assert.equal(e('open registration').mode, 'open'); assert.equal(e('registration back to automatic').mode, 'automatic');
  assert.deepEqual(e('add walk-up Pat Lee to team 2'), { name: 'Pat Lee', team: 2, captain: false });
  assert.equal(e('put Chad on team 2').team, 2); assert.equal(e('set 3 teams').count, 3);
  assert.deepEqual([e('clear team 1 hole 9').team, e('clear team 1 hole 9').hole], [1, 9]);
});

test('confirm-before-write: every admin write shows a before -> after card, writes only on Confirm, and audits it', async () => {
  for (const [t, [, action, auditAction]] of Object.entries(WRITES)) {
    const { a, calls, log } = world('owner');
    const card = await a.handle(t);
    assert.equal(card.kind, 'confirm', t + ' -> ' + JSON.stringify(card).slice(0, 160));
    assert.ok(card.rows.length && card.rows.every(r => 'before' in r && 'after' in r), t + ': before/after rows');
    assert.equal(calls.length, 0, t + ': nothing written before Confirm');
    const done = await a.confirm(card.id);
    assert.equal(done.kind, 'done', t + ': ' + JSON.stringify(done));
    assert.ok(calls.some(c => c[0] === action), t + ': used ' + action);
    assert.equal(log.length, 1, t + ': one audit entry'); assert.equal(log[0].action, auditAction, t);
    assert.equal(log[0].actor, 'Gabe B'); assert.equal(log[0].verified, true);
    assert.match((await a.confirm(card.id)).text, /already finished/, t + ': a card cannot run twice');
  }
});

test('cancel writes nothing and logs nothing', async () => {
  const { a, calls, log } = world('coadmin');
  for (const t of ['set Saturday tee time to 8:30', 'close registration now', 'post announcement: X | y', 'start the game']) {
    const card = await a.handle(t);
    assert.match(a.cancel(card.id).text, /Nothing was changed/);
  }
  assert.equal(calls.length + log.length, 0);
});

test('write payloads go to the existing save paths with the right values', async () => {
  const { a, calls, state } = world('owner');
  await a.confirm((await a.handle('set Saturday tee time to 8:30')).id);
  const saved = calls.find(c => c[0] === 'saveSchedule')[1];
  assert.deepEqual(saved.days.sat, { enabled: true, open: '06:00', start: '08:30' });
  assert.deepEqual(saved.days.fri, state.schedule.days.fri, 'other days untouched');
  await a.confirm((await a.handle('close registration now')).id);
  assert.deepEqual(calls.find(c => c[0] === 'setRegistration'), ['setRegistration', 'closed']);
  await a.confirm((await a.handle('put Chad on team 2')).id);
  assert.deepEqual(calls.find(c => c[0] === 'assignTeam')[1], { playerId: 'g1', teamId: 2 });
  await a.confirm((await a.handle('change the lunch announcement to Burgers moved to 1:00')).id);
  assert.equal(calls.find(c => c[0] === 'editAnnouncement')[1].message, 'Burgers moved to 1:00');
});

test('schedule guards: registration must open before tee time; unchanged schedule is a no-op', async () => {
  const { a, calls } = world('owner');
  assert.match((await a.handle('registration opens at 10 on Saturday')).text, /has to open before the tee time/);
  assert.match((await a.handle('Saturday 6:00 to 9:30')).text, /already the schedule/);
  assert.match((await a.handle('put Chad on team 9')).text, /no Team 9/);
  assert.match((await a.handle('approve Chad')).text, /already approved/);
  assert.equal(a.pendingCount(), 0); assert.equal(calls.length, 0);
});

test('visibility rule: only a verified admin (owner or assigned co-admin) can use the Admin Assistant', async () => {
  for (const r of ['password', 'captain', 'golfer', 'guest']) {
    const { a, calls, log } = world(r, 'admin');
    for (const t of ['set Saturday tee time to 8:30', 'post announcement: Hi | there', 'close registration now', 'show the audit log', 'approve Pete']) {
      const res = await a.handle(t);
      assert.equal(res.kind, 'refused', r + ': ' + t); assert.match(res.text, /only for admins Gabe assigned/);
    }
    assert.equal(a.pendingCount() + calls.length + log.length, 0, r);
  }
  for (const r of ['owner', 'coadmin']) assert.equal((await world(r).a.handle('close registration now')).kind, 'confirm', r);
});

test('regular assistant: admin commands never run; verified admins are pointed to the Admin Assistant', async () => {
  for (const r of Object.keys(ROLES)) {
    const { a, calls, log } = world(r, 'public');
    for (const t of Object.keys(WRITES)) {
      const res = await a.handle(t);
      if (ROLES[r].isAdmin && ROLES[r].verified) {
        assert.equal(res.kind, 'redirect', r + ': ' + t);
        assert.equal(res.actions[0].nav.target, 'admin_assistant'); assert.equal(res.actions[0].nav.text, t);
      } else assert.equal(res.kind, 'refused', r + ': ' + t);
    }
    assert.equal(a.pendingCount() + calls.length + log.length, 0, r + ': no cards, no writes, no audit');
  }
  const { a } = world('golfer', 'public');
  assert.equal(best(a, 'show the schedule'), 'lookup.schedule', 'golfer schedule lookup is unchanged');
  assert.equal((await a.handle("what's Chad's stats")).kind, 'stats');
  assert.equal(best(a, 'open admin assistant'), 'nav.admin_assistant');
});

test('help differs per surface: admin chips only in the Admin Assistant', async () => {
  const pub = await world('owner', 'public').a.handle('help');
  assert.ok(!pub.chips.some(c => /announcement|tee time|registration now/i.test(c)), 'regular help has no admin commands');
  assert.ok(pub.chips.includes('Open Admin Assistant'));
  assert.ok(!(await world('golfer', 'public').a.handle('help')).chips.includes('Open Admin Assistant'));
  const adm = await world('coadmin').a.handle('help');
  assert.ok(adm.chips.includes('Set Saturday tee time to 8:30') && adm.chips.includes('Close registration now'));
});

test('permission is re-checked on Confirm (lost admin, or switched to the password login)', async () => {
  for (const to of ['golfer', 'password']) {
    const { a, env, calls, log } = world('coadmin');
    const card = await a.handle('set Saturday tee time to 8:30');
    env._role = ROLES[to];
    assert.equal((await a.confirm(card.id)).kind, 'refused', to);
    assert.equal(calls.length + log.length, 0);
  }
});

test('owner-only admin management: co-admins cannot add or remove admins, even with a card in hand', async () => {
  const co = world('coadmin');
  for (const t of ['make Tee Tina an admin', 'remove Gabe as admin']) {
    const r = await co.a.handle(t); assert.equal(r.kind, 'refused', t); assert.match(r.text, /owner/);
  }
  assert.equal(co.calls.length, 0);
  const own = world('owner');
  const card = await own.a.handle('make Tee Tina an admin');
  own.env._role = ROLES.coadmin;                                 // owner session swapped before Confirm
  assert.equal((await own.a.confirm(card.id)).kind, 'refused');
  assert.equal(own.calls.length, 0);
  const list = await world('coadmin').a.handle('list admins');
  assert.equal(list.kind, 'admins'); assert.equal(list.canManage, false);
});

test('audit log lists entries newest first with before/after and the signed-in actor', async () => {
  const { a } = world('coadmin');
  await a.confirm((await a.handle('set Saturday tee time to 8:30')).id);
  await a.confirm((await a.handle('close registration now')).id);
  const list = await a.handle('show the audit log');
  assert.equal(list.kind, 'audit');
  assert.deepEqual(list.rows.map(r => r.action), ['registration_override', 'schedule_change']);
  for (const k of ['action', 'subject', 'before', 'after', 'actor', 'verified', 'at']) assert.ok(k in list.rows[0], k);
  assert.equal(list.rows[0].actor, 'Birdie Barb');
  assert.deepEqual(list.rows[1].before.sat, { enabled: true, open: '06:00', start: '09:30' });
  assert.deepEqual(list.rows[1].after.sat, { enabled: true, open: '06:00', start: '08:30' });
});

test('AI slot stays off on the Admin Assistant; no network anywhere', async () => {
  const { a } = world('owner');
  assert.equal(a.aiProvider().enabled, false);
  assert.equal((await a.handle('write a recap of today')).kind, 'ai-off');
  assert.deepEqual(netCalls, []);
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'netlify', 'mgc-admin-commands.js'), 'utf8');
  assert.doesNotMatch(src, /\bfetch\s*\(|XMLHttpRequest|supabase|\.rpc\(|api[_-]?key/i, 'plugin only calls the app adapters');
});

test('Gabe\'s sentence: confirm card shows the interpreted time, saves only on Confirm', async () => {
  const { a, calls, state, log } = world('owner');
  const card = await a.handle('Change the Saturday starting time to 1030 am');
  assert.equal(card.kind, 'confirm');
  assert.deepEqual(card.rows, [{ label: 'Saturday', before: 'Registration 6:00 AM · Tee 9:30 AM', after: 'Registration 6:00 AM · Tee 10:30 AM' }]);
  assert.match(card.text, /I read "1030 am" as 10:30 AM \(tee time\)\./);
  assert.doesNotMatch(card.text, /assumed/);
  assert.match(card.text, /every Saturday/);
  assert.equal(calls.length, 0, 'nothing saved before Confirm');
  await a.confirm(card.id);
  assert.equal(calls.find(c => c[0] === 'saveSchedule')[1].days.sat.start, '10:30');
  assert.equal(log[0].action, 'schedule_change'); assert.equal(log[0].after.sat.start, '10:30');
});

test('a guessed AM/PM is shown on the card so a wrong guess is visible before Confirm', async () => {
  const { a } = world('owner');
  const am = await a.handle('saturday tee time 8');
  assert.match(am.text, /I read "8" as 8:00 AM \(tee time\) — no AM\/PM given, so I assumed AM/);
  assert.equal(am.rows[0].after, 'Registration 6:00 AM · Tee 8:00 AM');
  const pm = await a.handle('saturday tee time 2');
  assert.match(pm.text, /assumed PM/); assert.match(pm.rows[0].after, /Tee 2:00 PM/);
  const exact = await a.handle('saturday tee time 8 pm');
  assert.doesNotMatch(exact.text, /assumed/);
});

test('relative moves: push back / move up shift the tee time and show before -> after', async () => {
  const { a, calls } = world('owner');
  const later = await a.handle('push back saturday start 30 minutes');
  assert.deepEqual(later.rows[0], { label: 'Saturday', before: 'Registration 6:00 AM · Tee 9:30 AM', after: 'Registration 6:00 AM · Tee 10:00 AM' });
  const earlier = await a.handle('move saturday tee time up an hour');
  assert.equal(earlier.rows[0].after, 'Registration 6:00 AM · Tee 8:30 AM');
  const unclear = await a.handle('saturday tee time 30 minutes');
  assert.ok(unclear.kind !== 'confirm'); assert.equal(calls.length, 0);
  await a.confirm(later.id); assert.equal(calls.find(c => c[0] === 'saveSchedule')[1].days.sat.start, '10:00');
});

test('"not sure" suggests admin commands, and tapping a suggestion still stops at a Confirm card', async () => {
  const { a, calls } = world('owner');
  const r = await a.handle('uhh saturday maybe a later start like ten thirty ish or whatever');
  const direct = r.kind === 'confirm';
  if (!direct) {
    assert.equal(r.kind, 'fallback');
    assert.ok(r.chips.some(c => /Saturday tee time to 10:30 AM/.test(c)), JSON.stringify(r.chips));
    for (const g of ["What's Chad's stats", 'Open the leaderboard', 'Rules', 'When does registration open']) assert.ok(!r.chips.includes(g));
    const chip = r.chips.find(c => /Saturday tee time to 10:30 AM/.test(c));
    const card = await a.handle(chip);
    assert.equal(card.kind, 'confirm'); assert.equal(calls.length, 0);
  }
  const z = await a.handle('zzz');
  assert.equal(z.kind, 'fallback'); assert.match(z.text, /admin commands/);
  assert.ok(z.chips.includes('Show the schedule') && z.chips.every(c => !/leaderboard|stats/i.test(c)));
  const e = await a.handle('');
  assert.ok(e.chips && e.chips.every(c => !/leaderboard/i.test(c)), 'empty input also suggests admin commands');
});
