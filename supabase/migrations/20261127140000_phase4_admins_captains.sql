-- Phase 4 — admins can make / remove other admins, and pick today's captain for each team.
--
-- ADDITIVE ONLY. New tables, new functions, new safety triggers. No existing row in players, teams, scores,
-- live_team_scores, settings, league_players, golfer_accounts or game_history is edited by this file
-- (league_owners is filled with whoever is admin today; that only READS golfer_accounts).
-- Scorecard, Best 3 Front/Back/Total, payouts and leaderboards are not touched.
-- Requires Phase 2 (golfer_accounts, is_golfer_admin, current_golfer_id) and Phase 3 (mgc_golf_date, _todays_player_row).
--
-- How it fits the existing app:
--   * Admin = golfer_accounts.is_admin (Phase 2). Only a golfer who has signed in can be made admin.
--   * Captains keep living where the app already keeps them: players.is_captain + players.team + teams.captain_id.
--     admin_assign_captain() does on the server exactly what the admin "assign captain" screen does today.
--   * A trigger on teams.captain_id copies every captain change (from this function OR the existing screens)
--     into daily_captains (one row per golf date + team, kept forever) and the audit log. Phase 5 will use
--     daily_captains to know who today's captain is; nothing reads it for scoring yet.

-- 1) League owners: can never lose admin, be unlinked, or be removed ----------------------------------------
create table if not exists public.league_owners (
  league_player_id uuid primary key references public.league_players(id) on delete restrict,
  added_at         timestamptz not null default now()
);
alter table public.league_owners enable row level security;      -- no policies: functions/triggers only
revoke all on public.league_owners from public, anon, authenticated;
-- Today the only admin is Gabe, so he becomes the owner. (Reads golfer_accounts; changes nothing there.)
insert into public.league_owners (league_player_id)
  select league_player_id from public.golfer_accounts where is_admin
  on conflict do nothing;

-- 2) Captain of each team, per golf date (survives the nightly roster clear) ---------------------------------
create table if not exists public.daily_captains (
  golf_date        date    not null,
  team_id          integer not null,
  team_number      integer,
  player_row_id    uuid    not null,        -- that day's players.id (no FK: the roster is cleared nightly)
  league_player_id uuid    references public.league_players(id) on delete set null,   -- permanent golfer, if linked
  captain_name     text    not null,
  assigned_by      uuid,                     -- auth user id; null = set from the existing (not signed in) admin screens
  assigned_at      timestamptz not null default now(),
  primary key (golf_date, team_id),
  unique (golf_date, player_row_id)
);
alter table public.daily_captains enable row level security;     -- no policies: functions/triggers only
revoke all on public.daily_captains from public, anon, authenticated;

-- 3) Audit log of admin and captain changes -------------------------------------------------------------------
create table if not exists public.admin_audit_log (
  id               bigint generated always as identity primary key,
  action           text not null check (action in ('admin_grant', 'admin_revoke', 'captain_assign', 'captain_remove')),
  golf_date        date,
  team_id          integer,
  league_player_id uuid references public.league_players(id) on delete set null,
  player_row_id    uuid,
  subject_name     text,
  acted_by         uuid,                     -- auth user id; null = existing screens, not signed in
  detail           text,
  created_at       timestamptz not null default now()
);
create index if not exists admin_audit_log_date_idx on public.admin_audit_log (golf_date);
alter table public.admin_audit_log enable row level security;    -- no policies: functions/triggers only
revoke all on public.admin_audit_log from public, anon, authenticated;

-- 4) Safety net on golfer_accounts: owner and last admin are protected, whatever path tries ------------------
create or replace function public.golfer_accounts_protect_admins()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.league_owners where league_player_id = old.league_player_id) then
      raise exception 'owner_protected';
    end if;
    if old.is_admin and not exists (select 1 from public.golfer_accounts where is_admin and league_player_id <> old.league_player_id) then
      raise exception 'last_admin';
    end if;
    return old;
  end if;
  -- UPDATE
  if old.is_admin and not new.is_admin then
    if exists (select 1 from public.league_owners where league_player_id = old.league_player_id) then
      raise exception 'owner_protected';
    end if;
    if not exists (select 1 from public.golfer_accounts where is_admin and league_player_id <> old.league_player_id) then
      raise exception 'last_admin';
    end if;
  end if;
  if new.league_player_id <> old.league_player_id or new.auth_user_id <> old.auth_user_id then
    if exists (select 1 from public.league_owners where league_player_id = old.league_player_id) then
      raise exception 'owner_protected';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists golfer_accounts_protect_admins_trg on public.golfer_accounts;
