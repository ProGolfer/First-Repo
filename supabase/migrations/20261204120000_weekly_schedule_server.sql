-- Weekly schedule for registration windows.
-- Apply on production only after Gabe approves go-live. Undo file:
-- supabase/pending/UNDO_weekly_schedule_server.sql
--
-- Storage: settings key=weekly_schedule, JSON in the existing `value` text column.
-- The current production app only reads key=app, so this new row is ignored until
-- the new app is published. A per-date row in registration_windows still wins.
-- A JSON override (override.date + override.mode open|closed) beats the weekly
-- template for that Eastern date.
--
-- Default seed (see the all_week switch in _weekly_schedule below):
--   all_week = true  → every day 06:00–09:30, matching today's live server window
--   all_week = false → Saturday only 06:00–09:30 (the earlier default)
--
-- The return type of _registration_window(date) is unchanged so this can be
-- applied with CREATE OR REPLACE (no DROP, no CASCADE).
-- This file does not change settings RLS and does not include L1 security work.

create or replace function public._weekly_schedule()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with seed as (
    -- SEED SWITCH: true = all 7 days 06:00–09:30 (recommended).
    -- Set to false for the earlier Saturday-only default.
    select true as all_week
  )
  select case
           when s.value is not null and length(trim(s.value)) > 0 then s.value::jsonb
           else jsonb_build_object(
             'version', 1,
             'days', jsonb_build_object(
               'mon', jsonb_build_object('enabled', seed.all_week, 'open', '06:00', 'start', '09:30'),
               'tue', jsonb_build_object('enabled', seed.all_week, 'open', '06:00', 'start', '09:30'),
               'wed', jsonb_build_object('enabled', seed.all_week, 'open', '06:00', 'start', '09:30'),
               'thu', jsonb_build_object('enabled', seed.all_week, 'open', '06:00', 'start', '09:30'),
               'fri', jsonb_build_object('enabled', seed.all_week, 'open', '06:00', 'start', '09:30'),
               'sat', jsonb_build_object('enabled', true,          'open', '06:00', 'start', '09:30'),
               'sun', jsonb_build_object('enabled', seed.all_week, 'open', '06:00', 'start', '09:30')
             ),
             'override', null
           )
         end
  from seed
  left join public.settings s on s.key = 'weekly_schedule'
$$;

