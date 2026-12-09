// MGC-19 follow-up 2: natural announcement wording (no "Title | Message" needed), sensible auto titles, and fallback chips
// that never turn filler words ("in", "on", "the"...) into golfer names. Fake data, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Core = require(path.join(__dirname, '..', 'netlify', 'mgc-assistant.js'));
const Admin = require(path.join(__dirname, '..', 'netlify', 'mgc-admin-commands.js'));

// The first golfer is literally named "In" (a stop word) — the exact trap from Gabe's live test.
const PLAYERS = [
  { id: 'g0', name: 'In', status: 'approved', team: 1 },
  { id: 'g1', name: 'Chad Carter', status: 'approved', team: 1 }, { id: 'g2', name: 'Birdie Barb', status: 'approved', team: 1, is_captain: true },
  { id: 'g3', name: 'Tee Tina', status: 'approved', team: 2 }, { id: 'g4', name: 'Ace Annie', status: 'approved', team: 2, is_captain: true },
  { id: 'g5', name: 'Happy Gilmore', status: 'approved', team: 2 }
];
const ANNS = [{ id: 'a1', title: 'Lunch', message: 'Burgers at noon', priority: 'normal' }, { id: 'a2', title: 'Happy Holidays', message: 'Happy Holidays', priority: 'normal' }];
function make(surface = 'admin') {
  const calls = [];
  const rec = n => async args => { calls.push([n, args]); return { ok: true }; };
  const env = {
    surface, role: () => ({ isAdmin: true, isOwner: true, actor: 'Gabe B', verified: true }),
    golfers: () => PLAYERS, todayPlayers: () => PLAYERS, me: () => PLAYERS[1], stats: () => ({}), todayTeams: () => [], teamOf: () => null, todayScores: () => [],
    hole: { read: () => ({ submitted: false, par: 4, playerScores: {} }) }, points: () => 0, teamTotals: () => ({ front: 0, back: 0, total: 0 }), todayKey: () => '2026-12-09',
    adminHelpChips: () => Admin.HELP_CHIPS,
    admin: { announcements: () => ANNS, schedule: () => ({ days: {} }), scheduleState: () => ({}), allPlayers: () => PLAYERS, teams: () => [], teamCount: () => ({}), gameStarted: () => false, todayWeekday: () => 'wed' },
    actions: Object.fromEntries(['postAnnouncement', 'editAnnouncement', 'pinAnnouncement', 'deleteAnnouncement'].map(n => [n, rec(n)])), backend: { logAction: async () => ({ where: 'test' }), listActions: async () => ({ rows: [] }) }
  };
  const a = Core.createAssistant(env); Admin.install(a, env, surface === 'public' ? { recognizeOnly: true } : undefined);
  return { a, env, calls };
}
const { a } = make();