create trigger golfer_accounts_protect_admins_trg
  before update or delete on public.golfer_accounts
  for each row execute function public.golfer_accounts_protect_admins();

-- 5) Record every captain change (from any screen) into daily_captains + the audit log ---------------------------
-- Never blocks the app: if recording fails, the captain change itself still goes through.
create or replace function public.teams_record_captain()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  d date := public.mgc_golf_date();
  p record;
begin
  begin
    if new.captain_id is not distinct from old.captain_id then return new; end if;

    if old.captain_id is not null then
      delete from public.daily_captains where golf_date = d and team_id = new.id and player_row_id = old.captain_id;
      -- only log a real removal (not the nightly roster clear, where the old row is already gone)
      if found then
        insert into public.admin_audit_log (action, golf_date, team_id, player_row_id, subject_name, acted_by)
        select 'captain_remove', d, new.id, old.captain_id, pl.name, auth.uid() from public.players pl where pl.id = old.captain_id
        union all select 'captain_remove', d, new.id, old.captain_id, null, auth.uid()
          where not exists (select 1 from public.players where id = old.captain_id);
      end if;
    end if;

    if new.captain_id is not null then
      select id, name, league_player_id into p from public.players where id = new.captain_id;
      if found then
        -- the same golfer cannot captain two teams on one day
        delete from public.daily_captains where golf_date = d and player_row_id = p.id and team_id <> new.id;
        insert into public.daily_captains (golf_date, team_id, team_number, player_row_id, league_player_id, captain_name, assigned_by, assigned_at)
        values (d, new.id, new.team_number, p.id, p.league_player_id, p.name, auth.uid(), now())
        on conflict (golf_date, team_id) do update
          set team_number = excluded.team_number, player_row_id = excluded.player_row_id,
              league_player_id = excluded.league_player_id, captain_name = excluded.captain_name,
              assigned_by = excluded.assigned_by, assigned_at = excluded.assigned_at;
        insert into public.admin_audit_log (action, golf_date, team_id, league_player_id, player_row_id, subject_name, acted_by)
        values ('captain_assign', d, new.id, p.league_player_id, p.id, p.name, auth.uid());
      end if;
    end if;
  exception when others then
    raise warning 'captain record skipped: %', sqlerrm;
  end;
  return new;
end;
$$;
drop trigger if exists teams_record_captain_trg on public.teams;
create trigger teams_record_captain_trg
  after update of captain_id on public.teams
  for each row execute function public.teams_record_captain();

-- 6) Admin: make / remove admin -----------------------------------------------------------------------------
create or replace function public.admin_set_admin(p_league_player_id uuid, p_make_admin boolean)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := public._require_signed_in();
  me  uuid := public.current_golfer_id();
  acct record;
  nm text;
begin
  if not public.is_golfer_admin() then raise exception 'not_admin' using errcode = '42501'; end if;
  select ga.*, lp.name as lp_name, lp.active as lp_active into acct
    from public.golfer_accounts ga join public.league_players lp on lp.id = ga.league_player_id
   where ga.league_player_id = p_league_player_id for update of ga;
  if not found then raise exception 'not_linked' using errcode = 'P0001'; end if;   -- must have signed in first
  nm := acct.lp_name;

  if p_make_admin then
    if not acct.lp_active then raise exception 'profile_inactive' using errcode = 'P0001'; end if;
    if acct.is_admin then return jsonb_build_object('result', 'unchanged', 'name', nm, 'is_admin', true); end if;
    update public.golfer_accounts set is_admin = true, admin_granted_by = me, admin_granted_at = now()
     where league_player_id = p_league_player_id;
    insert into public.admin_audit_log (action, league_player_id, subject_name, acted_by) values ('admin_grant', p_league_player_id, nm, uid);
    return jsonb_build_object('result', 'granted', 'name', nm, 'is_admin', true);
  else
    if not acct.is_admin then return jsonb_build_object('result', 'unchanged', 'name', nm, 'is_admin', false); end if;
    if exists (select 1 from public.league_owners where league_player_id = p_league_player_id) then
      raise exception 'owner_protected' using errcode = 'P0001';
    end if;
    if (select count(*) from public.golfer_accounts where is_admin) <= 1 then raise exception 'last_admin' using errcode = 'P0001'; end if;
    update public.golfer_accounts set is_admin = false where league_player_id = p_league_player_id;
    insert into public.admin_audit_log (action, league_player_id, subject_name, acted_by) values ('admin_revoke', p_league_player_id, nm, uid);
    return jsonb_build_object('result', 'revoked', 'name', nm, 'is_admin', false);
  end if;
