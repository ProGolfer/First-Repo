// MGC-18 hybrid assistant: router, name matching, permissions, confirm-before-write, audit, AI stub.
// MGC-19: admin commands live on the Admin Assistant surface (surface: 'admin'); these tests use it unless noted.
// The regular (public) assistant's refusal/redirect is covered here and in assistant-admin.client.test.cjs.
// Pure fake data. No network: global fetch / XMLHttpRequest are replaced with tripwires for the whole file.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const netCalls = [];
globalThis.fetch = (...a) => { netCalls.push(['fetch', String(a[0])]); throw new Error('network is not allowed in assistant tests'); };
globalThis.XMLHttpRequest = function () { netCalls.push(['xhr']); throw new Error('network is not allowed'); };

const Core = require(path.join(__dirname, '..', 'netlify', 'mgc-assistant.js'));

const GOLFERS = [
  { id: 'g1', name: 'Chad Carter' }, { id: 'g2', name: 'Birdie Barb' }, { id: 'g3', name: 'Tee Tina' },
  { id: 'g4', name: 'Chip Shotz' }, { id: 'g5', name: 'Mike Johnson' }, { id: 'g6', name: 'Mike Jones' }, { id: 'g7', name: 'Gabe B' }
];
const TODAY = GOLFERS.slice(0, 4).map((g, i) => ({ ...g, team: i < 2 ? 1 : 2 }));
const ROLES = {
  owner: { isAdmin: true, isOwner: true, actor: 'Gabe B', verified: true, mode: 'account' },
  coadmin: { isAdmin: true, isOwner: false, actor: 'Birdie Barb', verified: true, mode: 'account' },
  password: { isAdmin: true, isOwner: false, actor: 'Admin (password login)', verified: false, mode: 'password' },
  golfer: { isAdmin: false, isOwner: false, actor: 'Tee Tina', verified: false, mode: 'golfer' },
  guest: { isAdmin: false, isOwner: false, actor: 'Guest', verified: false, mode: 'guest' }
};

function makeEnv(roleName = 'owner', surface = 'admin') {
  const calls = { announce: [], hole: [], setAdmin: [], log: [] };
  const holes = { '1:9': { submitted: true, par: 4, teamName: 'Team 1', playerScores: { g1: 4, g2: 5 } } };
  const env = {
    role: () => env._role,
    _role: ROLES[roleName],
    golfers: () => GOLFERS.map(g => ({ ...g, isAdmin: g.id === 'g7', isOwner: g.id === 'g7', linked: g.id !== 'g6' })),
    todayPlayers: () => TODAY,
    me: () => GOLFERS[2],
    stats: g => ({ rounds: 6, seasonWins: 2, careerWins: 3, season: 2026, average: 82.5, bestRound: 80, moneyWon: 165, recent: [{ label: 'Dec 5 · 81 strokes' }] }),
    todayTeams: () => [{ id: 1, name: 'Team 1', members: ['Chad Carter', 'Birdie Barb'] }],
    teamOf: g => ({ name: 'Team 1', members: ['Chad Carter', 'Birdie Barb'] }),
    todayScores: () => [{ team: 'Team 1', front: 10, back: 0, total: 10 }],
    hole: { read: (team, h) => holes[team + ':' + h] || { submitted: false, par: 4, teamName: 'Team ' + team, playerScores: {} } },
    points: (ps, par) => Object.values(ps).reduce((s, v) => s + Math.max(0, par + 2 - v), 0), // fake, NOT the real engine
    teamTotals: () => ({ front: 20, back: 15, total: 35 }),
    todayKey: () => '2026-12-09',
    actions: {
      postAnnouncement: async a => { calls.announce.push(a); return { ok: true }; },
      setHoleScore: async a => { calls.hole.push(a); holes[a.teamId + ':' + a.hole].playerScores[a.playerId] = a.strokes; return { ok: true }; }
    },
    backend: {
      logAction: async e => { calls.log.push(e); return { where: 'test' }; },
      listActions: async () => ({ rows: calls.log.slice().reverse(), where: 'test' }),
      listAdmins: async () => ({ rows: [{ name: 'Gabe B', owner: true }] }),
      adminCandidates: async () => env.golfers(),
      setAdmin: async (g, on) => { calls.setAdmin.push([g.id, on]); }
    }
  };
  env.surface = surface;
  return { env, calls, a: Core.createAssistant(env) };
}
const type = (a, t) => a.parse(t).best && a.parse(t).best.type;

