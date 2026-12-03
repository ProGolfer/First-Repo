#!/usr/bin/env node
'use strict';
// Read-only go / no-go check for the L1 cutover window.
// Never writes. Default clock is America/New_York.
//
//   node scripts/l1-preflight.cjs --isolated-backup 2026-12-02T213847-0500
//   node scripts/l1-preflight.cjs --isolated-backup 2026-12-02T213847-0500 --ignore-clock
//
// A live DATABASE_URL mode is intentionally not wired here so this script
// cannot be pointed at production by accident from the box.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const REPO = path.join(__dirname, '..');
const BACKUPS = '/workspace/mgc-private/backups';
const TZ = 'America/New_York';
const EXPECTED = {
  league_players: 13,
  game_history_rows: 8,
  game_history_md5: '5be95cdec6372e486ff284a930de4623',
  league_players_md5: '4c83010dd69ea84bc6835535f6765018',
  history_to_golfer_map_md5: '20089647202d27142a95f646e9f9390c',
  golfer_id_checksum: '24ce09f2839c713f9bb6054b8560d369',
  history_id_checksum: '663ea82c7ca52a774b82b24427fb2bfa'
};

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i === -1) return fallback;
  if (name.startsWith('--') && (process.argv[i + 1] || '').startsWith('--')) return true;
  return process.argv[i + 1] === undefined ? true : process.argv[i + 1];
}

function easternNow(iso) {
  const d = iso ? new Date(iso) : new Date();
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const parts = Object.fromEntries(fmt.formatToParts(d).map(p => [p.type, p.value]));
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: parts.weekday,
    isWeekday: dow >= 1 && dow <= 5,
    isEvening: Number(parts.hour) >= 18
  };
}

async function fingerprint(db) {
  return (await db.query(`
    select
      (select count(*)::int from public.league_players) as league_players,
      (select count(*)::int from public.game_history) as game_history_rows,
      (select count(*)::int from public.game_history where league_player_id is null) as history_rows_unlinked,
      (select md5(coalesce(string_agg(to_jsonb(g)::text, '|' order by g.id), '')) from public.game_history g) as game_history_md5,
      (select md5(coalesce(string_agg(to_jsonb(l)::text, '|' order by l.normalized_name), '')) from public.league_players l) as league_players_md5,
      (select md5(coalesce(string_agg(g.id || ':' || coalesce(g.league_player_id::text, 'null'), '|' order by g.id), '')) from public.game_history g) as history_to_golfer_map_md5,
      (select md5(coalesce(string_agg(id::text, '|' order by id), '')) from public.league_players) as golfer_id_checksum,
      (select md5(coalesce(string_agg(id::text, '|' order by id), '')) from public.game_history) as history_id_checksum,
      (select count(*)::int from public.players) as today_players,
      (select count(*)::int from public.live_team_scores) as live_scores,
      (select count(*)::int from public.game_history where game_date = public.mgc_golf_date()) as history_today,
      (select count(*)::int from public.game_history where game_date = public.mgc_golf_date() - 1) as history_yesterday,
      exists(select 1 from pg_indexes where indexname = 'game_history_one_linked_round') as h1_linked,
      exists(select 1 from pg_indexes where indexname = 'game_history_one_unlinked_round') as h1_unlinked,
      exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'claim_autolink') as claim_autolink,
      exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'admin_finalize_round') as l1_finalize,
      exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'mgc_scheduled_midnight_reset_at') as scheduler_at
  `)).rows[0];
}