end;
$$;

-- 7) Admin: today's teams + roster for the captain picker ------------------------------------------------------
create or replace function public.admin_captain_board()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare d date := public.mgc_golf_date();
begin
  perform public._require_signed_in();
  if not public.is_golfer_admin() then raise exception 'not_admin' using errcode = '42501'; end if;
  return jsonb_build_object(
    'golf_date', d,
    'teams', coalesce((select jsonb_agg(jsonb_build_object(
        'team_id', t.id, 'team_number', t.team_number, 'team_name', coalesce(t.team_name, 'Team ' || t.team_number),
        'captain_row_id', t.captain_id, 'captain_name', cp.name) order by t.team_number)
      from public.teams t left join public.players cp on cp.id = t.captain_id), '[]'::jsonb),
    'roster', coalesce((select jsonb_agg(jsonb_build_object(
        'row_id', p.id, 'name', p.name, 'status', p.status, 'team', p.team, 'is_captain', p.is_captain,
        'signed_in', p.league_player_id is not null and exists (select 1 from public.golfer_accounts ga where ga.league_player_id = p.league_player_id))
        order by lower(p.name))
      from public.players p
      where (p.registered_at at time zone 'America/New_York')::date = d and p.status <> 'declined'), '[]'::jsonb)
  );
end;
$$;

-- 8) Admin: pick (or clear) today's captain for a team — same steps as the existing admin screen ----------------
create or replace function public.admin_assign_captain(p_team_id integer, p_player_row_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := public._require_signed_in();
  d   date := public.mgc_golf_date();
  tm  record;
  pl  record;
begin
  if not public.is_golfer_admin() then raise exception 'not_admin' using errcode = '42501'; end if;
  select * into tm from public.teams where id = p_team_id for update;
  if not found then raise exception 'team_not_found' using errcode = 'P0001'; end if;

  if p_player_row_id is null then
    -- clear: the old captain stays on the team as a regular player
    if tm.captain_id is not null then
      update public.players set is_captain = false where id = tm.captain_id;
      update public.teams set captain_id = null where id = p_team_id;
    end if;
    return public.admin_captain_board();
  end if;

  select * into pl from public.players where id = p_player_row_id for update;
  if not found or (pl.registered_at at time zone 'America/New_York')::date <> d then
    raise exception 'not_on_todays_list' using errcode = 'P0001';
  end if;
  if pl.status = 'declined' then raise exception 'player_declined' using errcode = 'P0001'; end if;

  -- if this golfer captained another team today, free that team
  update public.teams set captain_id = null where captain_id = pl.id and id <> p_team_id;
  -- the team's old captain becomes a regular player on the same team
  if tm.captain_id is not null and tm.captain_id <> pl.id then
    update public.players set is_captain = false where id = tm.captain_id;
  end if;
  update public.players set is_captain = true, team = p_team_id where id = pl.id;
  update public.teams set captain_id = pl.id where id = p_team_id;
  return public.admin_captain_board();
end;
$$;

-- 9) Signed-in golfer: am I a captain today? (Phase 5 will build scorekeeping on this) -----------------------------
create or replace function public.my_captain_today()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := public._require_signed_in();
  me  uuid := public.current_golfer_id();
  d   date := public.mgc_golf_date();
  c   record;
begin
  if me is null then return jsonb_build_object('is_captain', false); end if;
  select dc.team_id, dc.team_number, coalesce(t.team_name, 'Team ' || dc.team_number) as team_name into c
    from public.daily_captains dc left join public.teams t on t.id = dc.team_id
   where dc.golf_date = d and (dc.league_player_id = me or dc.player_row_id = public._todays_player_row(me, uid))
   limit 1;
  if not found then return jsonb_build_object('is_captain', false); end if;
  return jsonb_build_object('is_captain', true, 'team_id', c.team_id, 'team_number', c.team_number, 'team_name', c.team_name);
end;
$$;

-- 10) Lock the doors ----------------------------------------------------------------------------------------
revoke execute on function
  public.golfer_accounts_protect_admins(), public.teams_record_captain(),
  public.admin_set_admin(uuid, boolean), public.admin_captain_board(), public.admin_assign_captain(integer, uuid),
  public.my_captain_today()
  from public, anon, authenticated;
grant execute on function
  public.admin_set_admin(uuid, boolean), public.admin_captain_board(), public.admin_assign_captain(integer, uuid),
  public.my_captain_today()
  to authenticated;