test('router: lookups and navigation phrases map to the right intent', () => {
  const { a } = makeEnv();
  const cases = {
    "what's Chad's stats": 'lookup.stats', 'chad stats': 'lookup.stats', 'how many wins does Chad have': 'lookup.season_wins',
    "Chad's last round": 'lookup.last_results', 'open the leaderboard': 'nav.leaderboard', 'season center': 'nav.season',
    "today's teams": 'lookup.today_teams', 'who is winning today': 'lookup.today_scores', 'rules': 'lookup.rules',
    'help': 'help', 'when does registration open': 'lookup.schedule', 'show me Chad profile': 'nav.profile',
    'post announcement: Lunch | Burgers at noon': 'admin.announce', 'change Chad hole 9 to 5': 'admin.hole_score',
    'chad got a 5 on hole 9': 'admin.hole_score', 'show the audit log': 'admin.audit', 'list admins': 'admin.coadmin_list',
    'make Chad an admin': 'admin.coadmin_add', 'remove Chad as admin': 'admin.coadmin_remove'
  };
  for (const [t, want] of Object.entries(cases)) assert.equal(type(a, t), want, t);
});

test('router: typos and synonyms are tolerated', () => {
  const { a } = makeEnv();
  assert.equal(type(a, 'whats chads stast'), 'lookup.stats');
  assert.equal(type(a, 'leaderbord'), 'nav.leaderboard');
  assert.equal(type(a, 'take me to the seasn center'), 'nav.season');
  assert.equal(type(a, 'standings'), 'nav.leaderboard');
  const i = a.parse('change chad hole nine to a five').best;
  assert.equal(i.type, 'admin.hole_score'); assert.equal(i.entities.hole, 9); assert.equal(i.entities.strokes, 5);
  assert.equal(a.parse('change Chad hole 9 to 5 on 12/5').best.entities.otherRound !== undefined, true);
});

test('name matching: exact, first, last, typo, ambiguity', () => {
  const m = n => Core.matchGolfer(n, GOLFERS);
  assert.equal(m('Chad Carter').best.id, 'g1');
  assert.equal(m('chad').best.id, 'g1');
  assert.equal(m('carter').best.id, 'g1');
  assert.equal(m('chadd').best.id, 'g1');
  assert.equal(m('birdy barb').best.id, 'g2');
  const mike = m('mike');
  assert.ok(mike.ambiguous, 'two Mikes must ask');
  assert.deepEqual(mike.candidates.map(c => c.golfer.id).sort(), ['g5', 'g6']);
  assert.equal(m('zzzz').best, null);
});

test('ambiguous name gives "which golfer" choices that resolve', async () => {
  const { a } = makeEnv();
  const r = await a.handle("mike's stats");
  assert.match(r.text, /Which golfer/);
  assert.equal(r.choices.length, 2);
  const picked = await a.handle(r.choices[0].label, { intent: r.choices[0].intent });
  assert.equal(picked.kind, 'stats');
});

test('fallback offers suggestions; stats lookup is read-only', async () => {
  const { a, calls } = makeEnv();
  const f = await a.handle('asdf qwerty');
  assert.equal(f.kind, 'fallback'); assert.ok(f.chips.length >= 3);
  const s = await a.handle("what's Chad's stats");
  assert.equal(s.kind, 'stats'); assert.equal(s.golfer.name, 'Chad Carter'); assert.equal(s.stats.seasonWins, 2);
  assert.equal(calls.log.length + calls.announce.length + calls.hole.length, 0);
});