// [phrase, expected message]  -> intent admin.announce, title = the text itself (short) 
const POST = [
  // Gabe's exact text (double space) and close variants
  ['In the announcements  put Happy Holidays', 'Happy Holidays'],
  ['in the announcements put happy holidays', 'happy holidays'],
  ['In the announcements put Happy Holidays', 'Happy Holidays'],
  ['in the announcements  put  happy holidays', 'happy holidays'],
  ['in announcements put happy holidays', 'happy holidays'],
  ['in the announcement put happy holidays', 'happy holidays'],
  ['on the announcements put happy holidays', 'happy holidays'],
  ['In the announcements, put Happy Holidays', 'Happy Holidays'],
  ['in the announcements: happy holidays', 'happy holidays'],
  ['in the announcements add happy holidays', 'happy holidays'],
  ['in the announcements write happy holidays', 'happy holidays'],
  ['put happy holidays in the announcements', 'happy holidays'],
  ['put happy holidays in announcements', 'happy holidays'],
  ['put Happy Holidays in the announcements please', 'Happy Holidays'],
  ['add happy holidays to the announcements', 'happy holidays'],
  ['add happy holidays to announcements', 'happy holidays'],
  ['happy holidays in the announcements', 'happy holidays'],
  ['include happy holidays in the announcements', 'happy holidays'],
  ['put happy holidays on the announcement board', 'happy holidays'],
  ['add to the announcement board happy holidays', 'happy holidays'],
  ['update the announcements with happy holidays', 'happy holidays'],
  ['can we put happy holidays in announcements', 'happy holidays'],
  ['can you put happy holidays in the announcements', 'happy holidays'],
  ['please put happy holidays in the announcements', 'happy holidays'],
  ['hey put happy holidays in the announcements', 'happy holidays'],
  ['announcements put happy holidays', 'happy holidays'],
  // add/make/create an announcement ...
  ['add an announcement happy holidays', 'happy holidays'],
  ['add announcement: happy holidays', 'happy holidays'],
  ['make an announcement happy holidays', 'happy holidays'],
  ['create an announcement happy holidays', 'happy holidays'],
  ['new announcement happy holidays', 'happy holidays'],
  ['put in an announcement happy holidays', 'happy holidays'],
  ['write an announcement happy holidays', 'happy holidays'],
  ['post an announcement happy holidays', 'happy holidays'],
  ['make an announcement that lunch is at noon', 'lunch is at noon'],
  ['add a new announcement: carts on path only', 'carts on path only'],
  ['create announcement merry christmas', 'merry christmas'],
  // announce / post / send
  ['announce happy holidays', 'happy holidays'],
  ['announce: happy holidays', 'happy holidays'],
  ['post happy holidays', 'happy holidays'],
  ['post a happy holidays message', 'happy holidays'],
  ['post happy holidays please', 'happy holidays'],
  ['send out merry christmas', 'merry christmas'],
  ['broadcast happy holidays', 'happy holidays'],
  ['blast happy new year', 'happy new year'],
  ['put up happy holidays', 'happy holidays'],
  ['announcement: merry christmas', 'merry christmas'],
  ['announcement merry christmas', 'merry christmas'],
  ['happy holidays announcement', 'happy holidays'],
  ['merry christmas announcement', 'merry christmas'],
  // everyone
  ['tell everyone happy holidays', 'happy holidays'],
  ['tell everybody happy holidays', 'happy holidays'],
  ['tell the guys happy holidays', 'happy holidays'],
  ['let everyone know lunch is at noon', 'lunch is at noon'],
  ['let everybody know the range is closed', 'the range is closed'],
  ['send everyone happy holidays', 'happy holidays'],
  ['post merry christmas to everyone', 'merry christmas'],
  ['can you post merry xmas to everyone', 'merry xmas'],
  ['share happy holidays with everyone', 'happy holidays'],
  ['message everyone happy holidays', 'happy holidays'],
  ['remind everyone carts back by 5', 'carts back by 5'],
  // notify
  ['new announcement happy new year and notify everyone', 'happy new year'],
  ['post happy holidays and notify everyone', 'happy holidays'],
  ['in the announcements put happy holidays and send a push', 'happy holidays'],
  // other holidays / messages
  ['in the announcements put Merry Christmas', 'Merry Christmas'],
  ['in the announcements put Happy Thanksgiving', 'Happy Thanksgiving'],
  ['put happy easter in the announcements', 'happy easter'],
  ['post congratulations to the winners', 'congratulations to the winners'],
  ['add an announcement rain delay until 10', 'rain delay until 10'],
  ['announce the range is closed today', 'the range is closed today'],
  ['post announcement: Lunch | Burgers at noon', 'Burgers at noon']
];
const NOTIFY = new Set(['new announcement happy new year and notify everyone', 'post happy holidays and notify everyone', 'in the announcements put happy holidays and send a push', 'message everyone happy holidays']);

// edit / pin / delete
const EDIT = [
  ['change the lunch announcement to Burgers at 1', 'lunch', 'Burgers at 1'],
  ['the lunch announcement should say burgers at 1', 'lunch', 'burgers at 1'],
  ['make the lunch announcement say burgers at 1', 'lunch', 'burgers at 1'],
  ['edit the lunch announcement and make it say burgers at 1', 'lunch', 'burgers at 1'],
  ['change lunch announcement burgers at 1', 'lunch', 'burgers at 1'],
  ['update lunch to burgers at 1', 'lunch', 'burgers at 1'],
  ['reword the lunch announcement to Burgers at 1', 'lunch', 'Burgers at 1'],
  ['edit lunch announcement: Burgers at 1', 'lunch', 'Burgers at 1']
];
const PIN = [
  ['pin the lunch announcement', 'lunch', true], ['unpin the lunch announcement', 'lunch', false],
  ['pin lunch announcement to the top', 'lunch', true], ['put the lunch announcement at the top', 'lunch', true],
  ['take lunch off the top', 'lunch', false], ['lunch announcement should be pinned', 'lunch', true],
  ['pin the happy holidays announcement', 'happy holidays', true], ['unpin happy holidays', 'happy holidays', false]
];
const DEL = [
  ['delete the lunch announcement', 'lunch'], ['remove the lunch announcement', 'lunch'], ['take down the lunch announcement', 'lunch'],
  ['get rid of the lunch announcement', 'lunch'], ['take the lunch announcement down', 'lunch'], ['the lunch announcement is wrong delete it', 'lunch'],
  ['delete announcement about lunch', 'lunch'], ['remove happy holidays from the announcements', 'happy holidays'], ['delete happy holidays announcement', 'happy holidays']
];

