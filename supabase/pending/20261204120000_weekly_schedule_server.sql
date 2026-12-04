-- PENDING — do not apply to production until Gabe approves.
-- Weekly schedule for registration windows.
--
-- Storage already works without this file: the preview app can read/write
-- settings key=weekly_schedule, JSON in the existing `value` text column.
-- The current production app only reads key=app, so that row is ignored.
--
-- This migration teaches the existing Phase 3 functions to honor the weekly
-- schedule, so the server (not just the phone) opens and closes registration
-- automatically. Default: Saturday 06:00–09:30 America/New_York, other days
-- have no game. A per-date row in registration_windows still wins. A manual
-- override stored in the JSON (override.date + override.mode open|closed)
-- beats the weekly template for that Eastern date.
--
-- Behavior change when applied: today, a date with no registration_windows
-- row is treated as 06:00–09:30 every day. After this, Monday–Friday and
-- Sunday default to no game unless the admin turns that day on.
--
-- Not applied. Isolated tests can opt in by executing this file.

create or replace function public._weekly_schedule()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
           when s.value is not null and length(trim(s.value)) > 0 then s.value::jsonb
           else jsonb_build_object(
             'version', 1,
             'days', jsonb_build_object(
               'mon', jsonb_build_object('enabled', false, 'open', '06:00', 'start', '09:30'),
               'tue', jsonb_build_object('enabled', false, 'open', '06:00', 'start', '09:30'),
               'wed', jsonb_build_object('enabled', false, 'open', '06:00', 'start', '09:30'),
               'thu', jsonb_build_object('enabled', false, 'open', '06:00', 'start', '09:30'),
               'fri', jsonb_build_object('enabled', false, 'open', '06:00', 'start', '09:30'),
               'sat', jsonb_build_object('enabled', true,  'open', '06:00', 'start', '09:30'),
               'sun', jsonb_build_object('enabled', false, 'open', '06:00', 'start', '09:30')
             ),
             'override', 'null'::jsonb
           )
         end
  from (select 1) one
  left join public.settings s on s.key = 'weekly_schedule'
$$;

create or replace function public._registration_window(p_golf_date date)
returns table (
  golf_date date, open_time time, lock_time time, force_closed boolean,
  opens_at timestamptz, locks_at timestamptz, has_game boolean, force_open boolean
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
  enabled boolean;
  o time;
  l time;
  fc boolean := false;
  fo boolean := false;
  ov jsonb;
begin
  -- Per-date row still wins when present.
  if exists (select 1 from public.registration_windows rw where rw.golf_date = p_golf_date) then
    return query
      select rw.golf_date, rw.open_time, rw.lock_time, rw.force_closed,
             (p_golf_date + rw.open_time) at time zone 'America/New_York',
             (p_golf_date + rw.lock_time) at time zone 'America/New_York',
             true, false
      from public.registration_windows rw
      where rw.golf_date = p_golf_date;
    return;
  end if;

  dow := lower(to_char(p_golf_date, 'DY')); -- SUN, MON, ... in a C locale? to_char DY is locale-dependent.
  -- Use ISO dow instead: 1=Monday .. 7=Sunday.
  dow := (array['mon','tue','wed','thu','fri','sat','sun'])[extract(isodow from p_golf_date)::int];
  day := sched -> 'days' -> dow;
  enabled := coalesce((day ->> 'enabled')::boolean, dow = 'sat');
  o := coalesce((day ->> 'open')::time, time '06:00');
  l := coalesce((day ->> 'start')::time, time '09:30');
  ov := sched -> 'override';
  if ov is not null and ov ? 'date' and (ov ->> 'date')::date = p_golf_date then
    if ov ->> 'mode' = 'closed' then fc := true; end if;
    if ov ->> 'mode' = 'open' then fo := true; enabled := true; end if;
  end if;

  return query
    select p_golf_date, o, l, fc,
           (p_golf_date + o) at time zone 'America/New_York',
           (p_golf_date + l) at time zone 'America/New_York',
           enabled, fo;
end;
$$;

create or replace function public._registration_state(p_golf_date date)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
           when w.force_closed then 'closed'
           when w.force_open then 'open'
           when not w.has_game then 'no_game'
           when public._mgc_now() <  w.opens_at then 'not_open'
           when public._mgc_now() >= w.locks_at then 'locked'
           else 'open'
         end
  from public._registration_window(p_golf_date) w
$$;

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