test('permissions: golfers and guests are refused every admin command in the regular assistant, nothing pending', async () => {
  for (const r of ['golfer', 'guest']) {
    const { a, calls } = makeEnv(r, 'public');
    for (const t of ['post announcement: Hi | there', 'change Chad hole 9 to 5', 'show the audit log', 'list admins', 'make Chad an admin']) {
      const res = await a.handle(t);
      assert.equal(res.kind, 'refused', r + ': ' + t);
      assert.match(res.text, /Only league admins/);
    }
    assert.equal(a.pendingCount(), 0);
    assert.equal(calls.announce.length + calls.hole.length + calls.setAdmin.length + calls.log.length, 0);
    // ...and in the Admin Assistant (if they ever reached it)
    const adm = makeEnv(r, 'admin');
    for (const t of ['post announcement: Hi | there', 'change Chad hole 9 to 5', 'show the audit log']) {
      const res = await adm.a.handle(t);
      assert.equal(res.kind, 'refused'); assert.match(res.text, /only for admins Gabe assigned/);
    }
    assert.equal(adm.a.pendingCount(), 0);
  }
});

test('permissions: co-admins get admin commands but not admin management; owner can manage', async () => {
  const co = makeEnv('coadmin');
  assert.equal((await co.a.handle('change Chad hole 9 to 5')).kind, 'confirm');
  const ref = await co.a.handle('make Tee Tina an admin');
  assert.equal(ref.kind, 'refused'); assert.match(ref.text, /owner/);
  const pw = makeEnv('password');
  const pwr = await pw.a.handle('make Tee Tina an admin');            // password login: no Admin Assistant at all (MGC-19)
  assert.equal(pwr.kind, 'refused'); assert.match(pwr.text, /signed in with their own email/);
  const own = makeEnv('owner');
  const card = await own.a.handle('make Tee Tina an admin');
  assert.equal(card.kind, 'confirm');
  await own.a.confirm(card.id);
  assert.deepEqual(own.calls.setAdmin, [['g3', true]]);
  assert.equal(own.calls.log[0].action, 'coadmin_grant');
  const unlinked = await own.a.handle('make Mike Jones an admin');
  assert.match(unlinked.text, /sign in once/);
});

test('confirm-before-write: announcement only posts on Confirm; Cancel writes nothing', async () => {
  const { a, calls } = makeEnv();
  const card = await a.handle('post announcement: Lunch after golf | Burgers at 12:30 and notify');
  assert.equal(card.kind, 'confirm');
  assert.equal(calls.announce.length, 0, 'nothing written before Confirm');
  assert.ok(card.rows.some(r => r.after === 'Lunch after golf'));
  const done = await a.confirm(card.id);
  assert.equal(done.kind, 'done');
  assert.equal(calls.announce.length, 1);
  assert.equal(calls.announce[0].title, 'Lunch after golf');
  assert.equal(calls.announce[0].notify, true);
  assert.match((await a.confirm(card.id)).text, /already finished/, 'a card cannot run twice');
  assert.equal(calls.announce.length, 1);
  const c2 = await a.handle('post announcement: Second | one');
  assert.match(a.cancel(c2.id).text, /Nothing was changed/);
  assert.match((await a.confirm(c2.id)).text, /already finished|cancelled/);
  assert.equal(calls.announce.length, 1);
});

test('hole edit: shows before -> after, writes through the save path only on Confirm, audits it', async () => {
  const { a, calls } = makeEnv('coadmin');
  const card = await a.handle('change Chad hole 9 to 3');
  assert.equal(card.kind, 'confirm');
  assert.deepEqual(card.rows[0], { label: 'Hole 9 (par 4)', before: '4', after: '3' });
  assert.equal(card.rows[1].before, '3'); assert.equal(card.rows[1].after, '4');      // fake points: 2 + 1 -> 3 + 1
  assert.equal(calls.hole.length, 0);
  await a.confirm(card.id);
  assert.deepEqual(calls.hole, [{ teamId: 1, hole: 9, playerId: 'g1', strokes: 3 }]);
  const e = calls.log[0];
  assert.equal(e.action, 'hole_score_edit'); assert.equal(e.actor, 'Birdie Barb'); assert.equal(e.verified, true);
  assert.equal(e.before.strokes, 4); assert.equal(e.after.strokes, 3);
  assert.equal(e.before.team.total, 35); assert.equal(e.after.team.total, 36);
  assert.equal(e.golfDate, '2026-12-09'); assert.ok(!Number.isNaN(Date.parse(e.at)));
});

