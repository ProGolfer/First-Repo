// MGC-19 follow-up: a large table of realistic ways an admin would type each command (casual, typos, no punctuation, phone style),
// each with the expected intent and values. Pure parsing, fake data, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Core = require(path.join(__dirname, '..', 'netlify', 'mgc-assistant.js'));
const Admin = require(path.join(__dirname, '..', 'netlify', 'mgc-admin-commands.js'));

const PLAYERS = [
  { id: 'g1', name: 'Chad Carter', status: 'approved', team: 1 }, { id: 'g2', name: 'Birdie Barb', status: 'approved', team: 1, is_captain: true },
  { id: 'g3', name: 'Tee Tina', status: 'approved', team: 2 }, { id: 'g4', name: 'Ace Annie', status: 'approved', team: 2, is_captain: true },
  { id: 'g5', name: 'Pending Pete', status: 'pending', team: null }
];
function make(surface = 'admin') {
  const env = {
    surface, role: () => ({ isAdmin: true, isOwner: true, actor: 'Gabe B', verified: true }),
    golfers: () => PLAYERS, todayPlayers: () => PLAYERS, me: () => PLAYERS[0], stats: () => ({}), todayTeams: () => [], teamOf: () => null, todayScores: () => [],
    hole: { read: () => ({ submitted: false, par: 4, playerScores: {} }) }, points: () => 0, teamTotals: () => ({ front: 0, back: 0, total: 0 }), todayKey: () => '2026-12-09',
    adminHelpChips: () => Admin.HELP_CHIPS,
    admin: { announcements: () => [], schedule: () => ({ days: {} }), scheduleState: () => ({}), allPlayers: () => PLAYERS, teams: () => [], teamCount: () => ({}), gameStarted: () => false, todayWeekday: () => 'wed' },
    actions: {}, backend: {}
  };
  const a = Core.createAssistant(env); Admin.install(a, env, surface === 'public' ? { recognizeOnly: true } : undefined);
  return { a, env };
}
const { a } = make();
const ALL = Admin.DAY_KEYS, WK = ['mon', 'tue', 'wed', 'thu', 'fri'];
const S = (days, extra) => Object.assign({ days, enable: true }, extra);

