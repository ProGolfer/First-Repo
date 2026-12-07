-- Phase 3 — "Register to Play Today" with an admin-set lock time.
--
-- ADDITIVE ONLY. Adds 2 new tables and new functions. It does not change, move or delete any existing
-- row in players, teams, scores, live_team_scores, settings, league_players, golfer_accounts or game_history,
-- and it does not touch the scorecard, Best 3 Front/Back/Total, payouts or leaderboards.
-- Requires the Phase 2 files (current_golfer_id, is_golfer_admin, _require_signed_in, norm_golfer_name).
--
-- How it fits the existing app:
--   * players stays the daily roster. register_for_today() adds the signed-in golfer to it like the existing
--     form does, but already APPROVED (Gabe, 2026-11-27: signed-in golfers are trusted), still with no team, so
--     teams, captains and scoring are unchanged. Golfers who use the old name form still arrive as 'pending'.
--   * The registration window is stored per golf date (America/New_York). No row for a date = 6:00-9:30 AM.
--   * The server decides open / locked from its own clock; a phone's clock or time zone cannot change it.
--   * When an admin changes today's window, the same times are copied into settings (key 'app') so every
--     existing screen keeps showing the right open / cutoff time.

-- 1) Registration window per golf date ---------------------------------------------------------------------
create table if not exists public.registration_windows (
  golf_date    date primary key,
  open_time    time not null default '06:00',
  lock_time    time not null default '09:30',
  force_closed boolean not null default false,
  updated_by   uuid references public.league_players(id) on delete set null,
  updated_at   timestamptz not null default now(),
  constraint registration_windows_open_before_lock check (open_time < lock_time)
);
alter table public.registration_windows enable row level security;   -- no policies: only the functions below touch it
revoke all on public.registration_windows from public, anon, authenticated;

-- 2) Audit trail: who registered / unregistered / changed the window, per golf date ----------------------------
-- Lives outside players, so the nightly roster reset never erases it.
create table if not exists public.registration_log (
  id               bigint generated always as identity primary key,
  golf_date        date not null,
  league_player_id uuid references public.league_players(id) on delete set null,
  action           text not null check (action in ('register', 'unregister', 'window')),
  acted_by         uuid,
  detail           text,
  created_at       timestamptz not null default now()
);
create index if not exists registration_log_date_idx on public.registration_log (golf_date);
alter table public.registration_log enable row level security;       -- no policies: only the functions below touch it
revoke all on public.registration_log from public, anon, authenticated;

-- 3) Clock + golf date (server side) ---------------------------------------------------------------------
-- One place for "now", so tests can pin the clock by replacing this function in a throwaway database.
create or replace function public._mgc_now()
returns timestamptz language sql stable
as $$ select now() $$;

create or replace function public.mgc_golf_date()
returns date language sql stable
set search_path = public, pg_temp
as $$ select (public._mgc_now() at time zone 'America/New_York')::date $$;

-- Effective window for a date (defaults when the admin has not changed it).
create or replace function public._registration_window(p_golf_date date)
returns table (golf_date date, open_time time, lock_time time, force_closed boolean, opens_at timestamptz, locks_at timestamptz)
language sql stable security definer set search_path = public, pg_temp
as $$
  with w as (
    select p_golf_date as d,
           coalesce(rw.open_time, time '06:00') as o,
           coalesce(rw.lock_time, time '09:30') as l,
           coalesce(rw.force_closed, false)     as fc
    from (select 1) one left join public.registration_windows rw on rw.golf_date = p_golf_date
  )
  select d, o, l, fc, (d + o) at time zone 'America/New_York', (d + l) at time zone 'America/New_York' from w
$$;

-- 'not_open' (before open time) | 'open' | 'locked' (after lock time) | 'closed' (admin closed it early)
create or replace function public._registration_state(p_golf_date date)
returns text language sql stable security definer set search_path = public, pg_temp
as $$
  select case
           when w.force_closed then 'closed'
           when public._mgc_now() <  w.opens_at then 'not_open'
           when public._mgc_now() >= w.locks_at then 'locked'
           else 'open'
         end
  from public._registration_window(p_golf_date) w
$$;

-- Today's roster row for a golfer (players has no date column; registered_at decides the golf date).
-- Matches by permanent id, by sign-in, or by name on an unlinked row typed into the old form.
create or replace function public._todays_player_row(p_league_player_id uuid, p_auth_user_id uuid)
returns uuid language sql stable security definer set search_path = public, pg_temp
as $$
  select p.id
  from public.players p
  left join public.league_players lp on lp.id = p_league_player_id
  where (p.registered_at at time zone 'America/New_York')::date = public.mgc_golf_date()
    and (p.league_player_id = p_league_player_id
         or p.auth_user_id = p_auth_user_id
         or (p.league_player_id is null and public.norm_golfer_name(p.name) = public.norm_golfer_name(lp.name)))
  order by (p.league_player_id = p_league_player_id) desc nulls last, p.registered_at
  limit 1
$$;

-- 4) What the signed-in golfer sees ------------------------------------------------------------------------
create or replace function public.registration_status()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := public._require_signed_in();
  lp  uuid := public.current_golfer_id();
  d   date := public.mgc_golf_date();
  w   record;
  st  text;
  row_id uuid;
  p_status text; p_on_team boolean := false;