-- Same return type as Phase 3. Times come from a per-date row when present,
-- otherwise from the weekly template (default 06:00–09:30, all 7 days unless the seed switch is flipped).
create or replace function public._registration_window(p_golf_date date)
returns table (
  golf_date date, open_time time, lock_time time, force_closed boolean,
  opens_at timestamptz, locks_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  sched jsonb := public._weekly_schedule();
  dow text;
  day jsonb;
  o time;
  l time;
  fc boolean := false;
  ov jsonb;
begin
  if exists (select 1 from public.registration_windows rw where rw.golf_date = p_golf_date) then
    return query
      select rw.golf_date, rw.open_time, rw.lock_time, rw.force_closed,
             (p_golf_date + rw.open_time) at time zone 'America/New_York',
             (p_golf_date + rw.lock_time) at time zone 'America/New_York'
      from public.registration_windows rw
      where rw.golf_date = p_golf_date;
    return;
  end if;

  dow := (array['mon','tue','wed','thu','fri','sat','sun'])[extract(isodow from p_golf_date)::int];
  day := sched -> 'days' -> dow;
  o := coalesce(nullif(day ->> 'open', '')::time, time '06:00');
  l := coalesce(nullif(day ->> 'start', '')::time, time '09:30');
  ov := sched -> 'override';
  if ov is not null and jsonb_typeof(ov) = 'object' and (ov ->> 'date') = p_golf_date::text then
    if ov ->> 'mode' = 'closed' then fc := true; end if;
  end if;

  return query
    select p_golf_date, o, l, fc,
           (p_golf_date + o) at time zone 'America/New_York',
           (p_golf_date + l) at time zone 'America/New_York';
end;
$$;

create or replace function public._registration_state(p_golf_date date)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  w record;
  sched jsonb;
  dow text;
  day jsonb;
  enabled boolean;
  ov jsonb;
  force_open boolean := false;
  has_row boolean;
begin
  select * into w from public._registration_window(p_golf_date);
  select exists (select 1 from public.registration_windows rw where rw.golf_date = p_golf_date) into has_row;

  sched := public._weekly_schedule();
  dow := (array['mon','tue','wed','thu','fri','sat','sun'])[extract(isodow from p_golf_date)::int];
  day := sched -> 'days' -> dow;
  enabled := coalesce((day ->> 'enabled')::boolean, dow = 'sat');
  ov := sched -> 'override';
  if ov is not null and jsonb_typeof(ov) = 'object' and (ov ->> 'date') = p_golf_date::text then
    if ov ->> 'mode' = 'open' then force_open := true; end if;
  end if;

  -- A per-date registration_windows row still wins (Phase 3 admin window).
  if has_row then
    return case
             when w.force_closed then 'closed'
             when public._mgc_now() <  w.opens_at then 'not_open'
             when public._mgc_now() >= w.locks_at then 'locked'
             else 'open'
           end;
  end if;

  if w.force_closed then return 'closed'; end if;
  if force_open then return 'open'; end if;
  if not enabled then return 'no_game'; end if;
  if public._mgc_now() <  w.opens_at then return 'not_open'; end if;
  if public._mgc_now() >= w.locks_at then return 'locked'; end if;
  return 'open';
end;
$$;

-- Same body as Phase 3, plus a no_game rejection so a disabled weekday cannot sneak in.
create or replace function public.register_for_today()
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := public._require_signed_in();
  lp  uuid := public.current_golfer_id();
  d   date := public.mgc_golf_date();
  st  text;
  lp_row record;
  row_id uuid;
  p record;
begin
  if lp is null then raise exception 'no_profile' using errcode = 'P0001'; end if;
  select name, active into lp_row from public.league_players where id = lp;
  if not lp_row.active then raise exception 'profile_inactive' using errcode = 'P0001'; end if;

  st := public._registration_state(d);
  if st = 'not_open' then raise exception 'registration_not_open' using errcode = 'P0001'; end if;
  if st = 'locked'   then raise exception 'registration_locked'   using errcode = 'P0001'; end if;
  if st = 'closed'   then raise exception 'registration_closed'   using errcode = 'P0001'; end if;
  if st = 'no_game'  then raise exception 'registration_no_game'  using errcode = 'P0001'; end if;

  perform pg_advisory_xact_lock(hashtext('mgc_register:' || lp::text));

  row_id := public._todays_player_row(lp, uid);
  if row_id is not null then
    update public.players
       set league_player_id = coalesce(league_player_id, lp),
           auth_user_id     = coalesce(auth_user_id, uid)
     where id = row_id and (league_player_id is null or auth_user_id is null);
    select status into p from public.players where id = row_id;
    return jsonb_build_object('result', 'already_registered', 'status', p.status, 'name', lp_row.name);
  end if;

  insert into public.players (name, league_player_id, auth_user_id, status, team, is_captain, course, registered_at)
  values (lp_row.name, lp, uid, 'approved', null, false, 'Cliffside Golf Club', public._mgc_now());

  insert into public.registration_log (golf_date, league_player_id, action, acted_by)
  values (d, lp, 'register', uid);

  return jsonb_build_object('result', 'registered', 'status', 'approved', 'name', lp_row.name);
end;
$$;

-- Admin-only save of the weekly schedule. Does not change the open settings RLS
-- policy (security development is paused). Call this RPC instead of upserting
-- the settings row from the browser.
create or replace function public.save_weekly_schedule(p_schedule jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  perform public._require_signed_in();
  if not public.is_golfer_admin() then
    raise exception 'not_admin' using errcode = '42501';
  end if;
  if p_schedule is null or jsonb_typeof(p_schedule) <> 'object' then
    raise exception 'invalid_schedule' using errcode = 'P0001';
  end if;
  insert into public.settings (key, value, updated_at)
  values ('weekly_schedule', p_schedule::text, now())
  on conflict (key) do update
    set value = excluded.value, updated_at = now();
  return jsonb_build_object('saved', 'remote', 'key', 'weekly_schedule');
end;
$$;

revoke all on function public.save_weekly_schedule(jsonb) from public, anon, authenticated;
grant execute on function public.save_weekly_schedule(jsonb) to authenticated;