async function loadIsolated(stamp) {
  const pg = require(path.join(REPO, 'tests/helpers/pg.cjs'));
  const sim = path.join(BACKUPS, stamp);
  if (!fs.existsSync(path.join(sim, 'data/league_players.json'))) {
    throw new Error(`backup not found: ${sim}`);
  }
  const db = await pg.newDb({ fixture: false });
  await pg.applyMigrations(db);
  const order = [
    'league_players', 'announcements', 'settings', 'registration_settings', 'updates',
    'players', 'teams', 'scores', 'game_history', 'live_team_scores',
    'player_profiles', 'league_owners', 'registration_windows', 'registration_log',
    'notifications', 'notification_reads', 'notification_state', 'push_subscriptions',
    'profile_claim_requests', 'profile_claim_log', 'admin_audit_log', 'daily_captains',
    'golfer_accounts', 'season_awards', 'special_awards'
  ];
  const authIds = new Set();
  for (const table of order) {
    const file = path.join(sim, 'data', `${table}.json`);
    if (!fs.existsSync(file)) continue;
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const r of rows) {
      for (const k of ['auth_user_id', 'acted_by', 'resolved_by', 'created_by_user', 'assigned_by']) {
        if (r[k]) authIds.add(r[k]);
      }
    }
  }
  for (const id of authIds) {
    await db.query('insert into auth.users (id) values ($1) on conflict (id) do nothing', [id]);
  }
  // Migrations may have seeded settings/teams. Clear daily/config rows before loading the backup.
  await db.query('update public.teams set captain_id = null');
  for (const table of [...order].reverse()) {
    try { await db.query(`delete from public.${table}`); } catch (_) {}
  }
  for (const table of order) {
    const file = path.join(sim, 'data', `${table}.json`);
    if (!fs.existsSync(file)) continue;
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const row of rows) {
      const cols = Object.keys(row);
      if (!cols.length) continue;
      try {
        await db.query(
          `insert into public.${table} (${cols.map(c => `"${c}"`).join(',')}) overriding system value values (${cols.map((_, i) => `$${i + 1}`).join(',')})`,
          cols.map(c => row[c])
        );
      } catch (e) {
        // Some leftover/empty tables may be missing from the local schema.
        if (!/does not exist|undefined table/i.test(String(e.message))) throw e;
      }
    }
  }
  return db;
}

async function main() {
  const ignoreClock = process.argv.includes('--ignore-clock');
  const stamp = arg('--isolated-backup');
  const clock = easternNow(arg('--now') === true ? undefined : arg('--now'));
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  if (!stamp || stamp === true) {
    console.error('Usage: node scripts/l1-preflight.cjs --isolated-backup <stamp> [--ignore-clock] [--now ISO]');
    process.exit(2);
  }

  add('weekday (America/New_York)', ignoreClock || clock.isWeekday,
    ignoreClock ? `clock ignored (would be ${clock.weekday} ${clock.date})` : `${clock.weekday} ${clock.date}`);
  add('evening after 6:00 PM ET', ignoreClock || clock.isEvening,
    ignoreClock ? `clock ignored (would be ${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')} ET)` : `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')} ET`);

  const db = await loadIsolated(stamp);
  const fp = await fingerprint(db);
  for (const [k, v] of Object.entries(EXPECTED)) {
    add(`official ${k}`, String(fp[k]) === String(v), `${fp[k]}`);
  }
  const unfinished = Number(fp.today_players) > 0 || Number(fp.live_scores) > 0;
  add('no unfinished round (no today players or live scores)', !unfinished,
    `players=${fp.today_players} live_scores=${fp.live_scores} history_today=${fp.history_today} history_yesterday=${fp.history_yesterday}`);
  add('H1 unique indexes present on this copy', fp.h1_linked && fp.h1_unlinked, `linked=${fp.h1_linked} unlinked=${fp.h1_unlinked}`);
  add('L1 RPCs present on this copy', fp.l1_finalize && fp.scheduler_at, `finalize=${fp.l1_finalize} scheduler_at=${fp.scheduler_at}`);
  add('claim_autolink is not present', !fp.claim_autolink, `claim_autolink=${fp.claim_autolink}`);

  const failed = checks.filter(c => !c.ok);
  const report = {
    zone: TZ,
    clock,
    ignoreClock,
    backup: stamp,
    go: failed.length === 0,
    checks,
    fingerprints: fp
  };
  const out = path.join(BACKUPS, stamp, 'preflight.json');
  try { fs.writeFileSync(out, JSON.stringify(report, null, 2)); } catch (_) {}
  console.log(JSON.stringify({ go: report.go, failed: failed.map(f => f.name), checks, clock }, null, 2));
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch(err => {
  console.error(err);
  process.exit(2);
});