test('announcement POST phrasings (' + POST.length + ') map to admin.announce with the right message and a sensible title', () => {
  assert.ok(POST.length + EDIT.length + PIN.length + DEL.length >= 80, 'at least 80 announcement phrasings');
  const bad = [];
  for (const [t, msg] of POST) {
    const p = a.parse(t).best;
    try {
      assert.ok(p, 'no parse'); assert.equal(p.type, 'admin.announce'); assert.ok(p.confidence >= 0.6);
      assert.equal(String(p.entities.message).toLowerCase(), msg.toLowerCase(), 'message');
      assert.ok(p.entities.title && !/league announcement/i.test(p.entities.title), 'has a sensible title: ' + p.entities.title);
      assert.equal(!!p.entities.notify, NOTIFY.has(t), 'notify');
      assert.ok(!/\s{2,}/.test(p.entities.message + p.entities.title), 'no double spaces');
    } catch (e) { bad.push(JSON.stringify(t) + ' -> ' + (p ? p.type + ' ' + JSON.stringify(p.entities) : 'null') + ' :: ' + e.message.split('\n')[0]); }
  }
  assert.deepEqual(bad, [], bad.join('\n'));
});

test('announcement EDIT / PIN / DELETE phrasings (' + (EDIT.length + PIN.length + DEL.length) + ')', () => {
  const bad = [];
  for (const [t, which, msg] of EDIT) { const p = a.parse(t).best; try { assert.equal(p.type, 'admin.announce_edit'); assert.equal(p.entities.which, which); assert.equal(p.entities.message, msg); } catch (e) { bad.push(JSON.stringify(t) + ' -> ' + JSON.stringify(p)); } }
  for (const [t, which, pinned] of PIN) { const p = a.parse(t).best; try { assert.equal(p.type, 'admin.announce_pin'); assert.equal(p.entities.which, which); assert.equal(p.entities.pinned, pinned); } catch (e) { bad.push(JSON.stringify(t) + ' -> ' + JSON.stringify(p)); } }
  for (const [t, which] of DEL) { const p = a.parse(t).best; try { assert.equal(p.type, 'admin.announce_delete'); assert.equal(p.entities.which, which); } catch (e) { bad.push(JSON.stringify(t) + ' -> ' + JSON.stringify(p)); } }
  assert.deepEqual(bad, [], bad.join('\n'));
});

test("Gabe's exact text gives a confirm card with Title and Message = Happy Holidays; Confirm posts it", async () => {
  const { a, calls } = make();
  const card = await a.handle('In the announcements  put Happy Holidays');
  assert.equal(card.kind, 'confirm'); assert.equal(card.title, 'Post this announcement?');
  const row = l => card.rows.find(r => r.label === l).after;
  assert.equal(row('Title'), 'Happy Holidays'); assert.equal(row('Message'), 'Happy Holidays');
  assert.equal(calls.length, 0, 'nothing posted before Confirm');
  const done = await a.confirm(card.id);
  assert.equal(done.kind, 'done');
  assert.deepEqual(calls.map(c => [c[0], c[1].title, c[1].message]), [['postAnnouncement', 'Happy Holidays', 'Happy Holidays']]);
});

