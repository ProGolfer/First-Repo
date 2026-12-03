-- L1 follow-up (not applied to production until Gabe gives final approval):
--   * DST-correct pg_cron midnight reset at 12:05 AM America/New_York
--   * Official history audit trail for admin edits/deletes
--   * Finalize does not overwrite an existing official row
-- Never drops H1 unique indexes. Never enables claim_autolink.
-- Never UPDATEs or DELETEs official game_history or league_players as part of install.

-- ---------------------------------------------------------------------------
-- Scheduler: run once per Eastern day at 12:05 AM, DST-correct.
-- pg_cron job expressions are UTC, so we schedule both 04:05 UTC (EDT)
-- and 05:05 UTC (EST). The function itself checks America/New_York local
-- time and today's reset log, so the off-season slot is a no-op and a
-- double fire cannot reset twice.
-- ---------------------------------------------------------------------------
create or replace function public.mgc_scheduled_midnight_reset_at(p_now timestamptz)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ts timestamptz := coalesce(p_now, clock_timestamp());
  et timestamp := timezone('America/New_York', ts);
  d date := (et)::date;
  tod time := (et)::time;
  logged public.daily_reset_log;
  result jsonb;
begin
  -- Only the 12:05 AM Eastern slot (20-minute grace for cron jitter).
  if tod < time '00:05' or tod >= time '00:25' then
    return jsonb_build_object(
      'ok', true, 'skipped', true, 'reason', 'not_in_window',
      'golf_date', d, 'et', et
    );
  end if;

  select * into logged from public.daily_reset_log where golf_date = d;
  if found and logged.skipped is false then
    return jsonb_build_object(
      'ok', true, 'skipped', true, 'reason', 'already_reset',
      'golf_date', d, 'et', et, 'reset_at', logged.reset_at
    );
  end if;

  -- Never force. An unfinished round (yesterday's roster or live scores
  -- with no official history) is skipped and left intact.
  result := public._l1_reset_day(d, 'scheduler', false);
  return result || jsonb_build_object('et', et, 'reason', coalesce(result->>'reason', case when (result->>'skipped')::boolean then 'in_progress' else 'reset' end));
end;
$$;

create or replace function public.mgc_scheduled_midnight_reset()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return public.mgc_scheduled_midnight_reset_at(clock_timestamp());
end;
$$;

revoke all on function public.mgc_scheduled_midnight_reset() from public, anon, authenticated;
revoke all on function public.mgc_scheduled_midnight_reset_at(timestamptz) from public, anon, authenticated;

-- Try to install and schedule pg_cron. Harmless no-op on PGlite / environments
-- without the extension. Not applied to production until final approval.
do $$
begin
  create extension if not exists pg_cron;
exception when others then
  raise notice 'pg_cron extension not available here: %', sqlerrm;
end $$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    begin
      perform cron.unschedule(j.jobid) from cron.job j
       where j.jobname in ('mgc-midnight-et-0405utc', 'mgc-midnight-et-0505utc');
    exception when others then
      null;
    end;
    perform cron.schedule('mgc-midnight-et-0405utc', '5 4 * * *', $c$select public.mgc_scheduled_midnight_reset()$c$);
    perform cron.schedule('mgc-midnight-et-0505utc', '5 5 * * *', $c$select public.mgc_scheduled_midnight_reset()$c$);
    begin
      -- Pin the jobs to UTC when the column exists so a database cron.timezone
      -- of America/New_York cannot shift the slots.
      update cron.job set timezone = 'UTC'
       where jobname in ('mgc-midnight-et-0405utc', 'mgc-midnight-et-0505utc');
    exception when others then
      raise notice 'cron.job timezone column not updated: %', sqlerrm;
    end;
  end if;
exception when others then
  raise notice 'pg_cron schedule skipped: %', sqlerrm;
end $$;

-- ---------------------------------------------------------------------------
-- Official history audit trail. Admin-only read. No anon access.
-- ---------------------------------------------------------------------------
create table if not exists public.game_history_audit (
  id            bigint generated always as identity primary key,
  action        text not null check (action in ('update', 'delete', 'delete_date')),
  history_id    bigint,
  game_date     date,
  actor_user_id uuid,
  actor_name    text,
  acted_at      timestamptz not null default now(),
  before_row    jsonb,
  after_row     jsonb,
  patch         jsonb
);
alter table public.game_history_audit enable row level security;
revoke all on public.game_history_audit from public, anon, authenticated;
-- No SELECT/INSERT/UPDATE/DELETE grants to anon or authenticated.
-- Admins read through admin_list_history_audit().

create or replace function public._l1_actor_name(p_uid uuid)
returns text language sql stable set search_path = public, pg_temp as $$
  select lp.name
    from public.golfer_accounts ga
    join public.league_players lp on lp.id = ga.league_player_id
   where ga.auth_user_id = p_uid
   limit 1
$$;

