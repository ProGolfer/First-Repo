-- UNDO for 20261204120000_weekly_schedule_server.sql
-- Restores Phase 3 registration windows (06:00–09:30 every day when no
-- registration_windows row exists). Does not touch scores, teams, payouts,
-- history, or L1 work. Run only if rolling back the scheduler go-live.
--
-- After this, also restore the previous Netlify production deploy
-- 6a99c5e6e6efbc000855492b (main / ab67cba) as described in
-- /workspace/mgc-audit/scheduler-go-live.md.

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

drop function if exists public.save_weekly_schedule(jsonb);
drop function if exists public._weekly_schedule();

-- Optional: remove the saved weekly_schedule settings row. Leave this
-- commented if you may re-apply the migration and want the admin's times kept.
-- delete from public.settings where key = 'weekly_schedule';

revoke all on function
  public._registration_window(date), public._registration_state(date), public.register_for_today()
  from public, anon, authenticated;
grant execute on function public.register_for_today() to authenticated;