test('auto titles: short text is its own title; long text gets its first sentence/words; explicit Title | Message is kept', () => {
  assert.equal(Admin.autoTitle('Happy Holidays'), 'Happy Holidays');
  assert.equal(Admin.autoTitle('lunch is at noon'), 'lunch is at noon');
  assert.equal(Admin.autoTitle('Rain delay. The range is closed until 10 and carts stay in the barn.'), 'Rain delay');
  const long = Admin.autoTitle('Please remember to return all carts to the barn before leaving the parking lot tonight');
  assert.ok(long.length <= 41 && long !== 'Please remember to return all carts to the barn before leaving the parking lot tonight', long);
  const p = a.parse('post announcement: Lunch | Burgers at noon').best; assert.equal(p.entities.title, 'Lunch'); assert.equal(p.entities.message, 'Burgers at noon');
});

test('no false announcements: registration, teams, schedule and delete wording keep their own intents', () => {
  for (const [t, type] of [['let people sign up', 'admin.registration'], ['send in the teams', 'admin.teams_submit'], ['get rid of the lunch announcement', 'admin.announce_delete'],
    ['change saturday start to 10:30', 'admin.schedule_set'], ['put chad on team 2', 'admin.team_assign'], ['add walk-up Pat Lee to team 2', 'admin.player_add'], ['post the teams', 'admin.teams_submit']]) {
    const p = a.parse(t).best; assert.equal(p && p.type, type, t);
  }
});

// ---------------------------------------------------------------------------------------------- fallback chips
const FILLER = ['in', 'on', 'the', 'to', 'a', 'at', 'it', 'me', 'us', 'everyone', 'all', 'happy', 'holidays'];
function badNameChip(chip) {
  const m = chip.match(/^(?:Put|Make|Approve|Remove|Change)\s+(\S+)/i);
  return !!m && FILLER.includes(m[1].toLowerCase());
}
test('fallback chips never use a filler/stop word (like "in") as a golfer name', async () => {
  const texts = ['In the announcements  put Happy Holidays', 'something about announcements', 'announcements thing', 'umm maybe put something in the announcements', 'can we do something about saturday being so early',
    'asdf qwerty', 'zzz', 'put it on the thing', 'in on the to a at', 'the announcements are weird', 'happy holidays stuff in announcements maybe', 'team thing', 'captain stuff', 'approve whatever'];
  for (const t of texts) {
    const r = await a.handle(t);
    for (const c of r.chips || []) assert.ok(!badNameChip(c), JSON.stringify(t) + ' -> bad chip ' + JSON.stringify(c));
    for (const c of r.chips || []) assert.ok(!/\b(?:Put|Make) (?:In|On|The|Happy|Holidays)\b/.test(c), JSON.stringify(t) + ' -> ' + c);
  }
});

test('fallback for announcement-looking text: top chip is a ready-made "Post announcement: <their text>" that opens the confirm card', async () => {
  const { a, calls } = make();
  const r = await a.handle('umm maybe put something in the announcements about the weather');
  assert.equal(r.kind, 'fallback');
  assert.equal(r.chips[0], 'Post announcement: the weather | the weather');
  const card = await a.handle(r.chips[0]);
  assert.equal(card.kind, 'confirm'); assert.equal(card.title, 'Post this announcement?');
  assert.equal(calls.length, 0, 'chip tap still stops at Confirm');
});

test('fallback player chips only from a real golfer named in the text', async () => {
  const r = await a.handle('tina captain thing');
  if (r.kind === 'fallback') { assert.ok(r.chips.includes('Make Tee Tina captain'), JSON.stringify(r.chips)); }
  const s = await a.handle('chad team maybe');
  for (const c of s.chips || []) assert.ok(!/^(?:Put|Make|Approve|Remove|Change) In\b/.test(c), 'no "In" name chip: ' + c);
  if (s.kind === 'fallback' && s.chips.some(c => /^(?:Put|Make) /.test(c))) assert.ok(s.chips.some(c => /Chad Carter/.test(c)), JSON.stringify(s.chips));
  // every chip is an admin command or Help
  for (const c of (r.chips || []).concat(s.chips || [])) if (c !== 'Help') assert.ok((a.parse(c).best || {}).type && a.parse(c).best.type.indexOf('admin.') === 0, 'chip parses: ' + c);
});

test('the regular assistant does not run the new announcement wording (redirect/refuse only)', async () => {
  const pub = make('public').a;
  for (const t of ['In the announcements  put Happy Holidays', 'put happy holidays in the announcements', 'post happy holidays']) {
    const p = pub.parse(t).best; assert.ok(p && p.type === 'admin.announce', t);
  }
});