create or replace function public.admin_update_history_row(p_id bigint, p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  allowed text[] := array[
    'player_name','name','game_date','date','season','team_id','team_name',
    'place','finish','position','won','is_winner','result',
    'is_captain','was_captain','captain','captain_win',
    'round_score','stroke_score','points','total_points',
    'front_score','back_score','total_score','team_total',
    'money_won','winnings','payout','front_win','back_win','total_win','birdies',
    'finalized_by','finalized_at','league_player_id','player_id'
  ];
  k text;
  rec public.game_history;
  before_row jsonb;
  uid uuid;
begin
  uid := public._require_admin();
  if p_patch is null or jsonb_typeof(p_patch) is distinct from 'object' then
    raise exception 'invalid_patch' using errcode = 'P0001';
  end if;
  for k in select jsonb_object_keys(p_patch)
  loop
    if not (k = any(allowed)) then
      raise exception 'invalid_history_field' using errcode = 'P0001';
    end if;
  end loop;
  select to_jsonb(g) into before_row from public.game_history g where id = p_id;
  if before_row is null then raise exception 'not_found' using errcode = 'P0001'; end if;
  update public.game_history set
    player_name = coalesce(p_patch->>'player_name', player_name),
    name = coalesce(p_patch->>'name', name),
    game_date = coalesce((p_patch->>'game_date')::date, game_date),
    date = coalesce((p_patch->>'date')::date, date),
    season = coalesce(p_patch->>'season', season),
    team_id = coalesce((p_patch->>'team_id')::bigint, team_id),
    team_name = coalesce(p_patch->>'team_name', team_name),
    place = coalesce((p_patch->>'place')::int, place),
    finish = coalesce((p_patch->>'finish')::int, finish),
    position = coalesce((p_patch->>'position')::int, position),
    won = coalesce((p_patch->>'won')::boolean, won),
    is_winner = coalesce((p_patch->>'is_winner')::boolean, is_winner),
    result = coalesce(p_patch->>'result', result),
    is_captain = coalesce((p_patch->>'is_captain')::boolean, is_captain),
    was_captain = coalesce((p_patch->>'was_captain')::boolean, was_captain),
    captain = coalesce((p_patch->>'captain')::boolean, captain),
    captain_win = coalesce((p_patch->>'captain_win')::int, captain_win),
    round_score = coalesce((p_patch->>'round_score')::numeric, round_score),
    stroke_score = coalesce((p_patch->>'stroke_score')::numeric, stroke_score),
    points = coalesce((p_patch->>'points')::numeric, points),
    total_points = coalesce((p_patch->>'total_points')::numeric, total_points),
    front_score = coalesce((p_patch->>'front_score')::numeric, front_score),
    back_score = coalesce((p_patch->>'back_score')::numeric, back_score),
    total_score = coalesce((p_patch->>'total_score')::numeric, total_score),
    team_total = coalesce((p_patch->>'team_total')::numeric, team_total),
    money_won = coalesce((p_patch->>'money_won')::numeric, money_won),
    winnings = coalesce((p_patch->>'winnings')::numeric, winnings),
    payout = coalesce((p_patch->>'payout')::numeric, payout),
    front_win = coalesce((p_patch->>'front_win')::int, front_win),
    back_win = coalesce((p_patch->>'back_win')::int, back_win),
    total_win = coalesce((p_patch->>'total_win')::int, total_win),
    birdies = coalesce((p_patch->>'birdies')::int, birdies),
    finalized_by = coalesce(p_patch->>'finalized_by', finalized_by),
    finalized_at = coalesce((p_patch->>'finalized_at')::timestamptz, finalized_at),
    league_player_id = coalesce(nullif(p_patch->>'league_player_id','')::uuid, league_player_id),
    player_id = coalesce(nullif(p_patch->>'player_id','')::uuid, player_id)
  where id = p_id
  returning * into rec;
  insert into public.game_history_audit (action, history_id, game_date, actor_user_id, actor_name, before_row, after_row, patch)
  values (
    'update', rec.id, rec.game_date, uid, public._l1_actor_name(uid),
    before_row, to_jsonb(rec), p_patch
  );
  return to_jsonb(rec);
end;
$$;

create or replace function public.admin_delete_history_row(p_id bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare rec public.game_history; uid uuid;
begin
  uid := public._require_admin();
  select * into rec from public.game_history where id = p_id;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  delete from public.game_history where id = p_id;
  insert into public.game_history_audit (action, history_id, game_date, actor_user_id, actor_name, before_row, after_row, patch)
  values ('delete', rec.id, rec.game_date, uid, public._l1_actor_name(uid), to_jsonb(rec), null, null);
  return jsonb_build_object('ok', true, 'id', p_id);
end;
$$;

create or replace function public.admin_delete_history_date(p_game_date date)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare n int; uid uuid;
begin
  uid := public._require_admin();
  insert into public.game_history_audit (action, history_id, game_date, actor_user_id, actor_name, before_row, after_row, patch)
  select 'delete_date', g.id, g.game_date, uid, public._l1_actor_name(uid), to_jsonb(g), null, null
    from public.game_history g
   where g.game_date = p_game_date;
  delete from public.game_history where game_date = p_game_date;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'game_date', p_game_date, 'deleted', n);
end;
$$;

create or replace function public.admin_list_history_audit(p_limit integer default 100)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare lim int := greatest(1, least(coalesce(p_limit, 100), 500));
begin
  perform public._require_admin();
  return coalesce((
    select jsonb_agg(to_jsonb(a) order by a.acted_at desc, a.id desc)
      from (select * from public.game_history_audit order by acted_at desc, id desc limit lim) a
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.admin_update_history_row(bigint, jsonb) from public, anon;
revoke all on function public.admin_delete_history_row(bigint) from public, anon;
revoke all on function public.admin_delete_history_date(date) from public, anon;
revoke all on function public.admin_list_history_audit(integer) from public, anon;
grant execute on function public.admin_update_history_row(bigint, jsonb) to authenticated;
grant execute on function public.admin_delete_history_row(bigint) to authenticated;
grant execute on function public.admin_delete_history_date(date) to authenticated;
grant execute on function public.admin_list_history_audit(integer) to authenticated;

-- ---------------------------------------------------------------------------
-- Duplicate finalization: never overwrite an existing official history row.
-- A second finalize for the same golfer+date is counted as unchanged.
-- Typo fixes go through admin_update_history_row (audited).
-- ---------------------------------------------------------------------------
create or replace function public.admin_finalize_round(p_game_date date, p_rows jsonb, p_finalized_by text default 'Admin')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public._require_admin();
  rec jsonb;
  lp uuid;
  d date := p_game_date;
  existing_id bigint;
  added int := 0;
  updated int := 0;
  unchanged int := 0;
begin
  if p_rows is null or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'invalid_rows' using errcode = 'P0001';
  end if;
  if d is null then d := public.mgc_golf_date(); end if;

  for rec in select * from jsonb_array_elements(p_rows)
  loop
    lp := nullif(rec->>'league_player_id', '')::uuid;
    existing_id := null;
    if lp is not null then
      select g.id into existing_id from public.game_history g
       where g.league_player_id = lp and g.game_date = d
       order by g.id limit 1;
    else
      select g.id into existing_id from public.game_history g
       where g.league_player_id is null and g.game_date = d
         and public.norm_golfer_name(coalesce(g.player_name, g.name, '')) = public.norm_golfer_name(coalesce(rec->>'player_name', rec->>'name', ''))
       order by g.id limit 1;
    end if;

    if existing_id is not null then
      unchanged := unchanged + 1;
    else
      insert into public.game_history (
        league_player_id, player_id, player_name, name, game_date, date, season,
        team_id, team_name, place, finish, position, won, is_winner, result,
        is_captain, was_captain, captain, captain_win,
        round_score, stroke_score, points, total_points,
        front_score, back_score, total_score, team_total,
        money_won, winnings, payout, front_win, back_win, total_win, birdies,
        finalized_by, finalized_at
      ) values (
        lp,
        nullif(rec->>'player_id','')::uuid,
        coalesce(rec->>'player_name', rec->>'name', ''),
        rec->>'name',
        d, d,
        coalesce(rec->>'season', substr(d::text, 1, 4)),
        (rec->>'team_id')::bigint,
        rec->>'team_name',
        (rec->>'place')::int, (rec->>'finish')::int, (rec->>'position')::int,
        coalesce((rec->>'won')::boolean, false),
        coalesce((rec->>'is_winner')::boolean, false),
        rec->>'result',
        coalesce((rec->>'is_captain')::boolean, false),
        coalesce((rec->>'was_captain')::boolean, false),
        coalesce((rec->>'captain')::boolean, false),
        coalesce((rec->>'captain_win')::int, 0),
        (rec->>'round_score')::numeric, (rec->>'stroke_score')::numeric,
        (rec->>'points')::numeric, (rec->>'total_points')::numeric,
        (rec->>'front_score')::numeric, (rec->>'back_score')::numeric,
        (rec->>'total_score')::numeric, (rec->>'team_total')::numeric,
        coalesce((rec->>'money_won')::numeric, 0),
        coalesce((rec->>'winnings')::numeric, 0),
        coalesce((rec->>'payout')::numeric, 0),
        coalesce((rec->>'front_win')::int, 0),
        coalesce((rec->>'back_win')::int, 0),
        coalesce((rec->>'total_win')::int, 0),
        coalesce((rec->>'birdies')::int, 0),
        coalesce(p_finalized_by, 'Admin'),
        now()
      );
      added := added + 1;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'game_date', d, 'added', added, 'updated', updated, 'unchanged', unchanged);
end;
$$;

revoke all on function public.admin_finalize_round(date, jsonb, text) from public, anon;
grant execute on function public.admin_finalize_round(date, jsonb, text) to authenticated;