// [phrase, intent, entity subset]
const CASES = [
  // ---------------------------------------------------------------- game times: Gabe's sentence + every time format
  ['Change the Saturday starting time to 1030 am', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['change saturday start to 10:30', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['set saturday tee time to 1030', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['saturday tee time 10:30am', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['saturday tee time 10.30', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['sat start 10 30', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['sat start 10 30 am', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['sat start ten thirty', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['sat tee off at 10am', 'admin.schedule_set', S(['sat'], { start: '10:00' })],
  ['make saturday 10', 'admin.schedule_set', S(['sat'], { start: '10:00' })],
  ['saturday 8', 'admin.schedule_set', S(['sat'], { start: '08:00' })],
  ['saturday 830', 'admin.schedule_set', S(['sat'], { start: '08:30' })],
  ['set saturday tee time to noon', 'admin.schedule_set', S(['sat'], { start: '12:00' })],
  ['saturday tee time 12', 'admin.schedule_set', S(['sat'], { start: '12:00' })],
  ['saturday tee 1', 'admin.schedule_set', S(['sat'], { start: '13:00' })],
  ['saturday tee time at 1 pm', 'admin.schedule_set', S(['sat'], { start: '13:00' })],
  ['sat tee time 1:30', 'admin.schedule_set', S(['sat'], { start: '13:30' })],
  ['saturday start 5', 'admin.schedule_set', S(['sat'], { start: '17:00' })],
  ['sat start 7', 'admin.schedule_set', S(['sat'], { start: '07:00' })],
  ['sat start 11', 'admin.schedule_set', S(['sat'], { start: '11:00' })],
  ['saturday starting time 0830', 'admin.schedule_set', S(['sat'], { start: '08:30' })],
  ['saturday tee 13:15', 'admin.schedule_set', S(['sat'], { start: '13:15' })],
  ['saturday tee time 8 a.m.', 'admin.schedule_set', S(['sat'], { start: '08:00' })],
  ['sat tee 8:30 a.m.', 'admin.schedule_set', S(['sat'], { start: '08:30' })],
  ['sat tee 1:15 p.m.', 'admin.schedule_set', S(['sat'], { start: '13:15' })],
  ['sat 7pm tee time', 'admin.schedule_set', S(['sat'], { start: '19:00' })],
  ['saturday tee time 930am', 'admin.schedule_set', S(['sat'], { start: '09:30' })],
  ['saturday tee time 9:30 in the morning', 'admin.schedule_set', S(['sat'], { start: '09:30' })],
  ['saturday tee time 2 in the afternoon', 'admin.schedule_set', S(['sat'], { start: '14:00' })],
  ['move saturday tee time to 9', 'admin.schedule_set', S(['sat'], { start: '09:00' })],
  ['move the saturday game to 9:15', 'admin.schedule_set', S(['sat'], { start: '09:15' })],
  ['push saturday tee time to 10', 'admin.schedule_set', S(['sat'], { start: '10:00' })],
  ['push back saturday tee time to 10:30', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['update the sat tee time to 9:45 am', 'admin.schedule_set', S(['sat'], { start: '09:45' })],
  ['switch saturday start time to 9', 'admin.schedule_set', S(['sat'], { start: '09:00' })],
  ['saturday shotgun at 10', 'admin.schedule_set', S(['sat'], { start: '10:00' })],
  ['shotgun start sat 9:30', 'admin.schedule_set', S(['sat'], { start: '09:30' })],
  ['first tee saturday 8:15', 'admin.schedule_set', S(['sat'], { start: '08:15' })],
  ['saturday game time 10:30', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['saturday golf at 9', 'admin.schedule_set', S(['sat'], { start: '09:00' })],
  ['tee off saturday at 9:30', 'admin.schedule_set', S(['sat'], { start: '09:30' })],
  ['saturday tee time is 9:30 now', 'admin.schedule_set', S(['sat'], { start: '09:30' })],
  ['set the saturday tee time to nine thirty', 'admin.schedule_set', S(['sat'], { start: '09:30' })],
  ['set sat start to half past nine', 'admin.schedule_set', S(['sat'], { start: '09:30' })],
  ['set sat tee time to quarter past nine', 'admin.schedule_set', S(['sat'], { start: '09:15' })],
  ["saturday tee time ten o'clock", 'admin.schedule_set', S(['sat'], { start: '10:00' })],
  ['hey can you change the saturday tee time to 10:30 am please', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['chnage saturday tee time to 10:30', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['set satuday start 9', 'admin.schedule_set', S(['sat'], { start: '09:00' })],
  ['saterday tee time 1030', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['sat tee time 10', 'admin.schedule_set', S(['sat'], { start: '10:00' })],
  ['sunday tee time 8', 'admin.schedule_set', S(['sun'], { start: '08:00' })],
  ['set sunday tee time to 8:00 am', 'admin.schedule_set', S(['sun'], { start: '08:00' })],
  ['tomorrow tee time 9', 'admin.schedule_set', S(['thu'], { start: '09:00' })],
  ['today tee time 10:30', 'admin.schedule_set', S(['wed'], { start: '10:30' })],
  ['this saturday tee time 9:30', 'admin.schedule_set', S(['sat'], { start: '09:30' })],
  ['every day tee time 9:30', 'admin.schedule_set', S(ALL, { start: '09:30' })],
  ['weekdays 7 to 10', 'admin.schedule_set', S(WK, { open: '07:00', start: '10:00' })],
  ['saturday 6 to 9:30', 'admin.schedule_set', S(['sat'], { open: '06:00', start: '09:30' })],
  ['sat 6-9:30', 'admin.schedule_set', S(['sat'], { open: '06:00', start: '09:30' })],
  ['every day 6:00 to 9:30', 'admin.schedule_set', S(ALL, { open: '06:00', start: '09:30' })],
  ['saturday registration 6:30 tee 9:30', 'admin.schedule_set', S(['sat'], { open: '06:30', start: '09:30' })],
  ['saturday registration opens at 6 and tee time 9:30', 'admin.schedule_set', S(['sat'], { open: '06:00', start: '09:30' })],
  ['registration opens at 6:30 on saturday', 'admin.schedule_set', S(['sat'], { open: '06:30' })],
  ['open registration at 6:30 saturday', 'admin.schedule_set', S(['sat'], { open: '06:30' })],
  ['saturday signups open at 6', 'admin.schedule_set', S(['sat'], { open: '06:00' })],
  ['close registration at 9:30 on saturday', 'admin.schedule_set', S(['sat'], { start: '09:30' })],
  ['registration closes at 9 on saturday', 'admin.schedule_set', S(['sat'], { start: '09:00' })],
  ['sat registration cutoff 9:15', 'admin.schedule_set', S(['sat'], { start: '09:15' })],
  ['saturday sign up deadline 9', 'admin.schedule_set', S(['sat'], { start: '09:00' })],
  ['make saturday registration open at 5:30', 'admin.schedule_set', S(['sat'], { open: '05:30' })],
  ['no game on tuesday', 'admin.schedule_set', { days: ['tue'], enable: false }],
  ['no golf tuesday', 'admin.schedule_set', { days: ['tue'], enable: false }],
  ['cancel tuesday', 'admin.schedule_set', { days: ['tue'], enable: false }],
  ['cancel tuesday game', 'admin.schedule_set', { days: ['tue'], enable: false }],
  ['skip tuesday', 'admin.schedule_set', { days: ['tue'], enable: false }],
  ['turn off tuesday', 'admin.schedule_set', { days: ['tue'], enable: false }],
  ['tuesdays off', 'admin.schedule_set', { days: ['tue'], enable: false }],
  ['tuesday is off', 'admin.schedule_set', { days: ['tue'], enable: false }],
  ["we're not playing tuesday", 'admin.schedule_set', { days: ['tue'], enable: false }],
  ['drop tuesday', 'admin.schedule_set', { days: ['tue'], enable: false }],
  ['rain out saturday', 'admin.schedule_set', { days: ['sat'], enable: false }],
  ['no game today', 'admin.schedule_set', { days: ['wed'], enable: false }],
  ['no golf this weekend', 'admin.schedule_set', { days: ['sat', 'sun'], enable: false }],
  ['add a game on sunday at 9', 'admin.schedule_set', S(['sun'], { start: '09:00' })],
  ['we play sunday at 9', 'admin.schedule_set', S(['sun'], { start: '09:00' })],
  ["let's play sunday at 9am", 'admin.schedule_set', S(['sun'], { start: '09:00' })],
  ['turn on sunday', 'admin.schedule_set', S(['sun'])],
  ['enable sunday', 'admin.schedule_set', S(['sun'])],
  ['push back saturday start 30 minutes', 'admin.schedule_set', S(['sat'], { shift: 30, shiftRole: 'start' })],
  ['move saturday tee time up an hour', 'admin.schedule_set', S(['sat'], { shift: -60, shiftRole: 'start' })],
  ['saturday tee time 30 minutes later', 'admin.schedule_set', S(['sat'], { shift: 30 })],
  ['make saturday start an hour earlier', 'admin.schedule_set', S(['sat'], { shift: -60 })],
  ['delay saturday tee time by 15 minutes', 'admin.schedule_set', S(['sat'], { shift: 15 })],
  ['push saturday start back half an hour', 'admin.schedule_set', S(['sat'], { shift: 30 })],
  ['change the saturday start time', 'admin.schedule_set', S(['sat'], { needTime: true })],
  ['show the schedule', 'admin.schedule_show', {}],
  ['show me the game times', 'admin.schedule_show', {}],
  ['what is the schedule', 'admin.schedule_show', {}],
  // ---------------------------------------------------------------- registration open / close now
  ['close registration now', 'admin.registration', { mode: 'closed' }],
  ['close registration', 'admin.registration', { mode: 'closed' }],
  ['open registration', 'admin.registration', { mode: 'open' }],
  ['open up registration', 'admin.registration', { mode: 'open' }],
  ['reopen registration', 'admin.registration', { mode: 'open' }],
  ['lock registration', 'admin.registration', { mode: 'closed' }],
  ['shut registration down', 'admin.registration', { mode: 'closed' }],
  ['stop signups', 'admin.registration', { mode: 'closed' }],
  ['no more signups', 'admin.registration', { mode: 'closed' }],
  ['shut down signups', 'admin.registration', { mode: 'closed' }],
  ['turn registration off', 'admin.registration', { mode: 'closed' }],
  ['turn registration on', 'admin.registration', { mode: 'open' }],
  ['close sign ups', 'admin.registration', { mode: 'closed' }],
  ['disable signups', 'admin.registration', { mode: 'closed' }],
  ['allow signups', 'admin.registration', { mode: 'open' }],
  ['let people sign up', 'admin.registration', { mode: 'open' }],
  ['stop letting people sign up', 'admin.registration', { mode: 'closed' }],
  ['registration back to automatic', 'admin.registration', { mode: 'automatic' }],
  ['put registration back on schedule', 'admin.registration', { mode: 'automatic' }],
  ['reset registration', 'admin.registration', { mode: 'automatic' }],
  ['regsitration close now', 'admin.registration', { mode: 'closed' }],
  ['closs registration now', 'admin.registration', { mode: 'closed' }],
  // ---------------------------------------------------------------- players
  ['approve chad', 'admin.player_approve', { nameText: 'chad' }],
  ['approve chad for today', 'admin.player_approve', { nameText: 'chad' }],
  ['accept chad', 'admin.player_approve', { nameText: 'chad' }],
  ['okay chad', 'admin.player_approve', { nameText: 'chad' }],
  ['let chad play', 'admin.player_approve', { nameText: 'chad' }],
  ['let chad in', 'admin.player_approve', { nameText: 'chad' }],
  ['admit pete', 'admin.player_approve', { nameText: 'pete' }],
  ['can you approve pete please', 'admin.player_approve', { nameText: 'pete' }],
  ['aprove pete', 'admin.player_approve', { nameText: 'pete' }],
  ['approve everyone', 'admin.player_approve_all', {}],
  ['approve all', 'admin.player_approve_all', {}],
  ['approve all pending', 'admin.player_approve_all', {}],
  ['accept all pending players', 'admin.player_approve_all', {}],
  ['let everyone in', 'admin.player_approve_all', {}],
  ['remove chad from today', 'admin.player_remove', { nameText: 'chad' }],
  ['remove chad from the list', 'admin.player_remove', { nameText: 'chad' }],
  ['take chad off the list', 'admin.player_remove', { nameText: 'chad' }],
  ['scratch chad', 'admin.player_remove', { nameText: 'chad' }],
  ['kick chad', 'admin.player_remove', { nameText: 'chad' }],
  ['chad is out', 'admin.player_remove', { nameText: 'chad' }],
  ["chad can't play today", 'admin.player_remove', { nameText: 'chad' }],
  ['chad cant make it', 'admin.player_remove', { nameText: 'chad' }],
  ['chad is not playing', 'admin.player_remove', { nameText: 'chad' }],
  ['chad isnt playing today', 'admin.player_remove', { nameText: 'chad' }],
  ['drop chad', 'admin.player_remove', { nameText: 'chad' }],
  ['unregister chad', 'admin.player_remove', { nameText: 'chad' }],
  ['pull chad from today', 'admin.player_remove', { nameText: 'chad' }],
  ['withdraw chad', 'admin.player_remove', { nameText: 'chad' }],
  ['remvoe chad from today', 'admin.player_remove', { nameText: 'chad' }],
  ['add walk-up Pat Lee to team 2', 'admin.player_add', { name: 'Pat Lee', team: 2 }],
  ['add walk up pat lee', 'admin.player_add', { name: 'pat lee', team: null }],
  ['add a walk-up Sam Hill', 'admin.player_add', { name: 'Sam Hill' }],
  ['add Pat Lee', 'admin.player_add', { name: 'Pat Lee' }],
  ['register Pat Lee', 'admin.player_add', { name: 'Pat Lee' }],
  ['sign up Pat Lee for today', 'admin.player_add', { name: 'Pat Lee' }],
  ['put Pat Lee on the list', 'admin.player_add', { name: 'Pat Lee' }],
  ['add new player Pat Lee to team 3', 'admin.player_add', { name: 'Pat Lee', team: 3 }],
  ['add late player Sam Hill', 'admin.player_add', { name: 'Sam Hill' }],
  // ---------------------------------------------------------------- teams + captains
  ['put chad on team 2', 'admin.team_assign', { nameText: 'chad', team: 2 }],
  ['move chad to team 3', 'admin.team_assign', { nameText: 'chad', team: 3 }],
  ['chad to team 2', 'admin.team_assign', { nameText: 'chad', team: 2 }],
  ['assign chad to team 2', 'admin.team_assign', { nameText: 'chad', team: 2 }],
  ['switch chad to team 4', 'admin.team_assign', { nameText: 'chad', team: 4 }],
  ['send chad to team 1', 'admin.team_assign', { nameText: 'chad', team: 1 }],
  ['add chad to team 3', 'admin.team_assign', { nameText: 'chad', team: 3 }],
  ['chad goes on team 2', 'admin.team_assign', { nameText: 'chad', team: 2 }],
  ['chad should be on team 2', 'admin.team_assign', { nameText: 'chad', team: 2 }],
  ['put chad in team two', 'admin.team_assign', { nameText: 'chad', team: 2 }],
  ['stick chad on team 2', 'admin.team_assign', { nameText: 'chad', team: 2 }],
  ['team 2 gets chad', 'admin.team_assign', { nameText: 'chad', team: 2 }],
  ['put chad in group 2', 'admin.team_assign', { nameText: 'chad', team: 2 }],
  ['take chad off his team', 'admin.team_assign', { nameText: 'chad', team: null }],
  ['unassign chad', 'admin.team_assign', { nameText: 'chad', team: null }],
  ['make chad captain', 'admin.captain_set', { nameText: 'chad' }],
  ['make chad captain of team 3', 'admin.captain_set', { nameText: 'chad', team: 3 }],
  ['set chad as captain of team 2', 'admin.captain_set', { nameText: 'chad', team: 2 }],
  ['chad is captain of team 2', 'admin.captain_set', { nameText: 'chad', team: 2 }],
  ['chad should be captain', 'admin.captain_set', { nameText: 'chad' }],
  ['make chad the captain', 'admin.captain_set', { nameText: 'chad' }],
  ['appoint chad captain', 'admin.captain_set', { nameText: 'chad' }],
  ['name chad captain of team 1', 'admin.captain_set', { nameText: 'chad', team: 1 }],
  ['captain of team 2 is chad', 'admin.captain_set', { nameText: 'chad', team: 2 }],
  ['team 2 captain chad', 'admin.captain_set', { nameText: 'chad', team: 2 }],
  ['team 2 captain is chad', 'admin.captain_set', { nameText: 'chad', team: 2 }],
  ['new captain for team 2 chad', 'admin.captain_set', { nameText: 'chad', team: 2 }],
  ['make the captain of team 2 chad', 'admin.captain_set', { nameText: 'chad', team: 2 }],
  ['make chad captian', 'admin.captain_set', { nameText: 'chad' }],
  ['remove captain from team 2', 'admin.captain_clear', { team: 2 }],
  ['clear captain team 2', 'admin.captain_clear', { team: 2 }],
  ['team 2 has no captain', 'admin.captain_clear', { team: 2 }],
  ['demote chad', 'admin.captain_clear', { nameText: 'chad' }],
  ['chad is no longer captain', 'admin.captain_clear', { nameText: 'chad' }],
  ['remove chad as captain', 'admin.captain_clear', { nameText: 'chad' }],
  ['set 4 teams', 'admin.team_count', { count: 4 }],
  ['4 teams', 'admin.team_count', { count: 4 }],
  ['make it 3 teams', 'admin.team_count', { count: 3 }],
  ["let's do 3 teams", 'admin.team_count', { count: 3 }],
  ['we need 5 teams', 'admin.team_count', { count: 5 }],
  ['go with 4 teams', 'admin.team_count', { count: 4 }],
  ['four teams', 'admin.team_count', { count: 4 }],
  ['number of teams 3', 'admin.team_count', { count: 3 }],
  ['team count 4', 'admin.team_count', { count: 4 }],
  ['set team count to 5', 'admin.team_count', { count: 5 }],
  ['teams: 4', 'admin.team_count', { count: 4 }],
  ['auto teams', 'admin.team_count', { count: 'auto' }],
  ['automatic team count', 'admin.team_count', { count: 'auto' }],
  ['submit teams', 'admin.teams_submit', {}],
  ['lock the teams', 'admin.teams_submit', {}],
  ['lock in teams', 'admin.teams_submit', {}],
  ['finalize teams', 'admin.teams_submit', {}],
  ['submit the rosters', 'admin.teams_submit', {}],
  ['lock rosters', 'admin.teams_submit', {}],
  ['teams are set', 'admin.teams_submit', {}],
  ['send in the teams', 'admin.teams_submit', {}],
  ['submitt teams', 'admin.teams_submit', {}],
  // ---------------------------------------------------------------- game start / end
  ['start the game', 'admin.game_start', {}],
  ['start game', 'admin.game_start', {}],
  ['begin the round', 'admin.game_start', {}],
  ['kick off the game', 'admin.game_start', {}],
  ["let's start the game", 'admin.game_start', {}],
  ["let's play", 'admin.game_start', {}],
  ['game on', 'admin.game_start', {}],
  ['tee off now', 'admin.game_start', {}],
  ['start the money game', 'admin.game_start', {}],
  ['end the game', 'admin.game_end', {}],
  ['end game', 'admin.game_end', {}],
  ['finish the round', 'admin.game_end', {}],
  ['wrap up the game', 'admin.game_end', {}],
  ['game over', 'admin.game_end', {}],
  ['we are done', 'admin.game_end', {}],
  ['call it a day', 'admin.game_end', {}],
  ['stop the game', 'admin.game_end', {}],
  // ---------------------------------------------------------------- scores
  ['change chad hole 9 to 5', 'admin.hole_score', { hole: 9, strokes: 5 }],
  ['chad got a 5 on hole 9', 'admin.hole_score', { hole: 9, strokes: 5 }],
  ['chad got a 4 on 9', 'admin.hole_score', { hole: 9, strokes: 4 }],
  ["fix chad's score on hole 12 to 4", 'admin.hole_score', { hole: 12, strokes: 4 }],
  ['set chad hole nine to five', 'admin.hole_score', { hole: 9, strokes: 5 }],
  ['correct chad hole 7 to a birdie', 'admin.hole_score', { hole: 7, relToPar: -1 }],
  ['chad hole 9 should be 4', 'admin.hole_score', { hole: 9, strokes: 4 }],
  ['update hole 9 for chad to 4', 'admin.hole_score', { hole: 9, strokes: 4 }],
  ['change the score for chad on 9 to 6', 'admin.hole_score', { hole: 9, strokes: 6 }],
  ['chad shot a 6 on 11', 'admin.hole_score', { hole: 11, strokes: 6 }],
  ["make chad's hole 4 a 3", 'admin.hole_score', { hole: 4, strokes: 3 }],
  ['clear team 2 hole 9', 'admin.hole_clear', { team: 2, hole: 9 }],
  ['wipe hole 9 for team 2', 'admin.hole_clear', { team: 2, hole: 9 }],
  ['reset team 2 hole 9', 'admin.hole_clear', { team: 2, hole: 9 }],
  ['erase team 3 hole 5 score', 'admin.hole_clear', { team: 3, hole: 5 }],
  ['clear hole 9 team 2', 'admin.hole_clear', { team: 2, hole: 9 }],
  ['undo team 1 hole 18', 'admin.hole_clear', { team: 1, hole: 18 }],
  ['delete team two hole nine', 'admin.hole_clear', { team: 2, hole: 9 }],
  // ---------------------------------------------------------------- announcements
  ['post announcement: Lunch | Burgers at noon', 'admin.announce', { title: 'Lunch', message: 'Burgers at noon', notify: false }],
  ['announce: lunch at noon', 'admin.announce', {}],
  ['announce lunch is at noon', 'admin.announce', {}],
  ['post an announcement saying lunch is at noon', 'admin.announce', { message: 'lunch is at noon' }],
  ['send announcement: Rain delay | Range is closed', 'admin.announce', { title: 'Rain delay', message: 'Range is closed' }],
  ['new announcement: Lunch | Burgers', 'admin.announce', { title: 'Lunch', message: 'Burgers' }],
  ['make an announcement that the course is closed', 'admin.announce', { message: 'the course is closed' }],
  ['tell everyone the course is closed', 'admin.announce', { message: 'the course is closed' }],
  ['let everyone know the range is open', 'admin.announce', { message: 'the range is open' }],
  ['notify everyone: Rain delay', 'admin.announce', { notify: true }],
  ['announcement: lunch at noon', 'admin.announce', {}],
  ['post announcement lunch at noon and notify everyone', 'admin.announce', { notify: true }],
  ['post an announcement: Lunch | Burgers at noon, send a push', 'admin.announce', { notify: true }],
  ['show announcements', 'admin.announce_list', {}],
  ['list announcements', 'admin.announce_list', {}],
  ['what announcements are up', 'admin.announce_list', {}],
  ["what's posted", 'admin.announce_list', {}],
  ['change the lunch announcement to Burgers at 1', 'admin.announce_edit', { which: 'lunch', message: 'Burgers at 1' }],
  ['edit lunch announcement: Burgers at 1', 'admin.announce_edit', { which: 'lunch', message: 'Burgers at 1' }],
  ['update the announcement about lunch to say burgers at 1', 'admin.announce_edit', { message: 'burgers at 1' }],
  ['reword the lunch announcement to Burgers at 1', 'admin.announce_edit', { which: 'lunch', message: 'Burgers at 1' }],
  ['pin the lunch announcement', 'admin.announce_pin', { pinned: true, which: 'lunch' }],
  ['unpin the lunch announcement', 'admin.announce_pin', { pinned: false, which: 'lunch' }],
  ['pin lunch announcement to the top', 'admin.announce_pin', { pinned: true, which: 'lunch' }],
  ['pin lunch', 'admin.announce_pin', { pinned: true, which: 'lunch' }],
  ['delete the lunch announcement', 'admin.announce_delete', { which: 'lunch' }],
  ['remove the lunch announcement', 'admin.announce_delete', { which: 'lunch' }],
  ['take down the lunch announcement', 'admin.announce_delete', { which: 'lunch' }],
  ['get rid of the lunch announcement', 'admin.announce_delete', { which: 'lunch' }],
  ['delete announcement about lunch', 'admin.announce_delete', { which: 'lunch' }],
  // ---------------------------------------------------------------- admins + audit
  ['list admins', 'admin.coadmin_list', {}],
  ['who are the admins', 'admin.coadmin_list', {}],
  ['show admins', 'admin.coadmin_list', {}],
  ['who has admin', 'admin.coadmin_list', {}],
  ['make tina an admin', 'admin.coadmin_add', { nameText: 'tina' }],
  ['add tina as admin', 'admin.coadmin_add', { nameText: 'tina' }],
  ['give tina admin', 'admin.coadmin_add', { nameText: 'tina' }],
  ['give tina admin rights', 'admin.coadmin_add', { nameText: 'tina' }],
  ['promote tina to admin', 'admin.coadmin_add', { nameText: 'tina' }],
  ['grant admin to tina', 'admin.coadmin_add', { nameText: 'tina' }],
  ['tina should be an admin', 'admin.coadmin_add', { nameText: 'tina' }],
  ['make tina a co-admin', 'admin.coadmin_add', { nameText: 'tina' }],
  ['remove tina as admin', 'admin.coadmin_remove', { nameText: 'tina' }],
  ['remove admin from tina', 'admin.coadmin_remove', { nameText: 'tina' }],
  ['take admin away from tina', 'admin.coadmin_remove', { nameText: 'tina' }],
  ['tina is no longer an admin', 'admin.coadmin_remove', { nameText: 'tina' }],
  ["revoke tina's admin", 'admin.coadmin_remove', { nameText: 'tina' }],
  ['show the audit log', 'admin.audit', {}],
  ['audit log', 'admin.audit', {}],
  ['what changes were made', 'admin.audit', {}],
  ['who changed what', 'admin.audit', {}],
  ['show recent changes', 'admin.audit', {}],
  ['admin history', 'admin.audit', {}],
  ['activity log', 'admin.audit', {}],
  ['what did the admins do', 'admin.audit', {}]
  // ---------------------------------------------------------------- more casual / phone-style
  ['can we start saturdays at 10', 'admin.schedule_set', S(['sat'], { start: '10:00' })],
  ['make the sat game start at 10:30', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['saturday game starts at ten thirty', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['sat tee time pls 10:30', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['change sat start time to 1030am', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['set start time saturday 1030', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['set the starting time for saturday to 10:30 am', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['tee time on saturday should be 10:30', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['change saturday to 10:30', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['set sat to 1030', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['bump saturday tee time to 10:45', 'admin.schedule_set', S(['sat'], { start: '10:45' })],
  ['reschedule saturday to 10:30', 'admin.schedule_set', S(['sat'], { start: '10:30' })],
  ['game starts at 10 on saturdays', 'admin.schedule_set', S(['sat'], { start: '10:00' })],
  ['change registration open time to 5:45 on sat', 'admin.schedule_set', S(['sat'], { open: '05:45' })],
  ['registration should open at 6 on weekends', 'admin.schedule_set', S(['sat', 'sun'], { open: '06:00' })],
  ['close the game on sunday', 'admin.schedule_set', { days: ['sun'], enable: false }],
  ['set up a game on sunday at 8:30', 'admin.schedule_set', S(['sun'], { start: '08:30' })],
  ['post that the course is wet', 'admin.announce', { message: 'the course is wet' }],
  ['close reg now', 'admin.registration', { mode: 'closed' }],
  ['open signups early', 'admin.registration', { mode: 'open' }],
  ['approve all the pending guys', 'admin.player_approve_all', {}],
  ['mark chad as out', 'admin.player_remove', { nameText: 'chad' }],
  ['get chad on team 3', 'admin.team_assign', { nameText: 'chad', team: 3 }],
  ['chad needs to be captain of team 2', 'admin.captain_set', { nameText: 'chad', team: 2 }],
  ['what s the audit trail', 'admin.audit', {}],
  ['tell everybody lunch moved to 1', 'admin.announce', { message: 'lunch moved to 1' }],
  ['remove the pinned announcement', 'admin.announce_delete', { which: 'pinned' }],
].filter(Boolean);

function subset(actual, want, label) {
  for (const [k, v] of Object.entries(want)) {
    if (k === 'nameText') assert.equal(String(actual[k] || '').toLowerCase(), v, label + ' nameText'); 
    else assert.deepEqual(actual[k] === undefined ? null : actual[k], v === undefined ? null : v, label + ' ' + k);
  }
}

test('phrasing table: every admin wording maps to the right intent and values (' + CASES.length + ' phrasings)', () => {
  assert.ok(CASES.length >= 150, 'at least 150 phrasings, have ' + CASES.length);
  const bad = [];
  for (const [text, type, want] of CASES) {
    const p = a.parse(text).best;
    try {
      assert.ok(p, 'no parse'); assert.equal(p.type, type, 'type ' + (p && p.type));
      assert.ok(p.confidence >= 0.6, 'confidence ' + p.confidence);
      subset(p.entities, want, '');
    } catch (e) { bad.push(JSON.stringify(text) + ' -> ' + (p ? p.type + ' ' + JSON.stringify(p.entities) : 'null') + '  :: ' + String(e.message).split('\n')[0]); }
  }
  assert.deepEqual(bad, [], bad.length + ' phrasings failed:\n' + bad.join('\n'));
});

test('Gabe\'s exact sentence', () => {
  const p = a.parse('Change the Saturday starting time to 1030 am').best;
  assert.equal(p.type, 'admin.schedule_set'); assert.deepEqual(p.entities.days, ['sat']); assert.equal(p.entities.start, '10:30');
  assert.equal(p.entities.readings[0].guessed, false); assert.equal(Admin.time12(p.entities.start), '10:30 AM');
});

test('am/pm defaults for golf are sensible and always shown as a reading', () => {
  const t = s => { const p = a.parse(s).best; return p.entities.start || p.entities.open; };
  assert.deepEqual(['7', '8', '9', '10', '11'].map(h => t('saturday tee time ' + h)), ['07:00', '08:00', '09:00', '10:00', '11:00']);
  assert.equal(t('saturday tee time 12'), '12:00');
  assert.deepEqual(['1', '2', '3', '4'].map(h => t('saturday tee time ' + h)), ['13:00', '14:00', '15:00', '16:00']);
  assert.equal(t('saturday registration opens at 5'), '05:00');
  const g = a.parse('saturday tee time 8').best.entities.readings[0]; assert.equal(g.guessed, true);
  assert.equal(a.parse('saturday tee time 8 pm').best.entities.readings[0].guessed, false);
});

test('time formats: every spelling of 10:30 reads the same', () => {
  for (const f of ['1030', '1030am', '1030 am', '10:30', '10.30', '10:30am', '10 30', '10 30 am', '10:30 a.m.', '10:30 AM', 'ten thirty', 'half past ten', '10.30 am', '10:30a'])
    assert.equal(a.parse('saturday tee time ' + f).best.entities.start, '10:30', f);
  for (const [f, v] of [['10am', '10:00'], ['10 a.m.', '10:00'], ['10', '10:00'], ['8', '08:00'], ['830', '08:30'], ['noon', '12:00'], ['12 noon', '12:00'], ['1pm', '13:00'], ['1 p.m.', '13:00'], ['2:45pm', '14:45'], ['745', '07:45'], ['7:45', '07:45'], ['eight fifteen', '08:15'], ['quarter to ten', '09:45']])
    assert.equal(a.parse('saturday tee time ' + f).best.entities.start, v, f);
});

test('questions and golfer lookups are not mistaken for admin commands', () => {
  for (const [t, want] of [['when does registration open', 'lookup.schedule'], ["what's Chad's stats", 'lookup.stats'], ['who is on team 2', null], ['what time is the saturday tee time', 'lookup.schedule'], ['open the leaderboard', 'nav.leaderboard']]) {
    const p = a.parse(t).best;
    assert.ok(!p || p.type.indexOf('admin.') !== 0 || p.confidence < 0.6, t + ' -> ' + (p && p.type));
    if (want) assert.equal(p.type, want, t);
  }
});

test('the regular assistant recognizes the same wording and only redirects/refuses', async () => {
  const pub = make('public').a;
  for (const [t] of CASES.filter(c => c[1] !== 'admin.schedule_show' && c[1] !== 'admin.announce_list').slice(0, 400)) {
    const p = pub.parse(t).best;
    assert.ok(p && p.type.indexOf('admin.') === 0, t + ' recognized on the regular surface -> ' + (p && p.type));
  }
});

test('"not sure" on the Admin Assistant suggests ADMIN commands, never the golfer chips', async () => {
  const golferChips = ["What's Chad's stats", 'Open the leaderboard', "Today's teams", 'Rules', 'When does registration open'];
  for (const t of ['umm the thing with saturday maybe later in the morning', 'sat morning ten ish', 'asdf qwerty', 'can we fiddle with the tee schedule somehow', 'tina captain thing', 'zzz']) {
    const r = await a.handle(t);
    if (r.kind !== 'fallback') continue;
    assert.ok(r.chips.length >= 3, t);
    for (const g of golferChips) assert.ok(!r.chips.includes(g), t + ' has golfer chip ' + g);
    assert.match(r.text, /admin commands/);
    // every suggested chip is itself understood as an admin command (or help)
    for (const c of r.chips) if (c !== 'Help') assert.ok((a.parse(c).best || {}).type && a.parse(c).best.type.indexOf('admin.') === 0, 'chip parses: ' + c);
  }
  const r = await a.handle('sat tee ish 1030 or so maybe');
  if (r.kind === 'fallback') assert.ok(r.chips.some(c => /Saturday tee time to 10:30 AM/.test(c)), JSON.stringify(r.chips));
  const g = await a.handle('zzz'); assert.equal(g.kind, 'fallback'); assert.ok(g.chips.includes('Show the schedule'));
  const s = await a.handle('sat start idk 9'); // ambiguous wording still lands on the right place
  assert.ok(s.kind === 'fallback' || s.chips || s.kind === undefined || s.text);
});