begin
  select * into w from public._registration_window(d);
  st := public._registration_state(d);
  if lp is not null then
    row_id := public._todays_player_row(lp, uid);
    if row_id is not null then
      select status, (team is not null or is_captain) into p_status, p_on_team from public.players where id = row_id;
    end if;
  end if;
  return jsonb_build_object(
    'golf_date', d,
    'open_time', to_char(w.open_time, 'HH24:MI'),
    'lock_time', to_char(w.lock_time, 'HH24:MI'),
    'force_closed', w.force_closed,
    'state', st,
    'opens_at', w.opens_at,
    'locks_at', w.locks_at,
    'server_now', public._mgc_now(),
    'linked', lp is not null,
    'is_admin', public.is_golfer_admin(),
    'registered', row_id is not null,
    'status', p_status,
    'on_team', coalesce(p_on_team, false),
    'can_unregister', row_id is not null and st in ('open', 'not_open') and not coalesce(p_on_team, false)
  );
end;
$$;

-- 5) Register / unregister (signed-in golfers with a linked profile) ------------------------------------------
create or replace function public.register_for_today()
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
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

  -- one at a time per golfer, so a double tap cannot create two rows
  perform pg_advisory_xact_lock(hashtext('mgc_register:' || lp::text));

  row_id := public._todays_player_row(lp, uid);
  if row_id is not null then
    -- already on today's list (maybe typed into the old form): just make sure it points at this golfer.
    -- Its status is left exactly as it is (an old-form 'pending' row still waits for the admin).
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

create or replace function public.unregister_for_today()
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := public._require_signed_in();
  lp  uuid := public.current_golfer_id();
  d   date := public.mgc_golf_date();
  st  text;
  row_id uuid;
  p record;
begin
  if lp is null then raise exception 'no_profile' using errcode = 'P0001'; end if;
  st := public._registration_state(d);
  if st in ('locked', 'closed') then raise exception 'registration_locked' using errcode = 'P0001'; end if;

  perform pg_advisory_xact_lock(hashtext('mgc_register:' || lp::text));
  row_id := public._todays_player_row(lp, uid);
  if row_id is null then raise exception 'not_registered' using errcode = 'P0001'; end if;

  select team, is_captain into p from public.players where id = row_id;
  -- once on a team (or captain) the admin handles changes, so teams and scorecards are never left half-built
  if p.team is not null or p.is_captain then raise exception 'on_team_ask_admin' using errcode = 'P0001'; end if;

  delete from public.players where id = row_id;
  insert into public.registration_log (golf_date, league_player_id, action, acted_by)
  values (d, lp, 'unregister', uid);
  return jsonb_build_object('result', 'unregistered');
end;
$$;

-- 6) Admin: change the open / lock time, or close / reopen early --------------------------------------------
-- Any argument left null keeps its current value. Only today or a future golf date.
create or replace function public.admin_set_registration_window(
  p_lock_time time default null, p_open_time time default null, p_force_closed boolean default null, p_golf_date date default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := public._require_signed_in();
  me  uuid := public.current_golfer_id();
  today date := public.mgc_golf_date();
  d   date := coalesce(p_golf_date, public.mgc_golf_date());
  w   record;
  new_open time; new_lock time; new_closed boolean;
begin
  if not public.is_golfer_admin() then raise exception 'not_admin' using errcode = '42501'; end if;
  if d < today then raise exception 'past_date' using errcode = 'P0001'; end if;
  select * into w from public._registration_window(d);
  new_open   := coalesce(p_open_time, w.open_time);
  new_lock   := coalesce(p_lock_time, w.lock_time);
  new_closed := coalesce(p_force_closed, w.force_closed);
  if new_open >= new_lock then raise exception 'invalid_window' using errcode = 'P0001'; end if;

  insert into public.registration_windows (golf_date, open_time, lock_time, force_closed, updated_by, updated_at)
  values (d, new_open, new_lock, new_closed, me, now())
  on conflict (golf_date) do update
     set open_time = excluded.open_time, lock_time = excluded.lock_time, force_closed = excluded.force_closed,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at;

  -- keep the existing screens in step for today (display only; the server decides)
  if d = today then
    update public.settings
       set open_time = to_char(new_open, 'HH24:MI'), cutoff_time = to_char(new_lock, 'HH24:MI'),
           registration_closed = new_closed, updated_at = now()
     where key = 'app';
  end if;

  insert into public.registration_log (golf_date, league_player_id, action, acted_by, detail)
  values (d, me, 'window', uid,
          'open ' || to_char(new_open, 'HH24:MI') || ', lock ' || to_char(new_lock, 'HH24:MI') || case when new_closed then ', closed' else '' end);

  return jsonb_build_object('golf_date', d, 'open_time', to_char(new_open, 'HH24:MI'), 'lock_time', to_char(new_lock, 'HH24:MI'),
                            'force_closed', new_closed, 'state', public._registration_state(d));
end;
$$;

-- 7) Lock the doors: signed-in only; internal helpers not callable from the browser --------------------------
revoke execute on function
  public._mgc_now(), public.mgc_golf_date(), public._registration_window(date), public._registration_state(date),
  public._todays_player_row(uuid, uuid), public.registration_status(), public.register_for_today(),
  public.unregister_for_today(), public.admin_set_registration_window(time, time, boolean, date)
  from public, anon, authenticated;
grant execute on function
  public.registration_status(), public.register_for_today(), public.unregister_for_today(),
  public.admin_set_registration_window(time, time, boolean, date)
  to authenticated;