test('hole edit guards: unsubmitted hole, bad score, same score, past round', async () => {
  const { a, calls } = makeEnv();
  assert.match((await a.handle('change Chad hole 3 to 5')).text, /hasn't been entered/);
  assert.match((await a.handle('change Chad hole 9 to 22')).text, /between 1 and 15/);
  assert.match((await a.handle('change Chad hole 9 to 4')).text, /Nothing to change/);
  assert.match((await a.handle('change Chad hole 9 to 5 on 12/5')).text, /only kept for today/);
  assert.equal(a.pendingCount(), 0); assert.equal(calls.hole.length, 0);
});

test('permission is re-checked at Confirm time', async () => {
  const { a, env, calls } = makeEnv('coadmin');
  const card = await a.handle('change Chad hole 9 to 3');
  env._role = ROLES.golfer;                                    // admin removed / logged out before tapping Confirm
  const r = await a.confirm(card.id);
  assert.equal(r.kind, 'refused');
  assert.equal(calls.hole.length + calls.log.length, 0);
});

test('audit: entries carry the signed-in actor; audit log lists entries newest first', async () => {
  const { a, calls } = makeEnv('coadmin');
  await a.confirm((await a.handle('post announcement: A | one')).id);
  await a.confirm((await a.handle('post announcement: B | two')).id);
  assert.equal(calls.log[0].verified, true); assert.equal(calls.log[0].actor, 'Birdie Barb');
  for (const k of ['action', 'subject', 'before', 'after', 'actor', 'verified', 'at']) assert.ok(k in calls.log[0], k);
  const list = await a.handle('show the audit log');
  assert.equal(list.kind, 'audit'); assert.equal(list.rows[0].subject, 'B');
});

test('AI slot ships disabled, is never called, and makes no network requests', async () => {
  const { a } = makeEnv();
  const p = a.aiProvider();
  assert.equal(p.enabled, false); assert.equal(p.name, 'none');
  let called = 0; p.complete = async () => { called++; return { text: 'x' }; };
  const r = await a.handle('write a funny recap of today');
  assert.equal(r.kind, 'ai-off');
  await a.handle('asdf qwerty'); await a.handle("what's Chad's stats");
  assert.equal(called, 0);
  assert.deepEqual(netCalls, []);
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'netlify', 'mgc-assistant.js'), 'utf8');
  assert.doesNotMatch(src, /\bfetch\s*\(|XMLHttpRequest|api[_-]?key\s*[:=]\s*['"][^'"]+/i, 'core has no network code and no key');
});

test('AI slot: a connected provider is used only for unmatched text, and its actions still need Confirm', async () => {
  const { a, calls } = makeEnv('golfer');
  assert.throws(() => a.setAiProvider({ enabled: true }));
  const seen = [];
  a.setAiProvider({ name: 'fake', enabled: true, complete: async req => { seen.push(req.text); return req.text.includes('recap') ? { text: 'A fine day.' } : { intent: { type: 'admin.hole_score', entities: { nameText: 'chad', hole: 9, strokes: 3 } } }; } });
  await a.handle("what's Chad's stats");                     // built-in, AI not consulted
  assert.deepEqual(seen, []);
  assert.equal((await a.handle('write a recap')).text, 'A fine day.');
  const r = await a.handle('pls fix that thing chad did on the ninth');
  assert.equal(r.kind, 'refused', 'AI-suggested admin action goes through the same permission check');
  assert.equal(calls.hole.length, 0);
});
